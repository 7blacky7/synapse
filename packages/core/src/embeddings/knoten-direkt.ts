/**
 * P22-T341 (User 14.11.2026; Koordinator/User 26.11.2026): Wissens-, Verlaufs- und Such-Embeddings direkt an einen GPU-Knoten.
 *
 * WIEDERVERWENDUNG: Knoten-Register embedding_knoten (Heartbeat, ollama_url, Modell/Digest/Dimension, active_jobs,
 * max_concurrency, gesperrt_vom_user), Tray-Freigabe compute_node_policy, Projekt-Opt-out compute_project_policy
 * (P20-T9), Standortbindung computeResourceBinding (unraid = intern), derselbe Provider-Code (OllamaEmbeddingProvider mit
 * der ollama_url; Admission je baseUrl ueber mitComputeAdmission) und die Klassen aus embedding-rang.ts.
 *
 * REIHENFOLGE (Regel, User 26.11.2026):
 *   (1) Suchanfragen (art 'query' -> Klasse interaktiv) sofort und vor allem anderen: direkt an einen freien, passenden
 *       Knoten, kurze Frist, keine Queue; sonst CPU.
 *   (2) Wissen (admissionSource 'wissen:*': thought/memory/task/plan) vor (3) Verlauf und Code-Nachzug.
 *   Fairer Anteil statt starrer Vorrang: Hintergrund aus der API belegt je Knoten hoechstens
 *   ceil(max_concurrency * SYNAPSE_EMBEDDING_KNOTEN_ANTEIL) Plaetze (Standard 0.5); davon Verlauf hoechstens
 *   ceil(max_concurrency * SYNAPSE_EMBEDDING_KNOTEN_ANTEIL_VERLAUF) (Standard 0.25). Der Rest bleibt den Code-Claims, die
 *   der Knoten selbst holt (Projekt-Stufen embed_prioritaet gelten dort unveraendert). Umgekehrt bekommt der API-Hintergrund
 *   seinen Anteil auch dann, wenn die Claims den Knoten fuellen (Ollama reiht dann intern ein).
 *   Innerhalb der Klassen gilt die bestehende Projekt-Reihenfolge der Aufrufer unveraendert (hier wird nichts umsortiert).
 * AUSWAHL je Knoten (sonst CPU):
 *   - Heartbeat frisch (SYNAPSE_EMBEDDING_KNOTEN_TTL_S, Standard 90), status ready|busy, nicht gesperrt_vom_user;
 *   - Modellname, Digest und Zieldimension == aktives Profil (embeddingModellKennung); sonst fremde Vektoren;
 *   - Tray-Freigabe: interne Knoten (Standort unraid) immer; sonst compute_node_policy.ausfuehrungsfreigabe, usersperre.embedding
 *     nicht gesetzt, faehigkeit_schalter.embedding nicht false (modus manuell: muss true sein);
 *   - pc_gpu_ausgeschlossen: Projekte mit Opt-out gehen nie an Nicht-interne Knoten. Projekt = options.project, sonst Projekt
 *     des Aufrufers (Principal). Unbekanntes Projekt bei vorhandenem Opt-out irgendeines Projekts -> nur interne Knoten.
 * FRIST: interaktiv SYNAPSE_EMBEDDING_KNOTEN_INTERAKTIV_MS (3000), Hintergrund SYNAPSE_EMBEDDING_KNOTEN_HINTERGRUND_MS (60000);
 *   Fehler/Frist -> Knoten SYNAPSE_EMBEDDING_KNOTEN_PAUSE_S (60) ausgesetzt, Rueckfall CPU.
 * SCHALTER: Produkt-Schalter embedding_knoten_direkt (global, Standard AUS, nur ausdruecklich). Lesefehler -> AUS.
 * DEBUG: knotenDirektDiagnose(). Wirft nie.
 */
import { OllamaEmbeddingProvider } from './ollama.js';
import { embeddingModellKennung } from './modell-profil.js';
import { embeddingKlasse, type EmbeddingKlasse } from '../services/embedding-rang.js';

interface Knoten {
  node_id: string; ollama_url: string; modell: string; modell_digest: string; ziel_dimension: number;
  max_concurrency: number; active_jobs: number;
  ausfuehrungsfreigabe: boolean | null; modus: string | null;
  faehigkeit_schalter: Record<string, boolean> | null; usersperre: Record<string, boolean> | null;
}
export interface KnotenEmbedOptionen { priority?: 'interactive' | 'background'; admissionSource?: string; art?: string; project?: string }

const envZahl = (name: string, std: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : std;
};

const zaehler: Record<string, number> = { knoten_ok: 0, knoten_fehler: 0, kein_knoten: 0, schalter_aus: 0, voll: 0, policy: 0, projekt_ausgeschlossen: 0, modell_fremd: 0 };
let letzterFehler: string | null = null;
let liste: { zeit: number; knoten: Knoten[]; ausgeschlossen: Set<string> } | null = null;
const PAUSE_BIS = new Map<string, number>();
const LAUFEND = new Map<string, Record<EmbeddingKlasse, number>>();
const PROVIDER = new Map<string, OllamaEmbeddingProvider>();

/**
 * P22-T341 Schritt 2/3: Auftragsweg ueber die API (work_jobs, rest-api embedding-vermittler.ts). core kann rest-api nicht
 * importieren, deshalb registriert die API ihn hier. Er hat Vorrang vor dem LAN-Direktweg (Entscheidung e1fe0d8b) und liefert
 * null, wenn Schalter embedding_knoten_auftrag AUS, kein Knoten frei oder Frist vorbei -> bisheriger Weg (CPU-Queue).
 */
export type EmbeddingAuftragWeg = (texte: string[], o: { klasse: EmbeddingKlasse; project: string | null }) => Promise<number[][] | null>;
let auftragWeg: EmbeddingAuftragWeg | null = null;
export function registriereEmbeddingAuftragWeg(fn: EmbeddingAuftragWeg | null): void { auftragWeg = fn; }

async function perAuftrag(texte: string[], o: KnotenEmbedOptionen): Promise<number[][] | null> {
  if (!auftragWeg) return null;
  try {
    const klasse = embeddingKlasse(o.admissionSource, o.priority ?? 'interactive', o.art);
    const r = await auftragWeg(texte, { klasse, project: await aufruferProjekt(o) });
    if (r && r.length === texte.length) { zaehler.auftrag_ok = (zaehler.auftrag_ok ?? 0) + 1; return r; }
    zaehler.auftrag_leer = (zaehler.auftrag_leer ?? 0) + 1;
  } catch (err) {
    zaehler.auftrag_fehler = (zaehler.auftrag_fehler ?? 0) + 1;
    letzterFehler = `auftrag: ${err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160)}`;
  }
  return null;
}
let schalter: { zeit: number; an: boolean } | null = null;

async function schalterAn(): Promise<boolean> {
  const jetzt = Date.now();
  if (schalter && jetzt - schalter.zeit < 5000) return schalter.an;
  let an = false;
  try {
    const { leseProfilProduktSchalterGepuffert } = await import('../services/agent-profil-schalter.js');
    an = (await leseProfilProduktSchalterGepuffert('embedding_knoten_direkt', null)).aktiv === true;
  } catch { an = false; }
  schalter = { zeit: jetzt, an };
  return an;
}

/** Aktives Profil aus der Modellkennung ('<provider>:<modell>|digest:<d>|dim:<n>|...'). */
function profil(): { modell: string; digest: string; dim: number } | null {
  try {
    const k = embeddingModellKennung();
    const modell = /^[^:]+:([^|]+)/.exec(k)?.[1];
    const digest = /digest:([a-f0-9]+)/i.exec(k)?.[1]?.toLowerCase();
    const dim = Number(/dim:(\d+)/.exec(k)?.[1]);
    return modell && digest && dim > 0 ? { modell, digest, dim } : null;
  } catch { return null; }
}

const normDigest = (d: string): string => d.toLowerCase().replace(/^sha256:/, '');

async function knotenListe(): Promise<{ knoten: Knoten[]; ausgeschlossen: Set<string> }> {
  const jetzt = Date.now();
  if (liste && jetzt - liste.zeit < 5000) return liste;
  let knoten: Knoten[] = [];
  let ausgeschlossen = new Set<string>();
  try {
    const { getPool } = await import('../db/client.js');
    const r = await getPool().query<Knoten>(
      `SELECT k.node_id, k.ollama_url, k.modell, k.modell_digest, k.ziel_dimension, k.max_concurrency, k.active_jobs,
              p.ausfuehrungsfreigabe, p.modus, p.faehigkeit_schalter, p.usersperre
         FROM embedding_knoten k LEFT JOIN compute_node_policy p ON p.node_id = k.node_id
        WHERE NOT k.gesperrt_vom_user AND k.status IN ('ready','busy')
          AND k.letzter_kontakt > now() - make_interval(secs => $1)
        ORDER BY k.active_jobs ASC, k.vram_frei_mb DESC`,
      [envZahl('SYNAPSE_EMBEDDING_KNOTEN_TTL_S', 90)]);
    knoten = r.rows;
    const a = await getPool().query<{ project: string }>('SELECT project FROM compute_project_policy WHERE pc_gpu_ausgeschlossen');
    ausgeschlossen = new Set(a.rows.map((x) => x.project));
  } catch (err) {
    letzterFehler = `liste: ${err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160)}`;
    knoten = [];
  }
  liste = { zeit: jetzt, knoten, ausgeschlossen };
  return liste;
}

async function istIntern(nodeId: string): Promise<boolean> {
  try {
    const { computeResourceBinding } = await import('../vertrag/compute-ressourcen.js');
    return computeResourceBinding(nodeId)?.location === 'unraid';
  } catch { return false; }
}

function freigegeben(k: Knoten): boolean {
  if (k.usersperre?.embedding === true) return false;
  if (k.ausfuehrungsfreigabe !== true) return false;
  const f = k.faehigkeit_schalter?.embedding;
  if (f === false) return false;
  if (k.modus === 'manuell' && f !== true) return false;
  return true;
}

async function aufruferProjekt(o: KnotenEmbedOptionen): Promise<string | null> {
  if (o.project) return o.project;
  try {
    const { aktuellerAgentPrincipal } = await import('../services/agent-bezug.js');
    return aktuellerAgentPrincipal()?.project ?? null;
  } catch { return null; }
}

function laufend(nodeId: string): Record<EmbeddingKlasse, number> {
  let l = LAUFEND.get(nodeId);
  if (!l) { l = { interaktiv: 0, code: 0, wissen: 0, verlauf: 0 }; LAUFEND.set(nodeId, l); }
  return l;
}

/** Platz frei nach der Reihenfolge-Regel (Kopfkommentar)? */
function platzFrei(k: Knoten, klasse: EmbeddingKlasse): boolean {
  const max = Math.max(1, k.max_concurrency || 1);
  const l = laufend(k.node_id);
  const meineGesamt = l.interaktiv + l.code + l.wissen + l.verlauf;
  if (klasse === 'interaktiv') return meineGesamt < max || l.interaktiv === 0;
  const hintergrund = l.code + l.wissen + l.verlauf;
  const anteil = Math.max(1, Math.ceil(max * Math.min(1, envZahl('SYNAPSE_EMBEDDING_KNOTEN_ANTEIL', 0.5))));
  if (hintergrund >= anteil) return false;
  if (klasse === 'wissen') return true;
  const anteilVerlauf = Math.max(1, Math.ceil(max * Math.min(1, envZahl('SYNAPSE_EMBEDDING_KNOTEN_ANTEIL_VERLAUF', 0.25))));
  // (3) Verlauf/Code aus der API nur, solange kein Wissen auf diesem Knoten wartet und der eigene Anteil frei ist.
  return l.wissen === 0 && l.verlauf + l.code < anteilVerlauf;
}

async function waehleKnoten(o: KnotenEmbedOptionen, klasse: EmbeddingKlasse): Promise<Knoten | null> {
  const p = profil();
  if (!p) { letzterFehler = 'aktives Profil ohne Modell/Digest/Dimension'; return null; }
  const jetzt = Date.now();
  const { knoten, ausgeschlossen } = await knotenListe();
  const projekt = ausgeschlossen.size ? await aufruferProjekt(o) : null;
  const nurIntern = ausgeschlossen.size > 0 && (!projekt || ausgeschlossen.has(projekt));
  for (const k of knoten) {
    if ((PAUSE_BIS.get(k.node_id) ?? 0) > jetzt) continue;
    const kd = normDigest(k.modell_digest || '');
    if (k.modell !== p.modell || !kd || !(kd.startsWith(p.digest) || p.digest.startsWith(kd)) || Number(k.ziel_dimension) !== p.dim) { zaehler.modell_fremd++; continue; }
    const intern = await istIntern(k.node_id);
    if (!intern && !freigegeben(k)) { zaehler.policy++; continue; }
    if (!intern && nurIntern) { zaehler.projekt_ausgeschlossen++; continue; }
    if (!platzFrei(k, klasse)) { zaehler.voll++; continue; }
    return k;
  }
  return null;
}

async function mitKnoten<T>(o: KnotenEmbedOptionen, lauf: (p: OllamaEmbeddingProvider, signal: AbortSignal) => Promise<T>): Promise<T | null> {
  if (!(await schalterAn())) { zaehler.schalter_aus++; return null; }
  const prioritaet = o.priority ?? 'interactive';
  const klasse = embeddingKlasse(o.admissionSource, prioritaet, o.art);
  const k = await waehleKnoten(o, klasse);
  if (!k) { zaehler.kein_knoten++; return null; }
  let p = PROVIDER.get(k.ollama_url);
  if (!p) { p = new OllamaEmbeddingProvider(k.ollama_url); PROVIDER.set(k.ollama_url, p); }
  const frist = klasse === 'interaktiv' ? envZahl('SYNAPSE_EMBEDDING_KNOTEN_INTERAKTIV_MS', 3000) : envZahl('SYNAPSE_EMBEDDING_KNOTEN_HINTERGRUND_MS', 60000);
  const ctrl = new AbortController();
  const zeit = setTimeout(() => ctrl.abort(), frist);
  const l = laufend(k.node_id);
  l[klasse]++;
  try {
    const r = await lauf(p, ctrl.signal);
    zaehler.knoten_ok++;
    zaehler[`ok_${klasse}`] = (zaehler[`ok_${klasse}`] ?? 0) + 1;
    return r;
  } catch (err) {
    zaehler.knoten_fehler++;
    letzterFehler = `${k.node_id}: ${ctrl.signal.aborted ? `frist ${frist} ms` : (err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160))}`;
    PAUSE_BIS.set(k.node_id, Date.now() + envZahl('SYNAPSE_EMBEDDING_KNOTEN_PAUSE_S', 60) * 1000);
    return null;
  } finally {
    clearTimeout(zeit);
    l[klasse] = Math.max(0, l[klasse] - 1);
  }
}

/** Ein Text (Praefix schon angewendet) ueber einen Knoten; null = bisheriger Weg (CPU/lokale Queue). */
export async function knotenEmbed(text: string, o: KnotenEmbedOptionen): Promise<number[] | null> {
  const a = await perAuftrag([text], o);
  if (a) return a[0];
  return mitKnoten(o, (p, signal) => p.embed(text, signal));
}

/** Mehrere Texte (Praefix schon angewendet) in einem Aufruf ueber einen Knoten; null = bisheriger Weg. */
export async function knotenEmbedBatch(texte: string[], o: KnotenEmbedOptionen): Promise<number[][] | null> {
  const a = await perAuftrag(texte, o);
  if (a) return a;
  return mitKnoten(o, (p, signal) => p.embedBatch(texte, signal));
}

export function knotenDirektDiagnose(): Record<string, unknown> {
  const jetzt = Date.now();
  return {
    schalter: schalter?.an ?? null, ...zaehler, letzter_fehler: letzterFehler, profil: profil(),
    ausgeschlossene_projekte: [...(liste?.ausgeschlossen ?? [])],
    knoten: (liste?.knoten ?? []).map((k) => ({ node_id: k.node_id, laufend: LAUFEND.get(k.node_id) ?? null, active_jobs: k.active_jobs,
      max: k.max_concurrency, ausgesetzt_s: Math.max(0, Math.round(((PAUSE_BIS.get(k.node_id) ?? 0) - jetzt) / 1000)) })),
  };
}
