/**
 * P22-T341 Schritt 2/3 (Koordinator 26.11.2026, Regel 3012b6d1 'alles ueber die API'): dieser Knoten rechnet Embedding-
 * Auftraege der API (work_jobs kind 'embedding', capability 'embedding') mit seinem LOKALEN Ollama. Weg wie beim Pruefknoten
 * (pruefknoten.ts): POST .../work/claims (kinds ['embedding']) -> .../nutzlast/lesen {texte, modell, zeitlimit_ms} -> rechnen
 * -> .../nutzlast {vektoren} -> stage -> complete; bei Fehler release (der Server faellt dann auf CPU zurueck).
 * Der Server steuert diesen Rechner nie direkt; die Leitung ist die URL-Kette des Agenten (LAN bevorzugt, sonst Tunnel).
 * Reihenfolge/Anteile/Policy entscheidet der Server (rest-api services/embedding-vermittler.ts, authorizeJob).
 * EIN/AUS: allein der PG-Produkt-Schalter embedding_knoten_auftrag (Standard AUS; Koordinator 26.11.2026: keine Env-Schalter
 *   am Knoten). Die Faehigkeit 'embedding' meldet der Knoten immer (der Server vergibt ohne Schalter nichts). Die Claim-Antwort
 *   traegt embeddingAuftrag (Schalterstand): AN -> Takt 500 ms (Suchfrist ~3 s), AUS/alter Server -> 60 s Pause.
 * P22-T341 C (Analyse dcb62088): PARALLEL statt seriell. Die Claim-Antwort traegt die PG-Einstellwerte parallel (knoten_parallel),
 *   sucheReserve und taktMs. Laufen >= parallel - sucheReserve Auftraege, claimt der Knoten nur noch priority 'interaktiv'
 *   (Body priorities), damit eine Suche nie hinter Wissen/Verlauf wartet. Zeitlimit je Auftrag = Restzeit bis deadline_ms.
 */
import { createHash } from 'node:crypto';

/** Immer true: der Schalter liegt in PG (embedding_knoten_auftrag), nicht in der Env. */
export const EMBEDDING_AUFTRAG_AN = true;
const TAKT_AN_MS = 500;
/** Rueckfall ohne Werte vom Server (alter Server): wie bisher einer gleichzeitig, keine Reserve. */
const PARALLEL_STD = 1;
const LIMIT_MAX = 8;
const PAUSE_AUS_MS = 60_000;
export const EMBEDDING_KIND = 'embedding';

/** Haengt die Faehigkeit 'embedding' an. Profil = Modellname. */
export function mitEmbeddingFaehigkeit<T extends object>(input: T, modell: string): T {
  if (!EMBEDDING_AUFTRAG_AN) return input;
  const roh = input as Record<string, unknown>;
  const vorhanden = Array.isArray(roh.capabilities) ? (roh.capabilities as Array<{ id?: unknown }>).filter((c) => c?.id !== EMBEDDING_KIND) : [];
  const faehigkeit = { id: EMBEDDING_KIND, profileRef: { scope: 'embedding', id: 'ollama', revision: '1', sha256: createHash('sha256').update(String(modell)).digest('hex') },
    parameters: { modell: String(modell) } };
  return { ...input, capabilities: [...vorhanden, faehigkeit] };
}

type Api = <T>(path: string, body: unknown) => Promise<T>;
interface Claim { id: string; kind: string; claimToken: string }
export interface EmbeddingAuftragOptionen {
  api: Api; nodeId: string; bootId: string; stopped: () => boolean; sleep: (ms: number) => Promise<void>;
  rechne: (texte: string[], modell: string, signal: AbortSignal) => Promise<number[][]>;
}

const zaehler = { auftraege: 0, fertig: 0, fehler: 0, texte: 0 };
export function embeddingAuftragZaehler(): Record<string, number> { return { ...zaehler }; }

/**
 * Prueft die Eingabe-Nutzlast; wirft bei ungueltiger Form. zeitlimitMs = Restzeit bis deadline_ms (falls vorhanden), hoechstens
 * zeitlimit_ms, mindestens 500 ms (Uhrversatz Server/Knoten faengt die Obergrenze zeitlimit_ms ab).
 */
export function texteAusNutzlast(daten: unknown, jetzt = Date.now()): { texte: string[]; modell: string; zeitlimitMs: number } {
  const d = (daten ?? {}) as { texte?: unknown; modell?: unknown; zeitlimit_ms?: unknown; deadline_ms?: unknown };
  if (!Array.isArray(d.texte) || d.texte.length === 0 || d.texte.some((t) => typeof t !== 'string')) throw new Error('Nutzlast ohne texte');
  const limit = Math.max(1000, Number(d.zeitlimit_ms) || 60_000);
  const deadline = Number(d.deadline_ms);
  const zeitlimitMs = Number.isFinite(deadline) && deadline > 0 ? Math.max(500, Math.min(limit, deadline - jetzt)) : limit;
  return { texte: d.texte as string[], modell: typeof d.modell === 'string' ? d.modell : '', zeitlimitMs };
}

/**
 * Reine Claim-Regel (P22-T341 C, testbar): wie viele Auftraege jetzt holen und ob nur Suchen.
 * laufend >= parallel -> nichts; laufend >= parallel - reserve -> nur 'interaktiv' bis parallel; sonst Hintergrund bis parallel - reserve.
 */
export function claimPlan(laufend: number, parallel: number, reserve: number): { limit: number; nurInteraktiv: boolean } {
  const p = Math.max(1, Math.trunc(Number(parallel)) || 1);
  const r = Math.min(p - 1, Math.max(0, Math.trunc(Number(reserve)) || 0));
  const l = Math.max(0, Math.trunc(Number(laufend)) || 0);
  if (l >= p) return { limit: 0, nurInteraktiv: false };
  if (l >= p - r) return { limit: Math.min(LIMIT_MAX, p - l), nurInteraktiv: true };
  return { limit: Math.min(LIMIT_MAX, p - r - l), nurInteraktiv: false };
}

async function fuehreAus(o: EmbeddingAuftragOptionen, basis: string, job: Claim): Promise<void> {
  zaehler.auftraege++;
  const lease = { bootGeneration: o.bootId, claimToken: job.claimToken };
  const pfad = `${basis}/work/jobs/${encodeURIComponent(job.id)}`;
  const ctrl = new AbortController();
  let uhr: NodeJS.Timeout | null = null;
  try {
    const n = await o.api<{ inputRef: unknown; daten: unknown }>(`${pfad}/nutzlast/lesen`, lease);
    const { texte, modell, zeitlimitMs } = texteAusNutzlast(n.daten);
    uhr = setTimeout(() => ctrl.abort(), zeitlimitMs);
    const vektoren = await o.rechne(texte, modell, ctrl.signal);
    if (vektoren.length !== texte.length) throw new Error(`Vektoranzahl ${vektoren.length} statt ${texte.length}`);
    const aus = await o.api<{ outputRef: unknown }>(`${pfad}/nutzlast`, { ...lease, daten: { vektoren } });
    await o.api(`${pfad}/stage`, { ...lease, outputRef: aus.outputRef });
    const c = await o.api<{ completed?: boolean }>(`${pfad}/complete`, { ...lease, inputRef: n.inputRef });
    if (!c.completed) throw new Error('complete abgelehnt');
    zaehler.fertig++;
    zaehler.texte += texte.length;
  } catch (err) {
    zaehler.fehler++;
    console.error(`[EmbeddingAuftrag] Auftrag ${job.id} gescheitert:`, err instanceof Error ? err.message : err);
    await o.api(`${pfad}/release`, lease).catch(() => undefined);
  } finally {
    if (uhr) clearTimeout(uhr);
  }
}

/**
 * Claim-Schleife fuer Embedding-Auftraege: bis zu parallel gleichzeitig (Werte aus der Claim-Antwort, PG), Such-Reserve.
 * Fremde Auftragsarten werden sofort zurueckgegeben.
 */
export async function embeddingAuftragLoop(o: EmbeddingAuftragOptionen): Promise<void> {
  if (!EMBEDDING_AUFTRAG_AN) return;
  const basis = `/api/embedding-nodes/${encodeURIComponent(o.nodeId)}`;
  console.error('[EmbeddingAuftrag] aktiv');
  const laufend = new Set<Promise<void>>();
  let parallel = PARALLEL_STD;
  let reserve = 0;
  let takt = TAKT_AN_MS;
  while (!o.stopped()) {
    try {
      const plan = claimPlan(laufend.size, parallel, reserve);
      if (plan.limit < 1) { await Promise.race([...laufend, o.sleep(takt)]); continue; }
      const r = await o.api<{ claims?: Claim[]; embeddingAuftrag?: boolean; parallel?: unknown; sucheReserve?: unknown; taktMs?: unknown }>(
        `${basis}/work/claims`, { bootGeneration: o.bootId, limit: plan.limit, leaseSeconds: 120, kinds: [EMBEDDING_KIND],
          ...(plan.nurInteraktiv ? { priorities: ['interaktiv'] } : {}) });
      if (Number.isInteger(r.parallel) && (r.parallel as number) >= 1) parallel = r.parallel as number;
      if (Number.isInteger(r.sucheReserve) && (r.sucheReserve as number) >= 0) reserve = r.sucheReserve as number;
      if (Number.isInteger(r.taktMs) && (r.taktMs as number) >= 50) takt = r.taktMs as number;
      const claims = r.claims ?? [];
      for (const j of claims.filter((x) => x.kind !== EMBEDDING_KIND)) {
        await o.api(`${basis}/work/jobs/${encodeURIComponent(j.id)}/release`, { bootGeneration: o.bootId, claimToken: j.claimToken }).catch(() => undefined);
      }
      const jobs = claims.filter((x) => x.kind === EMBEDDING_KIND);
      for (const job of jobs) {
        const p: Promise<void> = fuehreAus(o, basis, job).finally(() => { laufend.delete(p); });
        laufend.add(p);
      }
      if (!jobs.length) { await o.sleep(r.embeddingAuftrag === true ? takt : PAUSE_AUS_MS); continue; }
    } catch (err) {
      console.error('[EmbeddingAuftrag] Claim fehlgeschlagen, neuer Versuch:', err instanceof Error ? err.message : err);
      await o.sleep(15_000);
    }
  }
}
