/**
 * P22-T341 Schritt 2/3 (Koordinator 26.11.2026, User-Go; Regel 3012b6d1 'alles ueber die API, LAN nur als Leitung';
 * Entscheidung e1fe0d8b ersetzt den LAN-Direktweg knoten-direkt.ts): Wissens-, Verlaufs- und Such-Embeddings der API als
 * work_jobs-Auftrag (kind/capability 'embedding') an GPU-Knoten. Muster: pruefknoten-vermittler.ts (Nutzlast, Enqueue, Poll,
 * Cancel bei Fristablauf).
 *
 * EINSTIEG: core embed()/embedBatch() -> knoten-direkt.ts perAuftrag -> embeddingPerAuftrag (hier registriert). null =
 *   bisheriger Weg (CPU-Queue der API). Wirft nie nach aussen.
 * KNOTEN: compute-node-agent embedding-auftrag.ts (Env SYNAPSE_EMBEDDING_AUFTRAG=1) claimt mit kinds ['embedding'], rechnet mit
 *   seinem lokalen Ollama, legt {vektoren} per Nutzlast ab.
 * REGELN (aus 38367 uebernommen, User 26.11.2026), geprueft in authorizeJob je Knoten:
 *   - Modell-Bindung: Knoten usable laut listEmbeddingNodes (Modell, Digest, Dimensionen, num_ctx = Referenz, Heartbeat frisch);
 *   - Tray-Freigabe fuer Nicht-interne (Standort != unraid): compute_node_policy.ausfuehrungsfreigabe, usersperre.embedding nicht
 *     true, faehigkeit_schalter.embedding nicht false (modus manuell: ausdruecklich true);
 *   - pc_gpu_ausgeschlossen: job.project mit Opt-out (oder unbekannt bei vorhandenem Opt-out) -> nur interne Knoten;
 *   - Reihenfolge Suche > Wissen > Verlauf/Code: Suche = priority interaktiv (work_jobs sortiert zuerst, Reserve); fairer Anteil
 *     fuer Hintergrund je Knoten ceil(max_concurrency * SYNAPSE_EMBEDDING_KNOTEN_ANTEIL 0.5), Verlauf/Code davon hoechstens
 *     ceil(max * SYNAPSE_EMBEDDING_KNOTEN_ANTEIL_VERLAUF 0.25) und nur, solange kein Wissen laeuft oder wartet.
 * FRISTEN: Suche (Klasse interaktiv) Uebernahme SYNAPSE_EMBEDDING_AUFTRAG_SUCHE_CLAIM_MS (1500), gesamt
 *   SYNAPSE_EMBEDDING_AUFTRAG_SUCHE_MS (3000), Poll 50 ms; Hintergrund Uebernahme SYNAPSE_EMBEDDING_AUFTRAG_CLAIM_MS (10000),
 *   gesamt SYNAPSE_EMBEDDING_AUFTRAG_MS (60000), Poll 250 ms. Nicht uebernommen/Frist -> Auftrag cancelled, Rueckfall CPU.
 * SCHALTER: Produkt-Schalter embedding_knoten_auftrag (PG, global, Standard AUS). DEBUG: intern status, Quelle embedding_auftrag.
 */
import { randomUUID } from 'node:crypto';
import {
  getPool, createWorkJobService, speichereNutzlast, verknuepfeNutzlast, leseNutzlast, nutzlastPasst, raeumeNutzlastAuf,
  knotenAuftragSchalter, registriereInternQuelle, computeResourceBinding, registriereEmbeddingAuftragWeg, embeddingAuftragWerte,
  type WorkJobHooks,
} from '@synapse/core';
import { registriereWorkJobHooks } from './reverse-executor.js';
import { listEmbeddingNodes } from './embedding-nodes.js';

export const EMBEDDING_KIND = 'embedding';
export const EMBEDDING_CAPABILITY = 'embedding';
/** Projekt fuer Auftraege ohne bekannten Aufrufer (gilt bei Opt-out als 'unbekannt' -> nur interne Knoten). */
const PROJEKT_UNBEKANNT = 'embedding';
type Klasse = 'interaktiv' | 'code' | 'wissen' | 'verlauf';

const envZahl = (name: string, std: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : std;
};

const zaehler: Record<string, number> = { auftraege: 0, knoten: 0, kein_knoten: 0, nicht_uebernommen: 0, frist: 0, fehler: 0,
  schalter_aus: 0, abgelehnt_modell: 0, abgelehnt_policy: 0, abgelehnt_projekt: 0, abgelehnt_anteil: 0, zombies: 0 };
let letzter: Record<string, unknown> | null = null;
let hooksAbmelden: (() => void) | null = null;

export function embeddingAuftragZustand(): Record<string, unknown> {
  return { ...zaehler, letzter, hooks: !!hooksAbmelden };
}

function hatFaehigkeit(caps: unknown): boolean {
  return Array.isArray(caps) && caps.some((c) => !!c && typeof c === 'object' && (c as { id?: unknown }).id === EMBEDDING_CAPABILITY);
}

const klasseVon = (scope: unknown): Klasse =>
  scope === 'interaktiv' || scope === 'wissen' || scope === 'verlauf' ? scope : 'code';

/** Gleiche Domain wie pruefknoten-vermittler/Claim-Route, sonst teilt kein Claim die Knotenkapazitaet. */
function knotenDomain(nodeId: string): string {
  try { return computeResourceBinding(nodeId)?.hostResourceDomain ?? `pruefknoten:${nodeId}`; } catch { return `pruefknoten:${nodeId}`; }
}

function istIntern(nodeId: string): boolean {
  try { return computeResourceBinding(nodeId)?.location === 'unraid'; } catch { return false; }
}

/**
 * Livetest 26.11.2026 (t253): compute_node_policy war LEER -> ausfuehrungsfreigabe immer false -> jeder Auftrag abgelehnt,
 * nichts geclaimt. Jetzt wie pruefknoten-vermittler: volle Policy nur mit SYNAPSE_COMPUTE_POLICY_ENABLED=1 (wie work-jobs.claim);
 * sonst gilt die Tray-Registrierung als Freigabe und nur ausdrueckliche Sperren (usersperre/faehigkeit_schalter) greifen.
 */
const policyAktiv = (): boolean => process.env.SYNAPSE_COMPUTE_POLICY_ENABLED === '1';
const SPERRE_SQL = `COALESCE((p.usersperre->>'embedding')::boolean,false)=false
  AND COALESCE((p.faehigkeit_schalter->>'embedding')::boolean,true)`;
const POLICY_SQL = `COALESCE(p.ausfuehrungsfreigabe,false) AND COALESCE((p.usersperre->>'embedding')::boolean,false)=false
  AND COALESCE((p.faehigkeit_schalter->>'embedding')::boolean,true)
  AND (COALESCE(p.modus,'automatik')<>'manuell' OR COALESCE((p.faehigkeit_schalter->>'embedding')::boolean,false))`;

/**
 * Reihenfolge-Regel (rein, testbar). laufend = Embedding-Auftraege dieses Knotens je Klasse; wissenWartet = offene
 * Wissens-Auftraege im System. Suche immer; Hintergrund im Anteil; Verlauf/Code nur ohne laufendes/wartendes Wissen.
 */
export function embeddingAnteilFrei(laufend: Partial<Record<Klasse, number>>, klasse: Klasse, max: number, wissenWartet: boolean,
  anteil = envZahl('SYNAPSE_EMBEDDING_KNOTEN_ANTEIL', 0.5), anteilVerlauf = envZahl('SYNAPSE_EMBEDDING_KNOTEN_ANTEIL_VERLAUF', 0.25)): boolean {
  if (klasse === 'interaktiv') return true;
  const m = Math.max(1, max || 1);
  const wissen = laufend.wissen ?? 0;
  const rest = (laufend.verlauf ?? 0) + (laufend.code ?? 0);
  if (wissen + rest >= Math.max(1, Math.ceil(m * Math.min(1, anteil)))) return false;
  if (klasse === 'wissen') return true;
  return wissen === 0 && !wissenWartet && rest < Math.max(1, Math.ceil(m * Math.min(1, anteilVerlauf)));
}

type Client = { query: <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> };

async function anteilFrei(client: Client, nodeId: string, klasse: Klasse, max: number): Promise<boolean> {
  if (klasse === 'interaktiv') return true;
  const r = await client.query<{ scope: string; n: number }>(
    `SELECT scope, COUNT(*)::int AS n FROM work_jobs WHERE kind=$1 AND owner_node=$2 AND state IN ('leased','staged')
       AND lease_until>clock_timestamp() GROUP BY scope`, [EMBEDDING_KIND, nodeId]);
  const laufend: Partial<Record<Klasse, number>> = {};
  for (const z of r.rows) laufend[klasseVon(z.scope)] = (laufend[klasseVon(z.scope)] ?? 0) + Number(z.n);
  let wissenWartet = false;
  if (klasse !== 'wissen') {
    const w = await client.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM work_jobs WHERE kind=$1 AND scope='wissen' AND state='pending'
         AND (deadline IS NULL OR deadline>clock_timestamp())`, [EMBEDDING_KIND]);
    wissenWartet = Number(w.rows[0]?.n ?? 0) > 0;
  }
  return embeddingAnteilFrei(laufend, klasse, max, wissenWartet);
}

const HOOKS: WorkJobHooks = {
  resourceDomain: (nodeId) => knotenDomain(nodeId),
  authorizeJob: async (node, job, client) => {
    if (job.kind !== EMBEDDING_KIND || job.capability !== EMBEDDING_CAPABILITY) return null;
    if (!(await knotenAuftragSchalter('embedding_knoten_auftrag'))) return null;
    const n = node as unknown as { node_id: string; capabilities: unknown; max_concurrency: number | null; cpu_cores: number | null; system_memory_mb: number | null };
    if (!hatFaehigkeit(n.capabilities)) return null;
    const c = client as unknown as Client;
    const eintrag = (await listEmbeddingNodes(client as unknown as Parameters<typeof listEmbeddingNodes>[0])).find((k) => k.node_id === n.node_id);
    if (!eintrag?.usable) { zaehler.abgelehnt_modell++; return null; }
    if (!istIntern(n.node_id)) {
      const p = await c.query<{ ok: boolean }>(
        `SELECT (${policyAktiv() ? POLICY_SQL : SPERRE_SQL}) AS ok FROM (SELECT $1::text AS node_id) k LEFT JOIN compute_node_policy p ON p.node_id=k.node_id`, [n.node_id]);
      if (p.rows[0]?.ok !== true) { zaehler.abgelehnt_policy++; return null; }
      const a = await c.query<{ project: string }>('SELECT project FROM compute_project_policy WHERE pc_gpu_ausgeschlossen');
      const aus = new Set(a.rows.map((x) => x.project));
      if (aus.size && (job.project === PROJEKT_UNBEKANNT || aus.has(job.project))) { zaehler.abgelehnt_projekt++; return null; }
    }
    const max = Math.max(1, Number(n.max_concurrency) || 1);
    if (!(await anteilFrei(c, n.node_id, klasseVon((job as { scope?: unknown }).scope), max))) { zaehler.abgelehnt_anteil++; return null; }
    const reserve = Math.max(0, Math.trunc(Number(process.env.SYNAPSE_WORK_INTERACTIVE_RESERVE ?? 1)) || 0);
    const cpu = Math.max(1, Number(n.cpu_cores) || 4);
    const ram = Math.max(1024, Number(n.system_memory_mb) || 8192);
    return { resourceDomain: knotenDomain(n.node_id), maxConcurrent: max + reserve, budget: { cpu, ram, vram: 0, gpu: false } };
  },
  inputStillCurrent: async (job, client) => job.kind === EMBEDDING_KIND && nutzlastPasst(job.inputRef, { jobId: job.id, richtung: 'eingabe' }, client),
  outputIsStaged: async (job, out, client) => job.kind === EMBEDDING_KIND && nutzlastPasst(out, { jobId: job.id, richtung: 'ausgabe' }, client),
};

async function freieKnoten(): Promise<number> {
  try {
    const r = await getPool().query<{ capabilities: unknown }>(
      `SELECT capabilities FROM embedding_knoten WHERE NOT gesperrt_vom_user AND status IN ('ready','busy')
        AND letzter_kontakt > now() - make_interval(secs => $1)`, [envZahl('SYNAPSE_WORK_NODE_FRESHNESS_SECONDS', 120)]);
    return r.rows.filter((z) => hatFaehigkeit(z.capabilities)).length;
  } catch (err) {
    letzter = { fehler: `knotenliste: ${err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160)}` };
    return 0;
  }
}

const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Gueltige Ausgabe: genau so viele Vektoren wie Texte, alle endliche Zahlen, gleiche Laenge. */
export function vektorenAusNutzlast(aus: unknown, anzahl: number): number[][] | null {
  const v = (aus as { vektoren?: unknown } | null)?.vektoren;
  if (!Array.isArray(v) || v.length !== anzahl) return null;
  const dim = Array.isArray(v[0]) ? (v[0] as unknown[]).length : 0;
  if (dim < 1) return null;
  for (const x of v) {
    if (!Array.isArray(x) || x.length !== dim || x.some((z) => typeof z !== 'number' || !Number.isFinite(z))) return null;
  }
  return v as number[][];
}

/**
 * P22-T341 E: Zombies - Embedding-Auftraege in leased/staged mit abgelaufener Deadline (release greift dann nicht, reclaim
 * nimmt sie nicht) -> 'expired' mit Audit 'deadline_expired' (Beispiel 78edf55e). Hoechstens alle 30 s. Wirft nie.
 */
let zombieZuletzt = 0;
export async function raeumeEmbeddingZombies(jetzt = Date.now()): Promise<number> {
  if (jetzt - zombieZuletzt < 30_000) return 0;
  zombieZuletzt = jetzt;
  try {
    const r = await getPool().query<{ n: number }>(
      `WITH z AS (
         UPDATE work_jobs SET state='expired',owner_node=NULL,boot_generation=NULL,owner_auth_hash=NULL,claim_token=NULL,
           lease_until=NULL,staged_output_ref=NULL,resource_unconfirmed=TRUE,error_code=COALESCE(error_code,'deadline_expired'),
           updated_at=clock_timestamp()
         WHERE kind=$1 AND state IN ('leased','staged') AND deadline IS NOT NULL AND deadline<clock_timestamp()
         RETURNING id),
       a AS (INSERT INTO work_job_audit(id,job_id,event,detail)
         SELECT gen_random_uuid(), z.id, 'deadline_expired', jsonb_build_object('quelle','embedding-vermittler') FROM z RETURNING 1)
       SELECT COUNT(*)::int AS n FROM a`, [EMBEDDING_KIND]);
    const n = Number(r.rows[0]?.n ?? 0);
    zaehler.zombies += n;
    return n;
  } catch (err) {
    letzter = { fehler: `zombies: ${err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160)}` };
    return 0;
  }
}

/** Auftragsweg fuer core (registriereEmbeddingAuftragWeg). null = Rueckfall CPU. */
export async function embeddingPerAuftrag(texte: string[], o: { klasse: Klasse; project: string | null }): Promise<number[][] | null> {
  if (!texte.length) return null;
  if (!(await knotenAuftragSchalter('embedding_knoten_auftrag'))) { zaehler.schalter_aus++; return null; }
  if (!(await freieKnoten())) { zaehler.kein_knoten++; return null; }
  zaehler.auftraege++;
  void raeumeNutzlastAuf();
  void raeumeEmbeddingZombies();
  const suche = o.klasse === 'interaktiv';
  // P22-T341 D: Fristen aus PG (embedding_auftrag_einstellungen, 5-s-Puffer), nicht aus der Env.
  const w = await embeddingAuftragWerte();
  const claimMs = suche ? w.suche_claim_ms : w.hintergrund_claim_ms;
  const gesamtMs = suche ? w.suche_gesamt_ms : w.hintergrund_ms;
  const pollMs = suche ? 50 : 250;
  const projekt = o.project || PROJEKT_UNBEKANNT;
  const t0 = Date.now();
  const service = createWorkJobService();
  let modell = '';
  try { modell = (await import('@synapse/core')).embeddingModellName?.() ?? ''; } catch { modell = ''; }
  // deadline_ms: der Knoten rechnet mit der Restzeit bis zur Deadline statt fest mit zeitlimit_ms (P22-T341 C).
  const ref = await speichereNutzlast({ typ: 'embedding_texte', texte, modell, zeitlimit_ms: gesamtMs, deadline_ms: t0 + gesamtMs }, { richtung: 'eingabe' });
  const job = await service.enqueue({
    kind: EMBEDDING_KIND, capability: EMBEDDING_CAPABILITY, project: projekt, scope: o.klasse, inputRef: ref,
    resourceNeed: { cpu: 1, ram: 256, vram: 0, gpu: false },
    priority: suche ? 'interaktiv' : 'hintergrund', idempotencyKey: `embedding:${randomUUID()}`,
    deadline: new Date(t0 + gesamtMs).toISOString(),
  });
  await verknuepfeNutzlast(ref, job.id);
  for (;;) {
    await warte(pollMs);
    const j = await service.get(job.id, projekt);
    if (!j) return null;
    if (j.state === 'completed' && j.outputRef) {
      const v = vektorenAusNutzlast(await leseNutzlast(j.outputRef), texte.length);
      if (!v) { zaehler.fehler++; letzter = { job: job.id, knoten: j.ownerNode, fehler: 'Ausgabe ungueltig' }; return null; }
      zaehler.knoten++;
      letzter = { job: job.id, klasse: o.klasse, knoten: j.ownerNode, texte: texte.length, ms: Date.now() - t0 };
      return v;
    }
    if (['failed', 'cancelled', 'expired'].includes(j.state)) {
      zaehler.fehler++; letzter = { job: job.id, state: j.state, fehler: j.errorCode };
      return null;
    }
    const offen = j.state === 'pending';
    if ((offen && Date.now() - t0 > claimMs) || Date.now() - t0 > gesamtMs) {
      await getPool().query("UPDATE work_jobs SET state='cancelled',updated_at=clock_timestamp() WHERE id=$1 AND state='pending'", [job.id]).catch(() => undefined);
      if (offen) zaehler.nicht_uebernommen++; else zaehler.frist++;
      letzter = { job: job.id, klasse: o.klasse, state: j.state, fehler: offen ? 'nicht uebernommen' : 'Frist' };
      return null;
    }
  }
}

/** Hooks und Auftragsweg anmelden (einmal je Prozess; Ersatz bei erneutem Aufruf). */
export function starteEmbeddingVermittler(): void {
  hooksAbmelden?.();
  hooksAbmelden = registriereWorkJobHooks(EMBEDDING_CAPABILITY, HOOKS);
  registriereEmbeddingAuftragWeg((texte, o) => embeddingPerAuftrag(texte, o).catch((err) => {
    zaehler.fehler++;
    letzter = { fehler: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200) };
    return null;
  }));
  registriereInternQuelle('embedding_auftrag', () => embeddingAuftragZustand());
}
