/**
 * P24-T17 (User 26.11.2026): Pruefknoten - Build-Pruefung und Plan-Typpruefung im Pruefcontainer eines Tray-Rechners,
 * vollstaendig ueber die API.
 *
 * WEG (kein LAN-Steuerweg, keine IPs, kein Docker-Socket ueber Netz): Die API legt den Auftrag als work_job (kind 'pruefjob',
 *   capability 'pruefcontainer') mit Nutzlast (work-job-nutzlast.ts) ab. Ein Pruefknoten (compute-node-agent vom Tray, Haken
 *   'Pruefknoten') holt ihn per Claim mit seinem Knoten-Token, holt die Nutzlast per API, schickt die Nachricht unveraendert an
 *   seinen lokalen Pruefcontainer (gleiches Image, --network none) und legt die Antwort per API ab (stage/complete). Die Leitung
 *   ist die vorhandene URL-Kette des Knotens (LAN bevorzugt laut Tray, sonst Tunnel).
 * VERMITTLUNG: Schalter pruefknoten AN und ein frischer Knoten mit Faehigkeit 'pruefcontainer' -> Knoten zuerst.
 *   Freigabe: der Knoten meldet die Faehigkeit nur mit Tray-Haken; nicht gesperrt_vom_user; mit SYNAPSE_COMPUTE_POLICY_ENABLED=1
 *   zusaetzlich compute_node_policy (Ausfuehrungsfreigabe, usersperre/faehigkeit_schalter 'pruefcontainer') wie bei den Claims.
 *   Build: Uebernahme-Frist SYNAPSE_PRUEFKNOTEN_CLAIM_MS (15000), Gesamtfrist Zeitlimit + 120 s.
 *   Typen (Plan-Pruefung): Prioritaet interaktiv, Uebernahme-Frist min(SYNAPSE_PRUEFKNOTEN_TYPEN_CLAIM_MS 3000, halbes Budget),
 *   Gesamtfrist = Typbudget; der Server bekommt nur das Restbudget.
 *   Scheitert/fehlt der Knoten: Rueckfall Server-Pruefcontainer, ausser Schalter pruefcontainer_server_aus (dann nicht_verfuegbar
 *   bzw. zeitlimit - sperrt nie).
 * ORT: Build-Ergebnis hinweis 'geprueft auf Pruefknoten <id>' / 'Server-Pruefcontainer'; Typpruefung Feld ort
 *   'pruefknoten:<id>' bzw. 'pruefcontainer'. Diagnose pruefknotenZustand() (intern status, Quelle pruefknoten).
 */
import { randomUUID, createHash } from 'node:crypto';
import {
  getPool, createWorkJobService, speichereNutzlast, verknuepfeNutzlast, leseNutzlast, nutzlastPasst, raeumeNutzlastAuf,
  knotenAuftragSchalter, registriereBuildPruefer, registriereInternQuelle, computeResourceBinding, leseProfilProduktSchalterGepuffert,
  type BuildAuftrag, type BuildLaufErgebnis, type WorkJobHooks, type WorkPriority,
} from '@synapse/core';
import { registriereWorkJobHooks } from './reverse-executor.js';
import { starteEmbeddingVermittler } from './embedding-vermittler.js';

export const PRUEFJOB_KIND = 'pruefjob';
export const PRUEFJOB_CAPABILITY = 'pruefcontainer';
const PRUEFJOB_PROJEKT = 'pruefknoten';

const envZahl = (name: string, std: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : std;
};

const zaehler: Record<string, number> = { auftraege: 0, knoten: 0, server: 0, kein_knoten: 0, nicht_uebernommen: 0, knoten_fehler: 0, server_aus: 0,
  typen: 0, typen_knoten: 0, typen_server: 0 };
let letzter: Record<string, unknown> | null = null;
/** Grund des letzten gescheiterten Knotenversuchs (fuer den hinweis der Antwort). */
let knotenGrund = '';
let hooksAbmelden: (() => void) | null = null;
let knotenCache: { zeit: number; ids: string[] } = { zeit: 0, ids: [] };

export function pruefknotenZustand(): Record<string, unknown> {
  return { ...zaehler, letzter, hooks: !!hooksAbmelden, freie_knoten: knotenCache.ids, letzte_phasen: letztePhasen, quellen_cache: quellenCacheZustand() };
}

interface KnotenZeile { node_id: string; host: string; capabilities: unknown; cpu_cores: number | null; system_memory_mb: number | null }

let alleKnotenMitHash = false;
let knotenHosts = new Map<string, string>();
function kannQuellenHash(caps: unknown): boolean {
  return Array.isArray(caps) && caps.some((c) => !!c && typeof c === 'object' && (c as { id?: unknown }).id === PRUEFJOB_CAPABILITY
    && ((c as { parameters?: { quellen_hash?: unknown } }).parameters?.quellen_hash === true));
}
function hatFaehigkeit(caps: unknown): boolean {
  return Array.isArray(caps) && caps.some((c) => !!c && typeof c === 'object' && (c as { id?: unknown }).id === PRUEFJOB_CAPABILITY);
}

/** P20-Policy nur, wenn sie aktiv ist (wie in work-jobs.claim); sonst gilt der Tray-Haken als Freigabe. */
const policyAktiv = (): boolean => process.env.SYNAPSE_COMPUTE_POLICY_ENABLED === '1';
const POLICY_SQL = `COALESCE(p.ausfuehrungsfreigabe,false) AND COALESCE((p.usersperre->>'${PRUEFJOB_CAPABILITY}')::boolean,false)=false
  AND COALESCE((p.faehigkeit_schalter->>'${PRUEFJOB_CAPABILITY}')::boolean,true)
  AND (COALESCE(p.modus,'automatik')<>'manuell' OR COALESCE((p.faehigkeit_schalter->>'${PRUEFJOB_CAPABILITY}')::boolean,false))`;

async function freieKnoten(): Promise<string[]> {
  try {
    const r = await getPool().query<KnotenZeile>(
      `SELECT k.node_id, k.host, k.capabilities FROM embedding_knoten k LEFT JOIN compute_node_policy p ON p.node_id=k.node_id
        WHERE NOT k.gesperrt_vom_user AND k.status IN ('ready','busy')
          AND k.letzter_kontakt > now() - make_interval(secs => $1) ${policyAktiv() ? `AND ${POLICY_SQL}` : ''}`,
      [envZahl('SYNAPSE_WORK_NODE_FRESHNESS_SECONDS', 120)]);
    const passend = r.rows.filter((z) => hatFaehigkeit(z.capabilities));
    const ids = passend.map((z) => z.node_id);
    knotenHosts = new Map(passend.map((z: KnotenZeile) => [z.node_id, z.host]));
    knotenCache = { zeit: Date.now(), ids };
    // P24-T22: Hash-Weg nur, wenn JEDER freie Knoten quellen_hash meldet (ein alter Helfer bekaeme sonst Luecken).
    alleKnotenMitHash = passend.length > 0 && passend.every((z) => kannQuellenHash(z.capabilities));
    return ids;
  } catch (err) {
    letzter = { fehler: `knotenliste: ${err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160)}` };
    return [];
  }
}

let schalterCache: { zeit: number; an: boolean } = { zeit: 0, an: false };
/** Synchron fuer typenBereit: gepufferter Stand (Schalter AN und ein freier Knoten), im Hintergrund aufgefrischt. */
export function pruefknotenBereit(): boolean {
  if (Date.now() - knotenCache.zeit > 10_000) {
    knotenCache.zeit = Date.now();
    void (async () => {
      schalterCache = { zeit: Date.now(), an: await knotenAuftragSchalter('pruefknoten') };
      if (schalterCache.an) await freieKnoten(); else knotenCache = { zeit: Date.now(), ids: [] };
    })();
  }
  return schalterCache.an && knotenCache.ids.length > 0;
}

/** Domain wie in der Claim-Route (routes/work-jobs.ts): Betreiberbindung, sonst 'pruefknoten:<id>'. Muss gleich sein, sonst kein Claim. */
function knotenDomain(nodeId: string): string {
  try { return computeResourceBinding(nodeId)?.hostResourceDomain ?? `pruefknoten:${nodeId}`; } catch { return `pruefknoten:${nodeId}`; }
}

const HOOKS: WorkJobHooks = {
  resourceDomain: (nodeId) => knotenDomain(nodeId),
  authorizeJob: async (node, job, client) => {
    if (job.kind !== PRUEFJOB_KIND || job.capability !== PRUEFJOB_CAPABILITY) return null;
    if (!(await knotenAuftragSchalter('pruefknoten'))) return null;
    const n = node as unknown as KnotenZeile & { node_id: string };
    if (!hatFaehigkeit(n.capabilities)) return null;
    if (policyAktiv()) {
      const p = await client.query<{ ok: boolean }>(
        `SELECT (${POLICY_SQL}) AS ok FROM (SELECT $1::text AS node_id) k LEFT JOIN compute_node_policy p ON p.node_id=k.node_id`, [n.node_id]);
      if (p.rows[0]?.ok !== true) return null;
    }
    const cpu = Math.max(1, Number(n.cpu_cores) || 4);
    const ram = Math.max(1024, Number(n.system_memory_mb) || 8192);
    // maxConcurrent > SYNAPSE_WORK_INTERACTIVE_RESERVE (Standard 1), sonst bleiben fuer 'hintergrund' 0 Plaetze und claim() ist
    // immer leer (Live-Befund 26.11.2026). Der Knoten arbeitet trotzdem seriell (limit 1 je Claim, naechster Claim nach Abschluss).
    const reserve = Math.max(0, Math.trunc(Number(process.env.SYNAPSE_WORK_INTERACTIVE_RESERVE ?? 1)) || 0);
    const parallel = Math.max(1, Math.trunc(envZahl('SYNAPSE_PRUEFKNOTEN_PARALLEL', 1)));
    return { resourceDomain: knotenDomain(n.node_id), maxConcurrent: parallel + reserve, budget: { cpu, ram, vram: 0, gpu: false } };
  },
  inputStillCurrent: async (job, client) => job.kind === PRUEFJOB_KIND && nutzlastPasst(job.inputRef, { jobId: job.id, richtung: 'eingabe' }, client),
  outputIsStaged: async (job, out, client) => job.kind === PRUEFJOB_KIND && nutzlastPasst(out, { jobId: job.id, richtung: 'ausgabe' }, client),
};

/** Hooks anmelden (einmal je Prozess; Ersatz bei erneutem Aufruf). */
export function startePruefknotenVermittler(): void {
  hooksAbmelden?.();
  hooksAbmelden = registriereWorkJobHooks(PRUEFJOB_CAPABILITY, HOOKS);
  registriereInternQuelle('pruefknoten', () => pruefknotenZustand());
  // P22-T341: Embedding-Auftraege nutzen dieselbe Knoten-Anbindung (Hooks je Capability, Schalter embedding_knoten_auftrag).
  starteEmbeddingVermittler();
}

const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * P24-T19 (User 26.11.2026, Vorbild alter Server-Container): Die Plan-Typpruefung ueber den Knoten wird NICHT abgebrochen.
 * Schluessel = Hash des Inhalts (Nachricht ohne budget_ms) -> idempotencyKey pruefjob:typen:<hash>. Gibt es dafuer schon einen
 * Auftrag (pending/leased/staged/completed), wird KEIN neuer angelegt: completed -> Ergebnis sofort, sonst anhaengen. Reisst das
 * Budget, kommt 'zeitlimit' ohne Sperre zurueck und der Auftrag laeuft am Knoten weiter; die naechste Pruefung desselben Inhalts
 * (commit nach plan, plan_status) bekommt das Ergebnis. Der Auftrag bekommt dafuer eine Nachlauf-Frist
 * (SYNAPSE_PRUEFKNOTEN_TYPEN_NACHLAUF_MS, Standard 300000) und der Container dasselbe Budget. Die Frist zaehlt ab NACH dem
 * Speichern der Nutzlast. Gescheiterte Auftraege (failed/cancelled/expired) werden nicht wiederverwendet.
 */
export const TYPEN_SCHLUESSEL_PRAEFIX = 'pruefjob:typen:';
const AKTIV_ODER_FERTIG = ['pending', 'leased', 'staged', 'completed'];

/** Inhalts-Hash einer Typ-Nachricht; budget_ms (je Aufruf verschieden) zaehlt nicht. */
export function typenSchluessel(nachricht: Record<string, unknown>): string {
  const kopie = JSON.parse(JSON.stringify(nachricht)) as { typen?: { auftrag?: Record<string, unknown> } };
  if (kopie.typen?.auftrag) delete kopie.typen.auftrag.budget_ms;
  return TYPEN_SCHLUESSEL_PRAEFIX + createHash('sha256').update(JSON.stringify(kopie)).digest('hex');
}

/** Juengster wiederverwendbarer Auftrag zum Schluessel (auch mit Folge-Suffix nach einem gescheiterten). */
export async function vorhandenerTypAuftrag(schluessel: string): Promise<{ id: string; state: string; n: number } | null> {
  const r = await getPool().query<{ id: string; state: string; n: string }>(
    `SELECT id::text, state, (SELECT count(*) FROM work_jobs w2 WHERE w2.idempotency_key LIKE $1 || '%')::text AS n
       FROM work_jobs WHERE kind=$2 AND idempotency_key LIKE $1 || '%' ORDER BY created_at DESC LIMIT 1`, [schluessel, PRUEFJOB_KIND]);
  const z = r.rows[0];
  return z ? { id: z.id, state: z.state, n: Number(z.n) } : null;
}

/**
 * P24-T22 (a)+(b), Schalter pruefknoten_quellen_cache (Produkt-Schalter global, Standard AUS = Bestand P24-T19):
 * (b) Schluessel aus Datei-Hashes (sha256 je Quelle) statt sha256 ueber die ganze Nachricht (66 MB JSON).
 * (a) Quellen inhaltsadressiert: Die Nachricht traegt je Quelle {file_path, sha256} und den Inhalt nur, wenn der Knoten ihn
 *     laut knotenHat noch nicht hat (typen.quellen_hash = true). Der Knoten fuellt aus seinem Cache nach sha256. Fehlt ihm
 *     etwas (Neustart, anderer Knoten), antwortet er sofort mit _fehlende_quellen; die API leert knotenHat und schickt im
 *     Restbudget denselben Auftrag mit allen Inhalten (Schluessel + ':voll'). Nach jeder erfolgreichen Antwort gelten alle
 *     Hashes als beim Knoten vorhanden. Debug: pruefknotenZustand().quellen_cache und phasen.quellen_*.
 */
export const QUELLEN_CACHE_FUNKTION = 'pruefknoten_quellen_cache';
const knotenHat = new Set<string>();
const quellenZaehler = { auftraege: 0, gesendet: 0, ausgelassen: 0, nachgereicht: 0, bytes_gesendet: 0, bytes_gespart: 0 };
type Quelle = { file_path: string; content?: string; sha256?: string };
const shaText = (s: string): string => createHash('sha256').update(s).digest('hex');
function auftragVon(n: Record<string, unknown>): { quellen?: Quelle[] } & Record<string, unknown> {
  return ((n.typen as Record<string, unknown> | undefined)?.auftrag ?? {}) as { quellen?: Quelle[] } & Record<string, unknown>;
}
/** (b) Schluessel wie typenSchluessel (ohne budget_ms), aber Quellen nur als [file_path, sha256]. */
export function typenSchluesselHashes(n: Record<string, unknown>, hashes: string[]): string {
  const typen = (n.typen ?? {}) as Record<string, unknown>;
  const a = auftragVon(n);
  const { budget_ms: _b, quellen, ...rest } = a as Record<string, unknown> & { quellen?: Quelle[] };
  void _b;
  const paare = (quellen ?? []).map((q, i) => [q.file_path, hashes[i]]);
  const kopf = { ...n, typen: { ...typen, auftrag: { ...rest, quellen: paare } } };
  return TYPEN_SCHLUESSEL_PRAEFIX + createHash('sha256').update(JSON.stringify(kopf)).digest('hex');
}
/** (a) Nachricht mit Quellen als {file_path, sha256, content nur wenn nicht in hat}. Neues Objekt, n bleibt unveraendert. */
export function reduziereQuellen(n: Record<string, unknown>, hashes: string[], hat: Set<string>): { nachricht: Record<string, unknown>; gesendet: number; ausgelassen: number; bytes_gesendet: number; bytes_gespart: number } {
  const typen = (n.typen ?? {}) as Record<string, unknown>;
  const a = auftragVon(n);
  let gesendet = 0, ausgelassen = 0, bg = 0, bs = 0;
  const quellen = (a.quellen ?? []).map((q, i) => {
    const h = hashes[i];
    const len = q.content?.length ?? 0;
    if (hat.has(h)) { ausgelassen++; bs += len; return { file_path: q.file_path, sha256: h }; }
    gesendet++; bg += len;
    return { file_path: q.file_path, sha256: h, content: q.content };
  });
  return { nachricht: { ...n, typen: { ...typen, quellen_hash: true, auftrag: { ...a, quellen } } }, gesendet, ausgelassen, bytes_gesendet: bg, bytes_gespart: bs };
}
export function quellenCacheZustand(): Record<string, unknown> { return { ...quellenZaehler, knoten_hat: knotenHat.size }; }

/** Restfrist nach Vorarbeit (Nutzlast speichern). */
export function restFrist(t0: number, gesamtMs: number, jetzt = Date.now()): number {
  return gesamtMs - (jetzt - t0);
}

interface KnotenLauf {
  scope: string; priority: WorkPriority; nachricht: Record<string, unknown>; laufMs: number;
  claimMs: number; gesamtMs: number; pollMs: number; ramMb: number;
  /** P24-T19: Inhalts-Schluessel -> Wiederverwendung, kein Abbruch, Nachlauf-Frist. */
  schluessel?: string;
}
/** P24-T19: Job-ID, wenn der letzte aufKnoten-Lauf am Budget endete und der Auftrag weiterlaeuft. */
let weiterlaufend: string | null = null;
/**
 * P24-T22 (Debug, kein Verhaltenswechsel): Phasen des letzten aufKnoten-Laufs in ms ab Start (vorhanden_ms, schalter_ms,
 * knoten_ms, nutzlast_ms, enqueue_ms, uebernommen_ms, fertig_ms, ergebnis_ms) plus Groessen. Haengt an der Typ-Antwort (phasen)
 * und an pruefknotenZustand().letzte_phasen.
 */
let letztePhasen: Record<string, unknown> | null = null;

/** Allgemein: Auftrag auf einem Pruefknoten; null = nicht uebernommen bzw. gescheitert (Rueckfall). */
async function aufKnoten(l: KnotenLauf): Promise<{ antwort: Record<string, unknown>; knoten: string; host?: string } | null> {
  weiterlaufend = null;
  const t0 = Date.now();
  const ph: Record<string, unknown> = {};
  const mark = (n: string): void => { ph[n] = Date.now() - t0; };
  letztePhasen = ph;
  const service = createWorkJobService();
  let jobId: string | null = null;
  let key = l.schluessel ?? `pruefjob:${randomUUID()}`;
  if (l.schluessel) {
    const v = await vorhandenerTypAuftrag(l.schluessel);
    if (v && AKTIV_ODER_FERTIG.includes(v.state)) { jobId = v.id; zaehler.typen_wiederverwendet = (zaehler.typen_wiederverwendet ?? 0) + 1; }
    else if (v) key = `${l.schluessel}:${v.n}`;
    mark('vorhanden_ms'); ph.wiederverwendet = !!jobId;
  }
  if (!jobId && !(await knotenAuftragSchalter('pruefknoten'))) { knotenGrund = 'Schalter pruefknoten AUS.'; return null; }
  mark('schalter_ms');
  const freie = jobId ? [] : await freieKnoten();
  mark('knoten_ms');
  if (!jobId && !freie.length) {
    zaehler.kein_knoten++;
    knotenGrund = `Kein Pruefknoten registriert bzw. frei (Faehigkeit pruefcontainer, Heartbeat juenger als ${envZahl('SYNAPSE_WORK_NODE_FRESHNESS_SECONDS', 120)} s, nicht gesperrt).`;
    return null;
  }
  if (!jobId) {
    void raeumeNutzlastAuf();
    const ref = await speichereNutzlast({ typ: 'pruefcontainer_nachricht', nachricht: l.nachricht, zeitlimit_ms: l.laufMs }, { richtung: 'eingabe' });
    mark('nutzlast_ms');
    // P24-T19: Frist ab NACH dem Speichern; mit Schluessel die Nachlauf-Frist, damit der Auftrag ueber das Budget hinaus laufen darf.
    const frist = l.schluessel ? Math.max(l.gesamtMs, envZahl('SYNAPSE_PRUEFKNOTEN_TYPEN_NACHLAUF_MS', 300_000)) : Math.max(l.pollMs, restFrist(t0, l.gesamtMs));
    const deadline = new Date(Date.now() + frist).toISOString();
    const job = await service.enqueue({
      kind: PRUEFJOB_KIND, capability: PRUEFJOB_CAPABILITY, project: PRUEFJOB_PROJEKT, scope: l.scope, inputRef: ref,
      resourceNeed: { cpu: 1, ram: l.ramMb, vram: 0, gpu: false },
      priority: l.priority, idempotencyKey: key, deadline,
    });
    await verknuepfeNutzlast(ref, job.id);
    jobId = job.id;
    mark('enqueue_ms');
  }
  const job = { id: jobId };
  const claimFrist = t0 + l.claimMs;
  const ende = t0 + l.gesamtMs;
  for (;;) {
    await warte(l.pollMs);
    const j = await service.get(job.id, PRUEFJOB_PROJEKT);
    if (!j) return null;
    if (j.state !== 'pending' && ph.uebernommen_ms === undefined) mark('uebernommen_ms');
    if (j.state === 'completed' && j.outputRef) {
      mark('fertig_ms');
      const aus = await leseNutzlast(j.outputRef) as { antwort?: Record<string, unknown> } | null;
      mark('ergebnis_ms');
      if (!aus?.antwort) { zaehler.knoten_fehler++; letzter = { job: job.id, knoten: j.ownerNode, fehler: 'Ausgabe ohne antwort' }; knotenGrund = `Pruefknoten ${j.ownerNode ?? '?'} lieferte keine Antwort.`; return null; }
      letzter = { job: job.id, scope: l.scope, knoten: j.ownerNode, ms: Date.now() - t0 };
      return { antwort: aus.antwort, knoten: j.ownerNode ?? '?', host: j.ownerNode ? knotenHosts.get(j.ownerNode) : undefined };
    }
    if (['failed', 'cancelled', 'expired'].includes(j.state)) {
      zaehler.knoten_fehler++; letzter = { job: job.id, state: j.state, fehler: j.errorCode };
      knotenGrund = `Auftrag ${job.id} ${j.state}${j.ownerNode ? ` auf Pruefknoten ${j.ownerNode}` : ''}${j.errorCode ? ` (${j.errorCode})` : ''}.`;
      return null;
    }
    const offen = j.state === 'pending';
    if (l.schluessel && Date.now() > ende) {
      // P24-T19: nicht abbrechen - der Auftrag laeuft weiter, die naechste Pruefung desselben Inhalts bekommt das Ergebnis.
      weiterlaufend = job.id;
      zaehler.typen_weiterlaufend = (zaehler.typen_weiterlaufend ?? 0) + 1;
      letzter = { job: job.id, scope: l.scope, state: j.state, fehler: 'Budget, laeuft weiter' };
      knotenGrund = `Typpruefung (Auftrag ${job.id}, ${j.state}) laeuft am Pruefknoten weiter; die naechste Pruefung desselben Inhalts bekommt das Ergebnis.`;
      return null;
    }
    if (!l.schluessel && ((offen && Date.now() > claimFrist) || Date.now() > ende)) {
      // Build: niemand hat uebernommen bzw. Frist vorbei: Auftrag beenden (Bestand).
      await getPool().query("UPDATE work_jobs SET state='cancelled',updated_at=clock_timestamp() WHERE id=$1 AND state='pending'", [job.id]).catch(() => undefined);
      if (offen) zaehler.nicht_uebernommen++; else zaehler.knoten_fehler++;
      letzter = { job: job.id, scope: l.scope, state: j.state, fehler: offen ? 'nicht uebernommen' : 'Frist' };
      knotenGrund = offen
        ? `Auftrag nicht innerhalb von ${Math.round(l.claimMs / 100) / 10} s uebernommen (freie Pruefknoten: ${freie.join(', ')}).`
        : `Pruefknoten ${j.ownerNode ?? '?'} hat nicht innerhalb von ${Math.round(l.gesamtMs / 100) / 10} s geliefert.`;
      return null;
    }
  }
}

function baueNachricht(a: BuildAuftrag): Record<string, unknown> {
  const zeitlimit_s = Math.max(1, Math.round(a.zeitlimit_ms / 1000));
  const inhalt = { dateien: a.dateien, projekte: a.projekte, zeitlimit_s, heap_mb: a.heap_mb,
    ...(a.rust_abhaengigkeitscache ? { rust_abhaengigkeitscache: a.rust_abhaengigkeitscache } : {}),
    ...(a.rust_pruefung_buildcode ? { rust_pruefung_buildcode: a.rust_pruefung_buildcode } : {}),
    ...(a.rust_buildcode_ohne_landlock ? { rust_buildcode_ohne_landlock: a.rust_buildcode_ohne_landlock } : {}),
    ...(a.python_version ? { python_version: a.python_version } : {}) };
  return a.art ? { [a.art]: inhalt } : { build: inhalt };
}

/** PG-Ortswahl, dieselbe für kleine und große Builds. Explizites Server-Aus bleibt wirksam. */
async function buildOrtswahl(a: BuildAuftrag): Promise<{ pcBevorzugt: boolean; serverAus: boolean }> {
  const [pc, serverAus] = await Promise.all([
    leseProfilProduktSchalterGepuffert('pruefknoten_bevorzugt', a.project ?? null),
    knotenAuftragSchalter('pruefcontainer_server_aus'),
  ]);
  return { pcBevorzugt: pc.letzter_fehler ? true : pc.aktiv, serverAus };
}

export async function vermittleBuildPruefung(
  a: BuildAuftrag, server: ((a: BuildAuftrag) => Promise<BuildLaufErgebnis>) | null,
  dienste: { ortswahl: typeof buildOrtswahl; knoten: typeof aufKnoten } = { ortswahl: buildOrtswahl, knoten: aufKnoten },
): Promise<BuildLaufErgebnis> {
  zaehler.auftraege++;
  knotenGrund = '';
  const t0 = Date.now();
  const art = a.art ?? 'build';
  const wahl = await dienste.ortswahl(a);
  const nurKnoten = a.pruefknoten_erforderlich === true || wahl.serverAus;
  const serverLauf = async (grund: string): Promise<BuildLaufErgebnis | null> => {
    if (!server || nurKnoten) return null;
    zaehler.server++;
    try {
      const r = await server(a);
      return { ...r, ausgefuehrt_auf: 'unraid', grund };
    } catch (error) {
      return {
        status: 'nicht_verfuegbar', dauer_ms: Date.now() - t0, projekte: [], diagnosen: [],
        grund: 'unraid_start_fehlgeschlagen', hinweis: `Unraid-Prüfcontainer: ${(error as Error).message}`,
      };
    }
  };

  let zuerstUnraid: BuildLaufErgebnis | null = null;
  if (!wahl.pcBevorzugt && !nurKnoten) {
    zuerstUnraid = await serverLauf('unraid_bevorzugt');
    if (zuerstUnraid && zuerstUnraid.status !== 'nicht_verfuegbar') return zuerstUnraid;
  }

  try {
    const k = await dienste.knoten({ scope: art, priority: 'hintergrund', nachricht: baueNachricht(a), laufMs: a.zeitlimit_ms + 30_000,
      claimMs: envZahl('SYNAPSE_PRUEFKNOTEN_CLAIM_MS', 15_000), gesamtMs: a.zeitlimit_ms + 120_000, pollMs: 1000,
      ramMb: Math.max(512, Math.round(a.heap_mb) + 512) });
    const roh = k?.antwort[art] as BuildLaufErgebnis | undefined;
    if (k && ((a.rust_abhaengigkeitscache?.aktiv && !roh?.abhaengigkeitscache) ||
        (a.rust_pruefung_buildcode?.aktiv && !roh?.rust_pruefung_buildcode) ||
        (a.rust_pruefung_buildcode?.aktiv && a.rust_buildcode_ohne_landlock?.aktiv
          && (!roh?.rust_buildcode_ohne_landlock || roh.projekte.some((p: BuildLaufErgebnis['projekte'][number]) => p.status === 'konfiguration' && !p.sperre))))) {
      zaehler.knoten_fehler++;
      knotenGrund = 'Pruefknoten verwendet noch ein Image ohne den angeforderten Rust-Pruefmodus.';
    } else if (k && roh) {
      zaehler.knoten++;
      const host = k.host ?? k.knoten;
      return { ...roh, dauer_ms: roh.dauer_ms || Date.now() - t0, ausgefuehrt_auf: host,
        grund: nurKnoten ? 'pc_knoten_erforderlich' : wahl.pcBevorzugt ? 'pc_knoten_bevorzugt' : 'unraid_nicht_verfuegbar' };
    } else if (k) {
      zaehler.knoten_fehler++;
      letzter = { knoten: k.knoten, fehler: `Antwort ohne ${art}` };
      knotenGrund = `Pruefknoten ${k.knoten}: Antwort ohne ${art}.`;
    }
  } catch (err) {
    zaehler.knoten_fehler++;
    letzter = { fehler: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200) };
  }

  const rueckfall = zuerstUnraid ?? await serverLauf('pc_knoten_nicht_verfuegbar');
  if (rueckfall) return rueckfall;
  zaehler.server_aus++;
  return { status: 'nicht_verfuegbar', dauer_ms: Date.now() - t0, projekte: [], diagnosen: [],
    grund: nurKnoten ? 'pc_knoten_erforderlich' : 'unraid_nicht_verfuegbar',
    hinweis: nurKnoten ? knotenGrund || 'Der ausdrücklich verlangte PC-Prüfknoten ist nicht verfügbar.'
      : 'Der Unraid-Prüfcontainer ist in diesem Prozess ausgeschaltet.' };
}

/**
 * P24-T17 Phase 2: Plan-Typpruefung vermitteln. nachricht(restMs) baut {typen:{...engine, auftrag, heap_mb}} wie
 * PruefContainer.pruefeTypen; server(restMs) prueft mit dem Restbudget auf dem Server; leer() baut die Leer-Antwort.
 */
export async function vermittleTypPruefung<R extends Record<string, unknown>>(budgetMs: number,
  nachricht: (restMs: number) => Promise<Record<string, unknown>>,
  server: ((restMs: number) => Promise<R>) | null,
  leer: (status: 'zeitlimit' | 'nicht_verfuegbar', hinweis: string, ms: number) => R): Promise<R> {
  zaehler.typen++;
  knotenGrund = '';
  const t0 = Date.now();
  try {
    {
      // P24-T19: Container-Budget = Nachlauf (der Auftrag darf ueber das Plan-Budget hinaus laufen); Schluessel ohne budget_ms.
      const nachlauf = Math.max(budgetMs, envZahl('SYNAPSE_PRUEFKNOTEN_TYPEN_NACHLAUF_MS', 300_000));
      const tn = Date.now();
      const n = await nachricht(nachlauf);
      const nachrichtMs = Date.now() - tn;
      const tk = Date.now();
      // P24-T22 (a)+(b) nur mit Schalter pruefknoten_quellen_cache; AUS = Bestand.
      const schalterAn = (await leseProfilProduktSchalterGepuffert(QUELLEN_CACHE_FUNKTION, null).catch(() => ({ aktiv: false }))).aktiv === true;
      if (schalterAn) await freieKnoten();
      const cacheAn = schalterAn && alleKnotenMitHash;
      let schluessel: string;
      let senden = n;
      let hashes: string[] = [];
      const qph: Record<string, unknown> = { quellen_cache: cacheAn, quellen_schalter: schalterAn, knoten_mit_hash: alleKnotenMitHash };
      if (cacheAn) {
        hashes = (auftragVon(n).quellen ?? []).map((q) => shaText(q.content ?? ''));
        qph.quellen_hash_ms = Date.now() - tk;
        schluessel = typenSchluesselHashes(n, hashes);
        const r = reduziereQuellen(n, hashes, knotenHat);
        senden = r.nachricht;
        quellenZaehler.auftraege++; quellenZaehler.gesendet += r.gesendet; quellenZaehler.ausgelassen += r.ausgelassen;
        quellenZaehler.bytes_gesendet += r.bytes_gesendet; quellenZaehler.bytes_gespart += r.bytes_gespart;
        Object.assign(qph, { quellen_anzahl: hashes.length, quellen_gesendet: r.gesendet, quellen_ausgelassen: r.ausgelassen, quellen_bytes_gesendet: r.bytes_gesendet, quellen_bytes_gespart: r.bytes_gespart });
      } else {
        schluessel = typenSchluessel(n);
      }
      const schluesselMs = Date.now() - tk;
      const claimMs = Math.min(envZahl('SYNAPSE_PRUEFKNOTEN_TYPEN_CLAIM_MS', 3000), Math.max(500, Math.floor(budgetMs / 2)));
      let k = await aufKnoten({ scope: 'typen', priority: 'interaktiv', nachricht: senden, laufMs: nachlauf + 2000,
        claimMs, gesamtMs: budgetMs, pollMs: 200, ramMb: 2048, schluessel });
      let phasenErst = letztePhasen;
      if (cacheAn && k && (k.antwort as { _fehlende_quellen?: unknown })._fehlende_quellen) {
        // Knoten hat Inhalte nicht (Neustart/anderer Knoten): Wissen verwerfen, alles im Restbudget nachreichen.
        knotenHat.clear();
        quellenZaehler.nachgereicht++;
        qph.nachgereicht = true;
        qph.fehlend = (k.antwort as { _fehlende_anzahl?: unknown })._fehlende_anzahl ?? null;
        const restMs = budgetMs - (Date.now() - t0);
        const voll = reduziereQuellen(n, hashes, knotenHat).nachricht;
        k = restMs > 1000 ? await aufKnoten({ scope: 'typen', priority: 'interaktiv', nachricht: voll, laufMs: nachlauf + 2000,
          claimMs: Math.min(claimMs, Math.floor(restMs / 2)), gesamtMs: restMs, pollMs: 200, ramMb: 2048, schluessel: `${schluessel}:voll` }) : null;
        if (!k && !weiterlaufend) knotenGrund = knotenGrund || 'Pruefknoten fehlten Quellen, Restbudget fuer das Nachreichen zu klein.';
        phasenErst = letztePhasen;
      }
      if (cacheAn && k && k.antwort.typen) for (const h of hashes) knotenHat.add(h);
      if (phasenErst) {
        Object.assign(phasenErst, qph);
        phasenErst.nachricht_bauen_ms = nachrichtMs; phasenErst.schluessel_ms = schluesselMs;
        // Groesse ohne erneutes JSON der 66 MB: Summe der Quelltextlaengen.
        phasenErst.quellen_bytes = (auftragVon(n).quellen ?? []).reduce((s, q) => s + (q.content?.length ?? 0), 0);
        phasenErst.knoten = (k?.antwort as { _knoten_phasen?: unknown } | undefined)?._knoten_phasen ?? null;
      }
      const roh = k?.antwort.typen as R | undefined;
      if (k && roh) { zaehler.typen_knoten++; return { ...roh, ort: `pruefknoten:${k.knoten}`, ort_ms: Date.now() - t0, phasen: { ...letztePhasen, gesamt_ms: Date.now() - t0 } }; }
      if (weiterlaufend) return leer('zeitlimit', `${knotenGrund} Keine Typ-Sperre.`, Date.now() - t0);
    }
  } catch (err) {
    letzter = { scope: 'typen', fehler: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200) };
  }
  const rest = budgetMs - (Date.now() - t0);
  if (!server || await knotenAuftragSchalter('pruefcontainer_server_aus')) {
    return leer('nicht_verfuegbar', `${knotenGrund || 'Pruefknoten nicht genutzt.'} ${server ? 'Server-Pruefcontainer abgeschaltet (Schalter pruefcontainer_server_aus)' : 'Kein Server-Pruefcontainer'}; keine Typ-Sperre.`, Date.now() - t0);
  }
  if (rest <= 500) return leer('zeitlimit', `Typbudget (${budgetMs} ms) verbraucht. ${knotenGrund}; keine Typ-Sperre.`, Date.now() - t0);
  zaehler.typen_server++;
  return server(rest);
}

/** Ohne Server-Container (PRUEFCONTAINER=0, Docker/Image fehlt): nur Pruefknoten fuer die Build-Pruefung. */
export function registriereNurKnotenPruefer(): void {
  startePruefknotenVermittler();
  registriereBuildPruefer({
    pruefe: (a) => vermittleBuildPruefung(a, null),
    setzeBudget: () => false,
    budget: () => ({ speicher_mb: 0, tmpfs_mb: 0 }),
  });
}
