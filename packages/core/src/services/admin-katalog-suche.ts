/**
 * P23-T10 (User 01.11.2026, Koordinator-Sitzung): ADMIN SCHLANK - Katalogsuche statt Komplettlisten.
 *
 * Kataloge (Produkt-Schalter, reverse/hex/shell_ausgabe-Einstellungen, runtime_ueberwachung, agentennetzwerk) werden im
 * admin-Tool (MCP stdio + REST /mcp) nicht mehr komplett ausgegeben:
 *   - ohne query/Filter/voll: nur Zusammenfassung (Anzahl je Bereich) + Hinweis;
 *   - query: zuerst exakter Name, dann Namensteile (alle Woerter im Namen, z. B. "editor leinwand" -> editor_plan_leinwand),
 *     erst danach Semantik ueber Name + Zweck + Bereich + Begruendung (vorhandene Embedding-Infrastruktur, Vektoren je Prozess
 *     gepuffert). Spezifischere Anfrage = weniger Treffer: Score-Schwelle UND Abstand zum besten Treffer;
 *   - Filter nur_aktiv, nur_abweichend (vom Standard), fehlend_gegenueber_projekt (nur Produkt-Schalter);
 *   - voll:true = Komplettliste seitenweise (limit/offset).
 * Die REST-Routen der Web-UI (agent-profil.ts, agent-runtimes.ts) bleiben unveraendert vollstaendig.
 *
 * EINSTELLWERTE (kein Hardcode): runtime_ueberwachung admin_suche_schwelle_promille, admin_suche_abstand_promille,
 *   admin_suche_max_treffer, admin_suche_seite, admin_suche_einbetten_ms (global; admin runtime_ueberwachung setzen).
 * DEBUG: jede Suchantwort nennt suche (exakt|name|semantisch|woerter|leer) und bei Rueckfall suche_grund;
 *   katalogSucheDiagnose() liefert Zaehler und Puffergroesse.
 */
import { createHash } from 'node:crypto';
import { embed } from '../embeddings/index.js';
import { embeddingModellKennung } from '../embeddings/modell-profil.js';
import { ensureCollection, collectionExists } from '../qdrant/collections.js';
import { insertVectors, searchVectors, scrollePunkteMitPayload } from '../qdrant/operations.js';

export interface KatalogEintrag {
  name: string;
  /** schalter: wert ist aktiv (boolean); wert: Einstellwert. */
  art: 'schalter' | 'wert';
  wert: unknown;
  ebene?: string | null;
  quelle?: string | null;
  /** Eine Zeile Zweck. */
  zweck?: string | null;
  bereich: string;
  standard?: unknown;
  abweichend?: boolean;
  begruendung?: string | null;
  /** P22-T345: Detailbeschreibung (Wirkung, betroffene Tools/Antwortfelder, Ebenen) - Teil des eingebetteten Texts. */
  details?: string | null;
}

export interface KatalogSuchWerte {
  schwelle_promille: number;
  abstand_promille: number;
  max_treffer: number;
  seite: number;
  einbetten_ms: number;
}

/** Neue admin-Parameter (in W1B_ADMIN_PARAMETER eingehaengt, damit stdio und REST dasselbe Schema haben). */
export const ADMIN_SUCHE_PARAMETER: Record<string, Record<string, unknown>> = {
  query: { type: 'string', description: 'Katalogsuche (profil_schalter_status, reverse/hex/shell_ausgabe_einstellungen status, runtime_ueberwachung status, agentennetzwerk status): Name, Namensteile oder Thema (fall-admin-schalter-suchen)' },
  nur_aktiv: { type: 'boolean', description: 'Katalogsuche: nur eingeschaltete Schalter' },
  nur_abweichend: { type: 'boolean', description: 'Katalogsuche: nur Eintraege mit Wert abweichend vom Standard' },
  fehlend_gegenueber_projekt: { type: 'string', description: 'profil_schalter_status: Schalter, die im genannten Projekt an sind, hier aber nicht' },
  voll: { type: 'boolean', description: 'Katalogsuche: Komplettliste seitenweise (limit/offset)' },
  // P22-T345: Zusatzlisten von profil_schalter_status nur auf ausdruecklichen Wunsch, seitenweise.
  katalog: { type: 'boolean', description: 'profil_schalter_status: schalter_katalog (freigegeben/standard/ausnahme_grund) seitenweise mitliefern' },
  verlauf: { type: 'boolean', description: 'profil_schalter_status: schalter_verlauf (letzte Aenderungen) seitenweise mitliefern' },
  limit: { type: 'number', description: 'Katalogsuche: Eintraege je Seite' },
  offset: { type: 'number', description: 'Katalogsuche: Startposition' },
};

export const KATALOG_SKILL = 'fall-admin-schalter-suchen';
const SKILL_ABRUF = `skills(action:"get_full", skill_name:"${KATALOG_SKILL}")`;
export const KATALOG_HINWEIS = 'Keine Komplettliste. Suchen: query:"editor" (Namensteile, sonst Thema); Filter nur_aktiv, nur_abweichend, '
  + 'fehlend_gegenueber_projekt:"<projekt>" (nur Schalter); Komplettliste voll:true mit limit/offset. Details: ' + SKILL_ABRUF;

const zaehler = { suchen: 0, exakt: 0, name: 0, semantisch: 0, woerter: 0, leer: 0, rueckfall_zeit: 0, rueckfall_fehler: 0, eingebettet: 0 };

/** Wirksame Suchwerte (runtime_ueberwachung admin_suche_*; Lesefehler -> Code-Standard dort). */
export async function leseKatalogSuchWerte(): Promise<KatalogSuchWerte> {
  const { leseRuntimeUeberwachungWerte } = await import('./runtime-ueberwachung.js');
  const w = await leseRuntimeUeberwachungWerte();
  return {
    schwelle_promille: w.admin_suche_schwelle_promille,
    abstand_promille: w.admin_suche_abstand_promille,
    max_treffer: w.admin_suche_max_treffer,
    seite: w.admin_suche_seite,
    einbetten_ms: w.admin_suche_einbetten_ms,
  };
}

const norm = (s: string): string => s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
const woerterVon = (s: string): string[] => norm(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 2);

function kosinus(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let s = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? s / Math.sqrt(na * nb) : 0;
}

/**
 * P22-T345: eingebetteter Text = Name + Zweck + Details + Bereich. Stabil je Eintrag: begruendung und Wert bleiben draussen,
 * sonst wuerde der Index je Projekt/Setzen neu eingebettet. Die Wortsuche (Rueckfall) sieht die Begruendung weiter.
 */
function dokText(e: KatalogEintrag): string {
  return [e.name.replace(/_/g, ' '), e.zweck, e.details, e.bereich ? `Bereich ${e.bereich}` : null].filter((x) => typeof x === 'string' && x.trim()).join('. ');
}
function wortText(e: KatalogEintrag): string {
  return [dokText(e), e.begruendung].filter((x) => typeof x === 'string' && x.trim()).join('. ');
}

// P22-T345 INDEX: PG/Code ist die Wahrheit (Katalog), Qdrant nur der Suchindex. Ein Punkt je (katalog, name), feste ID,
// payload inhalt_hash = sha1(Modellkennung + dokText). Nur fehlende/geaenderte Eintraege werden (im Hintergrund, priority
// background) neu eingebettet; insertVectors setzt embedding_modell, ensureCollection registriert die Collection-Kennung
// (Modellwechsel-Erkennung P12-T6). Bis der Index steht: semantisch ueber den frischen Teil bzw. Wortsuche mit Grund.
export const KATALOG_COLLECTION = 'admin_katalog';
const NACHZUG = new Map<string, Promise<void>>();
let letzterNachzugFehler: string | null = null;
let modellKennung = '';

interface IndexPayload { katalog: string; name: string; inhalt_hash: string }

function inhaltsHash(text: string): string {
  return createHash('sha1').update(modellKennung + '\u0000' + text).digest('hex');
}

function punktId(katalog: string, name: string): string {
  const h = createHash('sha1').update(katalog + '\u0000' + name).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const katalogFilter = (katalog: string): Record<string, unknown> => ({ must: [{ key: 'katalog', match: { value: katalog } }] });

/** name -> inhalt_hash der Punkte dieses Katalogs (Collection fehlt -> leer). */
async function leseIndexStand(katalog: string): Promise<Map<string, string>> {
  if (!(await collectionExists(KATALOG_COLLECTION))) return new Map();
  const pkt = await scrollePunkteMitPayload<IndexPayload>(KATALOG_COLLECTION, katalogFilter(katalog), 1000);
  return new Map(pkt.filter((p) => p.payload && typeof p.payload.name === 'string').map((p) => [p.payload.name, p.payload.inhalt_hash]));
}

/** Fehlende/geaenderte Eintraege im Hintergrund einbetten (je Katalog und Prozess hoechstens ein Lauf). */
function zieheIndexNach(katalog: string, offen: Array<{ name: string; text: string; hash: string }>, dim: number): boolean {
  if (!offen.length) return false;
  if (NACHZUG.has(katalog)) return true;
  const lauf = (async () => {
    await ensureCollection(KATALOG_COLLECTION, dim);
    for (let i = 0; i < offen.length; i += 8) {
      const teil = offen.slice(i, i + 8);
      const vek = await Promise.all(teil.map((x) => embed(x.text, { art: 'dokument', priority: 'background' })));
      await insertVectors(KATALOG_COLLECTION, teil.map((x, j) => ({ id: punktId(katalog, x.name), vector: vek[j], payload: { katalog, name: x.name, inhalt_hash: x.hash } })));
      zaehler.eingebettet += teil.length;
    }
    letzterNachzugFehler = null;
  })().catch((err) => {
    letzterNachzugFehler = `${katalog}: ${err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160)}`;
    console.error('[admin-katalog-suche] Index-Nachzug fehlgeschlagen:', letzterNachzugFehler);
  }).finally(() => { NACHZUG.delete(katalog); });
  NACHZUG.set(katalog, lauf);
  return true;
}

export interface KatalogSuchErgebnis {
  art: 'exakt' | 'name' | 'semantisch' | 'woerter' | 'leer';
  treffer: Array<KatalogEintrag & { score?: number; jev?: number }>;
  grund?: string;
  naechste?: string[];
  /** P22-T345: verwandte Eintraege (Kette ueber Namenspraefix, z. B. mod_inbox -> mod_inbox_vorpruefung) */
  verwandt?: string[];
  /** P22-T345: Jev-Sinnpruefung (wie skill_rerank) */
  sinnpruefung?: string;
}

function waehle(bewertet: Array<{ e: KatalogEintrag; score: number }>, schwelle: number, abstand: number, max: number): Array<KatalogEintrag & { score: number }> {
  bewertet.sort((a, b) => b.score - a.score);
  const best = bewertet[0]?.score ?? 0;
  return bewertet.filter((x) => x.score >= schwelle && x.score >= best - abstand).slice(0, max)
    .map((x) => ({ ...x.e, score: Math.round(x.score * 1000) / 1000 }));
}

function wortSuche(eintraege: KatalogEintrag[], query: string, w: KatalogSuchWerte, grund: string): KatalogSuchErgebnis {
  // Rueckfall ohne Embedding: Wortueberlappung (Praefix 6) - Skala anders als Kosinus, daher nur Abstand zum Besten.
  const qw = new Set(woerterVon(query).map((x) => x.slice(0, 6)));
  const bewertet = eintraege.map((e) => {
    const dw = new Set(woerterVon(wortText(e)).map((x) => x.slice(0, 6)));
    let n = 0;
    for (const x of qw) if (dw.has(x)) n++;
    return { e, score: dw.size && qw.size ? n / Math.sqrt(dw.size * qw.size) : 0 };
  }).filter((x) => x.score > 0);
  const treffer = waehle(bewertet, 0, w.abstand_promille / 1000, w.max_treffer);
  zaehler[treffer.length ? 'woerter' : 'leer']++;
  return { art: treffer.length ? 'woerter' : 'leer', treffer, grund: `${grund}. Hinweis: Wortsuche ist nur Rueckfall, Treffer koennen themenfremd sein` };
}

/** Verwandte Eintraege: Namen, die mit einem Treffernamen + '_' beginnen oder deren Praefix ein Treffer ist. */
function verwandteVon(treffer: KatalogEintrag[], eintraege: KatalogEintrag[], max = 8): string[] {
  const t = new Set(treffer.map((e) => e.name));
  const raus: string[] = [];
  for (const e of eintraege) {
    if (t.has(e.name)) continue;
    if (treffer.some((x) => e.name.startsWith(x.name + '_') || x.name.startsWith(e.name + '_'))) raus.push(e.name);
    if (raus.length >= max) break;
  }
  return raus;
}

/**
 * P22-T345 Jev-Sinnpruefung der semantischen Treffer - dieselbe Mechanik wie skill_rerank (skill-rerank.ts): Tor und
 * Kandidatenzahl aus jev_optionen (skill_rerank_tor/_max/_timeout_ms), eigene Jev-Funktion katalog_rerank (Standard AUS,
 * admin jev_schalten), Kosten in jev_aufrufe. Ausfall/aus -> Treffer bleiben (nur semantisch). Wirft nie.
 */
async function pruefeKatalogSinn(katalog: string, query: string, treffer: Array<KatalogEintrag & { score: number }>, project: string | null):
  Promise<{ gelaufen: boolean; grund?: string; tor: number; werte: Map<string, number> }> {
  const werte = new Map<string, number>();
  let tor = 0.5;
  try {
    const { leseJevOptionen } = await import('./jev-optionen.js');
    const { jevKonfig, rufeJev } = await import('./jev-client.js');
    const { jevWirksam } = await import('./jev-schalter.js');
    const opt = await leseJevOptionen();
    tor = opt.skill_rerank_tor;
    if (!treffer.length) return { gelaufen: false, grund: 'keine_kandidaten', tor, werte };
    if (!jevKonfig().key) return { gelaufen: false, grund: 'kein_key', tor, werte };
    const w = await jevWirksam(project, 'katalog_rerank');
    if (!w.an) return { gelaufen: false, grund: w.ebene === 'budget' ? 'budget' : 'aus', tor, werte };
    const liste = treffer.slice(0, opt.skill_rerank_max);
    const state = { katalog, query, eintraege: liste.map((e, i) => ({ i, name: e.name, zweck: e.zweck ?? null, details: e.details ?? null, bereich: e.bereich })) };
    const questions: Record<string, unknown> = {};
    for (const e of state.eintraege) {
      questions[`eintrag_${e.i}`] = { type: 'noul', instructions:
        `Is catalog entry ${e.i} (state.eintraege[${e.i}]: name, purpose "zweck", "details") what someone searching for state.query in catalog state.katalog is looking for? `
        + 'Judge by meaning (effect, affected tools/fields), not by shared words. Give the probability that the answer is yes.' };
    }
    const r = await rufeJev({ funktion: 'katalog_rerank', project, agent_id: null, state, questions, timeout_ms: opt.skill_rerank_timeout_ms });
    if (!r.ok) return { gelaufen: false, grund: r.grund, tor, werte };
    for (const e of state.eintraege) {
      const p = r.daten?.answers?.[`eintrag_${e.i}`]?.noul;
      if (typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1) werte.set(e.name, p);
    }
    return { gelaufen: true, tor, werte };
  } catch (err) {
    console.error('[admin-katalog-suche] Jev-Sinnpruefung fehlgeschlagen, Treffer bleiben ungeprueft:', err instanceof Error ? err.message : err);
    return { gelaufen: false, grund: 'antwort_unlesbar', tor, werte };
  }
}

/** Suche in einem Katalog: exakt -> Namensteile -> Semantik ueber Qdrant-Index (+ Jev) -> Rueckfall Woerter. */
export async function sucheKatalog(eintraege: KatalogEintrag[], query: string, w?: KatalogSuchWerte,
  opt: { katalog?: string; project?: string | null } = {}): Promise<KatalogSuchErgebnis> {
  zaehler.suchen++;
  const katalog = opt.katalog ?? 'allgemein';
  const werte = w ?? await leseKatalogSuchWerte();
  const q = query.trim();
  const qn = norm(q).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const exakt = eintraege.filter((e) => norm(e.name) === qn);
  if (exakt.length) { zaehler.exakt++; return { art: 'exakt', treffer: exakt, verwandt: verwandteVon(exakt, eintraege) }; }
  const qw = woerterVon(q);
  if (qw.length) {
    const name = eintraege.filter((e) => { const n = norm(e.name); return qw.every((x) => n.includes(x)); });
    if (name.length) { zaehler.name++; return { art: 'name', treffer: name }; }
  }
  if (!eintraege.length) { zaehler.leer++; return { art: 'leer', treffer: [] }; }
  try {
    const qv = await embed(q.slice(0, 2000), { art: 'query', priority: 'interactive' });
    try { modellKennung = embeddingModellKennung(); } catch { /* Kennung bleibt; Hash aendert sich dann beim naechsten Mal */ }
    const aktuell = new Map(eintraege.map((e) => { const t = dokText(e); return [e.name, { text: t, hash: inhaltsHash(t) }] as const; }));
    let stand = new Map<string, string>();
    try { stand = await leseIndexStand(katalog); } catch (err) {
      letzterNachzugFehler = `index_lesen: ${err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120)}`;
    }
    const offen = [...aktuell].filter(([n, x]) => stand.get(n) !== x.hash).map(([name, x]) => ({ name, text: x.text, hash: x.hash }));
    const laeuft = zieheIndexNach(katalog, offen, qv.length);
    const frisch = aktuell.size - offen.length;
    if (frisch <= 0) {
      zaehler.rueckfall_zeit++;
      return wortSuche(eintraege, q, werte, `index_wird_aufgebaut (Katalog ${katalog}: ${offen.length} Eintraege werden im Hintergrund in Qdrant ${KATALOG_COLLECTION} eingebettet${laeuft ? '' : ', Nachzug nicht gestartet'})`);
    }
    const res = await searchVectors<IndexPayload>(KATALOG_COLLECTION, qv, Math.min(eintraege.length, 500), katalogFilter(katalog));
    const score = new Map<string, number>();
    for (const r of res) {
      const p = r.payload;
      if (p && aktuell.get(p.name)?.hash === p.inhalt_hash && !score.has(p.name)) score.set(p.name, r.score);
    }
    const bewertet = eintraege.map((e) => ({ e, score: score.get(e.name) ?? 0 }));
    const teilGrund = offen.length ? `index_teilweise (${offen.length} von ${aktuell.size} Eintraegen werden nachgezogen, fehlen in dieser Suche)` : undefined;
    let treffer: Array<KatalogEintrag & { score: number; jev?: number }> = waehle(bewertet, werte.schwelle_promille / 1000, werte.abstand_promille / 1000, werte.max_treffer);
    if (!treffer.length) {
      zaehler.leer++;
      const naechste = [...bewertet].sort((a, b) => b.score - a.score).slice(0, 3).map((x) => `${x.e.name} (${Math.round(x.score * 1000) / 1000})`);
      return { art: 'leer', treffer: [], naechste, grund: [`kein Treffer ueber admin_suche_schwelle_promille=${werte.schwelle_promille}`, teilGrund].filter(Boolean).join('; ') };
    }
    const sinn = await pruefeKatalogSinn(katalog, q, treffer, opt.project ?? null);
    let sinnpruefung: string;
    if (sinn.gelaufen) {
      const vorher = treffer.length;
      treffer = treffer.filter((t) => { const p = sinn.werte.get(t.name); return p === undefined || p >= sinn.tor; })
        .map((t) => (sinn.werte.has(t.name) ? { ...t, jev: Math.round((sinn.werte.get(t.name) as number) * 100) / 100 } : t));
      sinnpruefung = `Jev-Sinnpruefung (Tor ${sinn.tor}): ${treffer.length} von ${vorher} bestanden`;
    } else {
      sinnpruefung = sinn.grund === 'aus' || sinn.grund === 'keine_kandidaten' ? 'Jev-Sinnpruefung aus (admin jev_schalten funktion katalog_rerank), nur semantisch'
        : `Jev-Sinnpruefung ausgefallen (${sinn.grund}), nur semantisch`;
    }
    zaehler.semantisch++;
    return { art: 'semantisch', treffer, verwandt: verwandteVon(treffer, eintraege), sinnpruefung, ...(teilGrund ? { grund: teilGrund } : {}) };
  } catch (err) {
    zaehler.rueckfall_fehler++;
    return wortSuche(eintraege, q, werte, `embedding_nicht_verfuegbar (${err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120)}); Wortsuche`);
  }
}

function trigramme(s: string): Set<string> {
  const t = `  ${norm(s)} `;
  const m = new Set<string>();
  for (let i = 0; i < t.length - 2; i++) m.add(t.slice(i, i + 3));
  return m;
}

/** Aehnliche Namen fuer einen unbekannten Namen: Namensteile, dann Tippfehler-Naehe (Trigramme), dann die Katalogsuche. */
export async function aehnlicheNamen(eingabe: string, eintraege: KatalogEintrag[], max = 6): Promise<string[]> {
  const qw = woerterVon(eingabe);
  if (qw.length) {
    const name = eintraege.filter((e) => { const n = norm(e.name); return qw.every((x) => n.includes(x)); });
    if (name.length) return name.slice(0, max).map((e) => e.name);
  }
  const q = trigramme(eingabe);
  const tri = eintraege.map((e) => {
    const t = trigramme(e.name);
    let n = 0;
    for (const x of q) if (t.has(x)) n++;
    return { name: e.name, score: (2 * n) / (q.size + t.size) };
  }).filter((x) => x.score >= 0.35).sort((a, b) => b.score - a.score).slice(0, max).map((x) => x.name);
  if (tri.length) return tri;
  try {
    const s = await sucheKatalog(eintraege, eingabe, undefined, { katalog: 'namen' });
    return s.treffer.slice(0, max).map((e) => e.name);
  } catch {
    return [];
  }
}

export interface KatalogArgs {
  query?: string;
  nur_aktiv: boolean;
  nur_abweichend: boolean;
  fehlend?: string;
  voll: boolean;
  limit?: number;
  offset: number;
}

export function katalogArgs(a: Record<string, unknown>): KatalogArgs {
  const text = (k: string) => (typeof a[k] === 'string' && (a[k] as string).trim() ? (a[k] as string).trim() : undefined);
  const zahl = (k: string) => (typeof a[k] === 'number' && Number.isFinite(a[k]) ? Math.max(0, Math.trunc(a[k] as number)) : undefined);
  const limit = zahl('limit');
  return {
    query: text('query'), nur_aktiv: a.nur_aktiv === true, nur_abweichend: a.nur_abweichend === true,
    fehlend: text('fehlend_gegenueber_projekt'), voll: a.voll === true, limit: limit && limit > 0 ? limit : undefined, offset: zahl('offset') ?? 0,
  };
}

/** Kompakte Zeile je Treffer: name, aktiv|wert, ebene, quelle, eine Zeile Zweck (Score nur bei Semantik/Woertern). */
export function katalogZeile(e: KatalogEintrag & { score?: number }): Record<string, unknown> {
  const o: Record<string, unknown> = { name: e.name, [e.art === 'schalter' ? 'aktiv' : 'wert']: e.wert };
  if (e.ebene) o.ebene = e.ebene;
  if (e.quelle) o.quelle = e.quelle;
  if (e.zweck) o.zweck = e.zweck.length > 160 ? e.zweck.slice(0, 157) + '...' : e.zweck;
  if (typeof e.score === 'number') o.score = e.score;
  if (typeof (e as { jev?: number }).jev === 'number') o.jev = (e as { jev?: number }).jev;
  return o;
}

export function katalogZusammenfassung(eintraege: KatalogEintrag[]): Record<string, unknown> {
  const je: Record<string, { anzahl: number; aktiv?: number; abweichend?: number }> = {};
  let aktiv = 0, abweichend = 0;
  const schalter = eintraege.some((e) => e.art === 'schalter');
  for (const e of eintraege) {
    const b = je[e.bereich] ?? (je[e.bereich] = { anzahl: 0 });
    b.anzahl++;
    if (e.art === 'schalter' && e.wert === true) { aktiv++; b.aktiv = (b.aktiv ?? 0) + 1; }
    if (e.abweichend) { abweichend++; b.abweichend = (b.abweichend ?? 0) + 1; }
  }
  return { gesamt: eintraege.length, ...(schalter ? { aktiv } : {}), abweichend, je_bereich: je };
}

/**
 * Antwort fuer einen Katalog nach query/Filtern/voll. fehlendIn liefert die Namen, die im genannten Projekt aktiv sind
 * (nur Produkt-Schalter); ohne fehlendIn wird der Filter mit Hinweis ignoriert.
 */
export async function katalogAntwort(
  katalog: string, eintraege: KatalogEintrag[], a: Record<string, unknown>,
  opt: { fehlendIn?: (projekt: string) => Promise<Set<string>> } = {},
): Promise<Record<string, unknown>> {
  const k = katalogArgs(a);
  if (!k.query && !k.nur_aktiv && !k.nur_abweichend && !k.fehlend && !k.voll) {
    return { katalog, zusammenfassung: katalogZusammenfassung(eintraege), hinweis: KATALOG_HINWEIS };
  }
  const werte = await leseKatalogSuchWerte();
  const hinweise: string[] = [];
  const filter: string[] = [];
  let menge = eintraege;
  if (k.nur_aktiv) { menge = menge.filter((e) => e.wert === true); filter.push('nur_aktiv'); }
  if (k.nur_abweichend) { menge = menge.filter((e) => e.abweichend === true); filter.push('nur_abweichend'); }
  if (k.fehlend) {
    if (!opt.fehlendIn) hinweise.push('fehlend_gegenueber_projekt gilt nur fuer profil_schalter_status, ignoriert.');
    else {
      const an = await opt.fehlendIn(k.fehlend);
      menge = menge.filter((e) => an.has(e.name) && e.wert !== true);
      filter.push(`fehlend_gegenueber_projekt:${k.fehlend}`);
    }
  }
  let suche: KatalogSuchErgebnis | null = null;
  if (k.query) {
    suche = await sucheKatalog(menge, k.query, werte, { katalog, project: typeof a.project === 'string' ? a.project : null });
    menge = suche.treffer;
  }
  const gesamt = menge.length;
  const limit = k.limit ?? (k.voll ? werte.seite : werte.max_treffer);
  const seite = menge.slice(k.offset, k.offset + limit);
  const rest = gesamt - k.offset - seite.length;
  if (rest > 0) hinweise.push(`Weitere ${rest}: offset:${k.offset + seite.length}${k.query ? ' oder genauere query' : ''}.`);
  if (suche && !suche.treffer.length) hinweise.push('Kein Treffer: andere Woerter, Namensteile oder voll:true. ' + SKILL_ABRUF);
  return {
    katalog,
    ...(suche ? { suche: suche.art, ...(suche.grund ? { suche_grund: suche.grund } : {}), ...(suche.naechste ? { naechste: suche.naechste } : {}),
      ...(suche.sinnpruefung ? { sinnpruefung: suche.sinnpruefung } : {}), ...(suche.verwandt?.length ? { verwandt: suche.verwandt } : {}) } : {}),
    ...(filter.length ? { filter } : {}),
    anzahl: gesamt,
    treffer: seite.map(katalogZeile),
    ...(rest > 0 ? { weitere: rest, naechster_offset: k.offset + seite.length } : {}),
    ...(hinweise.length ? { hinweis: hinweise.join(' ') } : {}),
  };
}

/**
 * Schema: grosse enums (action, profil_funktion, ueberwachung_namen ...) werden freie Strings - der Server prueft und nennt
 * bei unbekanntem Namen aehnliche Treffer. Kopie; kleine enums (Modi, Ebenen) bleiben.
 */
export const ADMIN_ENUM_MAX = 12;
export function ohneGrosseEnums(props: Record<string, unknown>, max = ADMIN_ENUM_MAX): Record<string, Record<string, unknown>> {
  const aus: Record<string, Record<string, unknown>> = {};
  for (const [name, roh] of Object.entries(props)) {
    if (!roh || typeof roh !== 'object' || Array.isArray(roh)) continue;
    const p = { ...(roh as Record<string, unknown>) };
    if (Array.isArray(p.enum) && p.enum.length > max) delete p.enum;
    const items = p.items;
    if (items && typeof items === 'object' && !Array.isArray(items) && Array.isArray((items as Record<string, unknown>).enum)
      && ((items as Record<string, unknown>).enum as unknown[]).length > max) {
      const { enum: _weg, ...rest } = items as Record<string, unknown>;
      p.items = rest;
    }
    aus[name] = p;
  }
  return aus;
}

export function katalogSucheDiagnose(): Record<string, unknown> {
  return { ...zaehler, collection: KATALOG_COLLECTION, nachzug_laufend: [...NACHZUG.keys()], letzter_nachzug_fehler: letzterNachzugFehler, modell: modellKennung || null };
}
