/**
 * MODUL: modell-endpunkte.ts (P33, User 14./15.12.2026)
 * ZWECK: Eigene Modell-Endpunkte, die der User SELBST eintraegt (LAN wie Qwen4 auf dem Mac oder externe OpenAI-kompatible Dienste),
 *   ZUSAETZLICH zu den festen API-Anbietern. Ein Endpunkt = Basis-URL (+ optional Schluessel) + Typ + Parameter. Die Parameter
 *   bestimmen, wie Synapse sich gegenueber dem Endpunkt verhaelt (Kontext, Hands-off-/Rotations-/Leerungs-Schwelle, Vergabe,
 *   Werkzeuge, Kosten ...). Neuer Endpunkt/Rechner/Modell = neuer Eintrag, kein Code.
 * DATEN: Tabelle modell_endpunkte (Schema 201). Importierte Modelle stehen in model_registry (provider 'endpunkt-api',
 *   alias 'ep-<endpunkt>-<modell>', endpunkt_id) und laufen damit ueber den bestehenden API-Lauf (rest-api api-agent-transport.ts
 *   rufeEndpunkt -> rufeOpenAiFormat). Schluessel nur verschluesselt (Token-Tresor), nie in einer Antwort.
 * SCHALTER: modell_endpunkte (Produkt-Schalter global, Standard AUS, nur ausdruecklich). AUS = Endpunkte werden weder gelesen
 *   noch angesprochen; Bestand unveraendert.
 * PARAMETER: gesetzt (parameter-Spalte) vor ausgelesen (letzter_test.ausgelesen) vor Standard; jeder wirksame Wert traegt seine Quelle.
 */
import { randomUUID } from 'node:crypto';
import { getPool } from '../db/client.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import { verschluesseleAgentToken, entschluesseleAgentToken, TokenTresorFehler } from './agent-token-tresor.js';

export const MODELL_ENDPUNKTE_FUNKTION = 'modell_endpunkte' as const;
export const TRAY_ENDPUNKT_FUNKTION = 'tray_endpunkt_auftrag' as const;
export const TRAY_ENDPUNKT_DATENHINWEIS = 'Modellanfragen und Eingabedaten werden auf dem Rechner des Anbieters verarbeitet.';
export const ENDPUNKT_ANBIETER = 'endpunkt-api' as const;
const ZEITLIMIT_MS = 10_000;

export class EndpunktFehler extends Error {
  constructor(readonly code: string, readonly details?: Record<string, unknown>) { super(code); }
}
const fehler = (code: string, details?: Record<string, unknown>): never => { throw new EndpunktFehler(code, details); };

export async function leseEndpunkteSchalter(): Promise<{ aktiv: boolean; quelle: string; letzter_fehler: string | null }> {
  const s = await leseProfilProduktSchalter(MODELL_ENDPUNKTE_FUNKTION, null);
  return { aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle, letzter_fehler: s.letzter_fehler };
}
async function schalterPflicht(): Promise<void> {
  const s = await leseEndpunkteSchalter();
  if (!s.aktiv) fehler('funktion_aus', { schalter: MODELL_ENDPUNKTE_FUNKTION, quelle: s.quelle });
}

// ---------------------------------------------------------------------------------------------
// Parameter (Katalog, erweiterbar: neuer Eintrag hier = neuer Parameter, kein Schema)
// ---------------------------------------------------------------------------------------------
type ParamArt = 'ganzzahl' | 'zahl' | 'prozent' | 'bool' | 'text' | 'liste' | 'objekt';
/** gruppe: nur fuer die Anzeige (Web-UI ordnet danach). anfrage: Feldname im OpenAI-Body, wenn der Parameter 1:1 mitgeschickt wird. */
interface ParamDef {
  art: ParamArt; standard: unknown; min?: number; max?: number; werte?: readonly string[]; beschreibung: string;
  gruppe: 'kontext' | 'verhalten' | 'sampling' | 'kosten' | 'frei'; anfrage?: string;
}
/** Body-Felder, die Synapse selbst setzt; freie Anfrage-Felder duerfen sie nicht ueberschreiben. */
export const ENDPUNKT_FELDER_GESPERRT: readonly string[] = ['model', 'messages', 'tools', 'tool_choice', 'max_tokens', 'max_completion_tokens', 'max_output_tokens', 'max_new_tokens', 'n', 'best_of', 'stream'];
/** Kopfzeilen, die Synapse selbst setzt (Schluessel, Format). */
export const ENDPUNKT_KOPF_GESPERRT: readonly string[] = ['authorization', 'content-type', 'content-length', 'host'];
export const ENDPUNKT_PARAMETER: Readonly<Record<string, ParamDef>> = {
  kontext_tokens: { gruppe: 'kontext', art: 'ganzzahl', standard: null, min: 512, max: 10_000_000, beschreibung: 'Kontextgroesse in Tokens (auslesbar)' },
  max_ausgabe: { gruppe: 'kontext', art: 'ganzzahl', standard: null, min: 16, max: 1_000_000, beschreibung: 'Maximale Ausgabe-Tokens je Antwort' },
  handoff_prozent: { gruppe: 'kontext', art: 'prozent', standard: 73, min: 10, max: 98, beschreibung: 'Ab diesem Kontextstand wird zum Hands-off gedraengt' },
  rotation_prozent: { gruppe: 'kontext', art: 'prozent', standard: 88, min: 10, max: 99, beschreibung: 'Ab diesem Kontextstand wird der Kontext gewechselt (Uebergabe + neuer Lauf)' },
  leeren_prozent: { gruppe: 'kontext', art: 'prozent', standard: 97, min: 10, max: 100, beschreibung: 'Ab diesem Kontextstand wird hart geleert' },
  wechsel_art: { gruppe: 'kontext', art: 'text', standard: 'uebergabe', werte: ['uebergabe', 'leeren'], beschreibung: 'Beim Kontextwechsel: mit Uebergabe oder nur leeren' },
  vergabe: { gruppe: 'verhalten', art: 'text', standard: 'parallel', werte: ['exklusiv', 'parallel'], beschreibung: 'exklusiv: ein Agent projektuebergreifend, vergeben bis Freigabe; parallel: bis max_parallel' },
  max_parallel: { gruppe: 'verhalten', art: 'ganzzahl', standard: 1, min: 1, max: 64, beschreibung: 'Gleichzeitige Agenten bei vergabe parallel' },
  werkzeuge: { gruppe: 'verhalten', art: 'bool', standard: true, beschreibung: 'Gegenseite kann Werkzeugaufrufe (Tool-Calling)' },
  streaming: { gruppe: 'verhalten', art: 'bool', standard: false, beschreibung: 'Gegenseite streamt Antworten' },
  vision: { gruppe: 'verhalten', art: 'bool', standard: false, beschreibung: 'Gegenseite versteht Bilder' },
  modell_regeln: { gruppe: 'verhalten', art: 'objekt', standard: null, max: 16384, beschreibung: 'Je Modell: wie oft gleichzeitig (max_parallel, 0 = nie) und welche Modelle gesperrt sind, solange es laeuft (sperrt). {"<modell>": {"max_parallel": 1, "sperrt": ["<anderes modell>"]}}' },
  zeitlimit_s: { gruppe: 'verhalten', art: 'ganzzahl', standard: 600, min: 5, max: 7200, beschreibung: 'Zeitlimit je Anfrage in Sekunden' },
  // Sampling: wird 1:1 im OpenAI-Body mitgeschickt (Feldname anfrage); leer = Standard der Gegenseite.
  temperatur: { gruppe: 'sampling', art: 'zahl', standard: null, min: 0, max: 2, anfrage: 'temperature', beschreibung: 'Sampling-Temperatur' },
  top_p: { gruppe: 'sampling', art: 'zahl', standard: null, min: 0, max: 1, anfrage: 'top_p', beschreibung: 'Nucleus-Sampling: nur die wahrscheinlichsten Tokens bis zu diesem Anteil' },
  top_k: { gruppe: 'sampling', art: 'ganzzahl', standard: null, min: 0, max: 100_000, anfrage: 'top_k', beschreibung: 'Nur die k wahrscheinlichsten Tokens (llama.cpp, vLLM, Ollama)' },
  min_p: { gruppe: 'sampling', art: 'zahl', standard: null, min: 0, max: 1, anfrage: 'min_p', beschreibung: 'Mindestwahrscheinlichkeit relativ zum besten Token (llama.cpp, vLLM)' },
  repeat_penalty: { gruppe: 'sampling', art: 'zahl', standard: null, min: 0, max: 5, anfrage: 'repeat_penalty', beschreibung: 'Strafe fuer Wiederholungen (llama.cpp, Ollama)' },
  presence_penalty: { gruppe: 'sampling', art: 'zahl', standard: null, min: -2, max: 2, anfrage: 'presence_penalty', beschreibung: 'Strafe fuer bereits vorgekommene Themen (OpenAI)' },
  frequency_penalty: { gruppe: 'sampling', art: 'zahl', standard: null, min: -2, max: 2, anfrage: 'frequency_penalty', beschreibung: 'Strafe fuer haeufige Tokens (OpenAI)' },
  seed: { gruppe: 'sampling', art: 'ganzzahl', standard: null, min: 0, max: 2_147_483_647, anfrage: 'seed', beschreibung: 'Fester Startwert fuer reproduzierbare Antworten' },
  aufwand: { gruppe: 'sampling', art: 'text', standard: null, werte: ['low', 'medium', 'high'], anfrage: 'reasoning_effort', beschreibung: 'Denkaufwand bei Modellen mit Reasoning (reasoning_effort)' },
  stop: { gruppe: 'sampling', art: 'liste', standard: null, max: 8, anfrage: 'stop', beschreibung: 'Stop-Folgen, eine je Zeile (hoechstens 8)' },
  preis_ein: { gruppe: 'kosten', art: 'zahl', standard: null, min: 0, max: 1000, beschreibung: 'USD je 1 Mio. Eingabe-Tokens (LAN: 0)' },
  preis_aus: { gruppe: 'kosten', art: 'zahl', standard: null, min: 0, max: 1000, beschreibung: 'USD je 1 Mio. Ausgabe-Tokens (LAN: 0)' },
  // Frei: fuer Gegenseiten mit eigenen Parametern (z. B. ein eigenes moo-Programm). Kein Schema noetig.
  anfrage_felder: { gruppe: 'frei', art: 'objekt', standard: null, max: 8192, beschreibung: 'Eigene Felder als JSON-Objekt, gehen unveraendert in jede Anfrage (model, messages, tools, max_tokens, stream sind gesperrt)' },
  kopfzeilen: { gruppe: 'frei', art: 'objekt', standard: null, max: 4096, beschreibung: 'Eigene HTTP-Kopfzeilen als JSON-Objekt {"Name":"Wert"} (Authorization ist gesperrt, dafuer das Schluesselfeld)' },
};
export const ENDPUNKT_TYPEN: readonly string[] = ['llm', 'ollama', 'embedding', '3d', 'bild', 'sprache', 'reranker', 'sonstig'];

/** Rein, testbar: prueft und normalisiert gesetzte Parameter; unbekannte Schluessel -> Fehler, null = Wert entfernen. */
export function normalisiereParameter(roh: unknown): Record<string, unknown> {
  if (roh === undefined || roh === null) return {};
  if (typeof roh !== 'object' || Array.isArray(roh)) fehler('parameter_ungueltig', { grund: 'kein Objekt' });
  const aus: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(roh as Record<string, unknown>)) {
    const d = ENDPUNKT_PARAMETER[k];
    if (!d) fehler('parameter_unbekannt', { parameter: k, erlaubt: Object.keys(ENDPUNKT_PARAMETER) });
    if (v === null || v === '') continue;
    if (d.art === 'bool') { if (typeof v !== 'boolean') fehler('parameter_ungueltig', { parameter: k, erwartet: 'true|false' }); aus[k] = v; continue; }
    if (d.art === 'text') { if (typeof v !== 'string' || !d.werte?.includes(v)) fehler('parameter_ungueltig', { parameter: k, erlaubt: d.werte }); aus[k] = v; continue; }
    if (d.art === 'liste') { aus[k] = normalisiereListe(k, v, d.max ?? 8); continue; }
    if (d.art === 'objekt') { aus[k] = k === 'kopfzeilen' ? normalisiereKopf(v, d.max ?? 4096) : k === 'modell_regeln' ? normalisiereModellRegeln(v, d.max ?? 16384) : normalisiereFelder(v, d.max ?? 8192); continue; }
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    if (!Number.isFinite(n) || (d.art !== 'zahl' && !Number.isInteger(n)) || (d.min !== undefined && n < d.min) || (d.max !== undefined && n > d.max)) {
      fehler('parameter_ungueltig', { parameter: k, min: d.min, max: d.max });
    }
    aus[k] = n;
  }
  const h = (aus.handoff_prozent ?? ENDPUNKT_PARAMETER.handoff_prozent.standard) as number;
  const r = (aus.rotation_prozent ?? ENDPUNKT_PARAMETER.rotation_prozent.standard) as number;
  const l = (aus.leeren_prozent ?? ENDPUNKT_PARAMETER.leeren_prozent.standard) as number;
  if (!(h < r && r <= l)) fehler('parameter_ungueltig', { grund: 'Schwellen muessen steigen: handoff < rotation <= leeren', handoff_prozent: h, rotation_prozent: r, leeren_prozent: l });
  return aus;
}

function normalisiereListe(k: string, v: unknown, max: number): string[] {
  const roh = Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : null;
  if (!roh || roh.some((x) => typeof x !== 'string')) return fehler('parameter_ungueltig', { parameter: k, erwartet: 'Liste von Texten' });
  const liste = (roh as string[]).map((x) => x.replace(/\r$/, '')).filter((x) => x !== '');
  if (liste.length > max || liste.some((x) => x.length > 200)) return fehler('parameter_ungueltig', { parameter: k, max_eintraege: max, max_laenge: 200 });
  return liste;
}
function alsObjekt(k: string, v: unknown, maxBytes: number): Record<string, unknown> {
  let o = v;
  if (typeof v === 'string') { try { o = JSON.parse(v); } catch { return fehler('parameter_ungueltig', { parameter: k, grund: 'kein gueltiges JSON' }); } }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return fehler('parameter_ungueltig', { parameter: k, grund: 'JSON-Objekt erwartet, z. B. {"feld": 1}' });
  if (Buffer.byteLength(JSON.stringify(o)) > maxBytes) return fehler('parameter_ungueltig', { parameter: k, max_bytes: maxBytes });
  return o as Record<string, unknown>;
}
function normalisiereFelder(v: unknown, maxBytes: number): Record<string, unknown> {
  const o = alsObjekt('anfrage_felder', v, maxBytes);
  const gesperrt = Object.keys(o).filter((x) => ENDPUNKT_FELDER_GESPERRT.includes(x));
  if (gesperrt.length) fehler('parameter_ungueltig', { parameter: 'anfrage_felder', gesperrt, grund: 'Diese Felder setzt Synapse selbst' });
  return o;
}
export interface ModellRegel { max_parallel?: number; sperrt?: string[] }
/** {"<modell>": {max_parallel 0..64, sperrt: [<modell>, ...]}}; leere Regeln fallen weg, ein Modell sperrt sich nicht selbst. */
function normalisiereModellRegeln(v: unknown, maxBytes: number): Record<string, ModellRegel> {
  const o = alsObjekt('modell_regeln', v, maxBytes);
  const aus: Record<string, ModellRegel> = {};
  for (const [modell, roh] of Object.entries(o)) {
    const r = roh as Record<string, unknown> | null;
    if (!modell || modell.length > 200 || !r || typeof r !== 'object' || Array.isArray(r)) fehler('parameter_ungueltig', { parameter: 'modell_regeln', modell, grund: 'je Modell ein Objekt {max_parallel, sperrt}' });
    const fremd = Object.keys(r!).filter((x) => x !== 'max_parallel' && x !== 'sperrt');
    if (fremd.length) fehler('parameter_ungueltig', { parameter: 'modell_regeln', modell, unbekannt: fremd });
    const regel: ModellRegel = {};
    if (r!.max_parallel !== undefined && r!.max_parallel !== null && r!.max_parallel !== '') {
      const n = Number(r!.max_parallel);
      if (!Number.isInteger(n) || n < 0 || n > 64) fehler('parameter_ungueltig', { parameter: 'modell_regeln', modell, max_parallel: 'ganze Zahl 0 bis 64' });
      regel.max_parallel = n;
    }
    if (r!.sperrt !== undefined && r!.sperrt !== null) {
      if (!Array.isArray(r!.sperrt) || r!.sperrt.length > 64 || r!.sperrt.some((x) => typeof x !== 'string' || !x || x.length > 200)) fehler('parameter_ungueltig', { parameter: 'modell_regeln', modell, sperrt: 'Liste von Modellnamen (hoechstens 64)' });
      const s = [...new Set((r!.sperrt as string[]).filter((x) => x !== modell))];
      if (s.length) regel.sperrt = s;
    }
    if (regel.max_parallel !== undefined || regel.sperrt) aus[modell] = regel;
  }
  return aus;
}

/**
 * Rein, testbar: darf `modell` starten, waehrend `laufend` (Modell-IDs der laufenden Agenten dieses Endpunkts, mit Wiederholung) laeuft?
 * Sperre gilt in beide Richtungen: A sperrt B heisst, B startet nicht neben A und A nicht neben B.
 */
export function modellStartErlaubt(regeln: Record<string, ModellRegel> | null | undefined, modell: string, laufend: readonly string[]):
  { erlaubt: true } | { erlaubt: false; grund: 'modell_nie' | 'modell_voll' | 'modell_gesperrt'; durch?: string; max?: number } {
  const r = regeln ?? {};
  const max = r[modell]?.max_parallel;
  if (max === 0) return { erlaubt: false, grund: 'modell_nie', max: 0 };
  if (max !== undefined && laufend.filter((m) => m === modell).length >= max) return { erlaubt: false, grund: 'modell_voll', max };
  for (const m of new Set(laufend)) {
    if (m === modell) continue;
    if (r[m]?.sperrt?.includes(modell) || r[modell]?.sperrt?.includes(m)) return { erlaubt: false, grund: 'modell_gesperrt', durch: m };
  }
  return { erlaubt: true };
}

function normalisiereKopf(v: unknown, maxBytes: number): Record<string, string> {
  const o = alsObjekt('kopfzeilen', v, maxBytes);
  for (const [name, wert] of Object.entries(o)) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/.test(name) || typeof wert !== 'string' || /[\r\n]/.test(wert)) fehler('parameter_ungueltig', { parameter: 'kopfzeilen', kopfzeile: name, grund: 'Name ohne Sonderzeichen, Wert als Text ohne Zeilenumbruch' });
    if (ENDPUNKT_KOPF_GESPERRT.includes(name.toLowerCase())) fehler('parameter_ungueltig', { parameter: 'kopfzeilen', gesperrt: name });
  }
  return o as Record<string, string>;
}

/**
 * Rein, testbar: was der Transport zusaetzlich schickt. body = Sampling-Parameter (Feldname anfrage) + freie Anfrage-Felder;
 * kopf = freie Kopfzeilen. Gesperrte Felder/Kopfzeilen werden hier noch einmal ausgefiltert (Altbestand, Handeintrag in der DB).
 */
export function anfrageZusatz(parameter: Record<string, { wert: unknown; quelle: ParamQuelle }>, unterstuetzt?: readonly string[] | null):
  { body: Record<string, unknown>; kopf: Record<string, string>; weggelassen: string[] } {
  const body: Record<string, unknown> = {};
  const weggelassen: string[] = [];
  for (const [k, d] of Object.entries(ENDPUNKT_PARAMETER)) {
    const w = parameter[k]?.wert;
    if (!d.anfrage || w === null || w === undefined || (Array.isArray(w) && w.length === 0)) continue;
    // Meldet der Dienst seine Parameter, gehen nur gemeldete raus (sonst lehnen strenge Server die Anfrage ab).
    if (unterstuetzt && !unterstuetzt.includes(d.anfrage)) { weggelassen.push(d.anfrage); continue; }
    body[d.anfrage] = w;
  }
  const frei = parameter.anfrage_felder?.wert;
  if (frei && typeof frei === 'object' && !Array.isArray(frei)) {
    for (const [k, w] of Object.entries(frei as Record<string, unknown>)) if (!ENDPUNKT_FELDER_GESPERRT.includes(k)) body[k] = w;
  }
  const kopf: Record<string, string> = {};
  const kz = parameter.kopfzeilen?.wert;
  if (kz && typeof kz === 'object' && !Array.isArray(kz)) {
    for (const [k, w] of Object.entries(kz as Record<string, unknown>)) if (typeof w === 'string' && !ENDPUNKT_KOPF_GESPERRT.includes(k.toLowerCase())) kopf[k] = w;
  }
  return { body, kopf, weggelassen };
}

export type ParamQuelle = 'gesetzt' | 'ausgelesen' | 'standard';
/** Rein: wirksame Parameter mit Quelle je Wert (gesetzt vor ausgelesen vor Standard). */
export function wirksameParameter(gesetzt: Record<string, unknown>, ausgelesen: Record<string, unknown> | null | undefined, art: 'lan' | 'extern'):
  Record<string, { wert: unknown; quelle: ParamQuelle }> {
  const aus: Record<string, { wert: unknown; quelle: ParamQuelle }> = {};
  for (const [k, d] of Object.entries(ENDPUNKT_PARAMETER)) {
    if (gesetzt[k] !== undefined) aus[k] = { wert: gesetzt[k], quelle: 'gesetzt' };
    else if (ausgelesen && ausgelesen[k] !== undefined && ausgelesen[k] !== null) aus[k] = { wert: ausgelesen[k], quelle: 'ausgelesen' };
    else aus[k] = { wert: (k === 'preis_ein' || k === 'preis_aus') && art === 'lan' ? 0 : d.standard, quelle: 'standard' };
  }
  return aus;
}

// ---------------------------------------------------------------------------------------------
// Lesen / Schreiben
// ---------------------------------------------------------------------------------------------
interface Zeile {
  id: string; name: string; anzeige_name: string | null; basis_url: string; art: 'lan' | 'extern'; typ: string; herkunft: string; rechner: string | null;
  chiffre: string | null; schluessel_id: string | null; parameter: Record<string, unknown>; aktiv: boolean; letzter_test: Record<string, unknown> | null;
  erstellt_am: Date; geaendert_am: Date; account_id?: string | null;
  tray_node_id?: string | null; tray_basis_url?: string | null;
}
const tresorId = (id: string) => 'modell-endpunkt:' + id;
const basisNorm = (u: string) => u.trim().replace(/\/+$/, '');

export interface EndpunktSicht {
  id: string; name: string; anzeige_name: string | null; basis_url: string; art: 'lan' | 'extern'; typ: string; herkunft: string; rechner: string | null;
  tray_node_id?: string | null; datenhinweis?: string;
  hat_schluessel: boolean; aktiv: boolean; parameter: Record<string, { wert: unknown; quelle: ParamQuelle }>; letzter_test: Record<string, unknown> | null;
  modelle: Array<{ alias: string; modell: string; kontext: number | null; aktiv: boolean }>; erstellt_am: string; geaendert_am: string;
}

function sicht(z: Zeile, modelle: EndpunktSicht['modelle'], konto?: string | null): EndpunktSicht {
  const ausgelesen = (z.letzter_test?.ausgelesen ?? null) as Record<string, unknown> | null;
  return { id: z.id, name: z.name, anzeige_name: z.anzeige_name, basis_url: z.herkunft === 'tray' ? (z.account_id === konto ? z.tray_basis_url ?? '' : '') : z.basis_url,
    art: z.art, typ: z.typ, herkunft: z.herkunft, rechner: z.herkunft === 'tray' && z.account_id !== konto ? null : z.rechner,
    ...(z.herkunft === 'tray' ? { datenhinweis: TRAY_ENDPUNKT_DATENHINWEIS,
      ...(z.account_id === konto ? { tray_node_id: z.tray_node_id ?? null } : {}) } : {}),
    hat_schluessel: !!z.chiffre, aktiv: z.aktiv, parameter: wirksameParameter(z.parameter ?? {}, ausgelesen, z.art), letzter_test: z.letzter_test,
    modelle, erstellt_am: z.erstellt_am.toISOString(), geaendert_am: z.geaendert_am.toISOString() };
}

/** konto: nur eigene + diesem Konto freigegebene Endpunkte (Schema 202). Ohne Angabe (intern): alle. */
export async function listeEndpunkte(konto?: string | null): Promise<EndpunktSicht[]> {
  await schalterPflicht();
  const r = konto
    ? await getPool().query<Zeile>(
      `SELECT * FROM modell_endpunkte e WHERE e.account_id = $1 OR EXISTS (SELECT 1 FROM modell_endpunkt_freigaben f
         WHERE f.endpunkt_id = e.id AND f.art = 'konto' AND f.account_id = $1 AND f.entzogen_am IS NULL) ORDER BY name`, [konto])
    : await getPool().query<Zeile>('SELECT * FROM modell_endpunkte ORDER BY name');
  const m = await getPool().query<{ endpunkt_id: string; alias: string; full_id: string; context_window: number | null; enabled: boolean }>(
    `SELECT endpunkt_id::text, alias, full_id, context_window, enabled FROM model_registry WHERE endpunkt_id IS NOT NULL ORDER BY alias`);
  return r.rows.map((z) => sicht(z, m.rows.filter((x) => x.endpunkt_id === z.id).map((x) => ({ alias: x.alias, modell: x.full_id, kontext: x.context_window, aktiv: x.enabled })), konto));
}

async function zeile(id: string): Promise<Zeile> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) fehler('endpunkt_unbekannt', { id });
  const r = await getPool().query<Zeile>('SELECT * FROM modell_endpunkte WHERE id = $1', [id]);
  return r.rows[0] ?? fehler('endpunkt_unbekannt', { id });
}

export interface EndpunktEingabe {
  id?: string; name?: unknown; anzeige_name?: unknown; basis_url?: unknown; art?: unknown; typ?: unknown; rechner?: unknown;
  herkunft?: unknown; tray_node_id?: unknown;
  /** string = setzen/ersetzen, null = entfernen, undefined = unveraendert */
  schluessel?: unknown; parameter?: unknown; aktiv?: unknown;
}

/** Anlegen (ohne id) oder aendern (mit id). Nur der User (Route prueft die interaktive Sitzung). */
/** konto: Besitzer beim Anlegen (Konto des Users; Hauptagent handelt fuer das Konto seines Users). Ohne Angabe: Bestand-Konto. */
export async function speichereEndpunkt(e: EndpunktEingabe, von = 'user', konto?: string | null): Promise<EndpunktSicht> {
  await schalterPflicht();
  const alt = e.id ? await zeile(e.id) : null;
  const name = e.name === undefined && alt ? alt.name : typeof e.name === 'string' ? e.name.trim().toLowerCase() : '';
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) fehler('name_ungueltig', { erlaubt: 'a-z, 0-9, Bindestrich, bis 40 Zeichen' });
  const herkunft = e.herkunft ?? alt?.herkunft ?? 'manuell';
  if (herkunft !== 'manuell' && herkunft !== 'tray') fehler('herkunft_ungueltig');
  if (alt && herkunft !== alt.herkunft) fehler('endpunkt_transport_fest');
  const tray = herkunft === 'tray';
  let basis = e.basis_url === undefined && alt ? (tray ? alt.tray_basis_url ?? '' : alt.basis_url)
    : typeof e.basis_url === 'string' ? basisNorm(e.basis_url) : '';
  let url: URL | null = null;
  try { url = new URL(basis); } catch { /* unten */ }
  if (!url || !/^https?:$/.test(url.protocol)) fehler('url_ungueltig', { beispiel: 'http://192.168.50.20:8094/v1' });
  const art = (e.art === undefined && alt ? alt.art : e.art ?? 'lan') as string;
  if (art !== 'lan' && art !== 'extern') fehler('art_ungueltig', { erlaubt: ['lan', 'extern'] });
  const typ = (e.typ === undefined && alt ? alt.typ : typeof e.typ === 'string' ? e.typ.trim().toLowerCase() : 'llm') as string;
  if (!/^[a-z0-9_-]{1,32}$/.test(typ)) fehler('typ_ungueltig', { beispiele: ENDPUNKT_TYPEN });
  const parameter = e.parameter === undefined && alt ? alt.parameter : normalisiereParameter(e.parameter);
  if (alt && typ !== alt.typ && (typ === 'ollama' || alt.typ === 'ollama')) {
    fehler('endpunkt_transport_fest', { hinweis: 'Für Ollama einen eigenen Modell-Endpunkt je Rechner anlegen.' });
  }
  if (typ === 'ollama') {
    if (art !== 'lan' || tray || !url || url.username || url.password || url.search || url.hash
        || !['', '/v1'].includes(basisNorm(url.pathname))) {
      fehler('ollama_url_ungueltig', { hinweis: 'Die direkte Ollama-Adresse auf dem Rechner eintragen, z. B. http://localhost:11434 oder http://192.168.1.40:11434.' });
    }
    basis = url!.origin + '/v1';
    if ((parameter.preis_ein ?? 0) !== 0 || (parameter.preis_aus ?? 0) !== 0)
      fehler('ollama_preis_ungueltig', { hinweis: 'Lokale Ollama-Modelle werden mit 0 USD und tatsächlichen Tokens erfasst.' });
  }
  const aktiv = e.aktiv === undefined ? (alt?.aktiv ?? true) : e.aktiv === true;
  const anzeige = e.anzeige_name === undefined ? (alt?.anzeige_name ?? null) : typeof e.anzeige_name === 'string' && e.anzeige_name.trim() ? e.anzeige_name.trim().slice(0, 80) : null;
  const rechner = e.rechner === undefined ? (alt?.rechner ?? null) : typeof e.rechner === 'string' && e.rechner.trim() ? e.rechner.trim().slice(0, 80) : null;
  const pool = getPool();
  // Für Tray-Ziele bindet die Web-Sitzung den Rechner über sein aktuelles,
  // accountgebundenes Node-Token. Eine Node-ID allein ist kein Besitznachweis.
  const besitzer = alt?.account_id ?? konto ?? null;
  let nodeId: string | null = null;
  if (tray) {
    if (von !== 'user' || !besitzer || art !== 'lan' || typ !== 'embedding' ||
        !url || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/v1')) {
      fehler('tray_endpunkt_ungueltig');
    }
    nodeId = typeof e.tray_node_id === 'string' ? e.tray_node_id.trim() : alt?.tray_node_id ?? null;
    if (!nodeId || !/^[a-zA-Z0-9._:-]{1,128}$/.test(nodeId)) fehler('tray_knoten_ungueltig');
  }
  const trayId = tray ? alt?.id ?? randomUUID() : null;
  try {
    let traySchluessel: ReturnType<typeof verschluesseleAgentToken> | null = null;
    if (trayId && e.schluessel != null && e.schluessel !== '') {
      if (typeof e.schluessel !== 'string' || e.schluessel.length > 4096) fehler('schluessel_ungueltig');
      traySchluessel = verschluesseleAgentToken((e.schluessel as string).trim(), tresorId(trayId));
    }
    const trayBindung = `WITH tray_besitz AS (
          INSERT INTO modell_endpunkt_tray_knoten(node_id,account_id)
          SELECT n.node_id,t.account_id FROM embedding_knoten n JOIN auth_tokens t ON t.token_hash=n.service_token_hash
          JOIN auth_accounts a ON a.id=t.account_id AND NOT a.gesperrt
          WHERE n.node_id=$8 AND t.account_id=$9 AND t.kind='service' AND t.scope='compute-node:' || n.node_id
            AND (t.expires_at IS NULL OR t.expires_at > NOW())
          ON CONFLICT (node_id) DO UPDATE SET account_id=EXCLUDED.account_id
            WHERE modell_endpunkt_tray_knoten.account_id=EXCLUDED.account_id
          RETURNING node_id
        )`;
    const r = tray
      ? await pool.query<Zeile>(alt
        ? `${trayBindung} UPDATE modell_endpunkte e SET name=$2, anzeige_name=$3, tray_basis_url=$4,
             rechner=$5, parameter=$6::jsonb, aktiv=$7, tray_node_id=$8, geaendert_am=NOW(),
             chiffre=CASE WHEN $12 THEN $10::text ELSE e.chiffre END,
             schluessel_id=CASE WHEN $12 THEN $11::text ELSE e.schluessel_id END
           WHERE id=$1 AND account_id=$9 AND EXISTS (SELECT 1 FROM tray_besitz)
           RETURNING e.*`
        : `${trayBindung} INSERT INTO modell_endpunkte
             (id,name,anzeige_name,basis_url,art,typ,herkunft,tray_basis_url,rechner,parameter,aktiv,tray_node_id,account_id,chiffre,schluessel_id)
           SELECT $1::uuid,$2,$3,'https://tray.invalid/' || ($1::uuid)::text,'lan','embedding','tray',$4,$5,$6::jsonb,$7,$8,$9,
            CASE WHEN $12 THEN $10::text END, CASE WHEN $12 THEN $11::text END
           WHERE EXISTS (SELECT 1 FROM tray_besitz)
           RETURNING *`,
        [trayId, name, anzeige, basis, rechner, JSON.stringify(parameter), aktiv, nodeId, besitzer,
          traySchluessel?.chiffre ?? null, traySchluessel?.schluessel_id ?? null, e.schluessel !== undefined])
      : alt
      ? await pool.query<Zeile>(`UPDATE modell_endpunkte SET name=$2, anzeige_name=$3, basis_url=$4, art=$5, typ=$6, rechner=$7, parameter=$8::jsonb, aktiv=$9,
          letzter_test=CASE WHEN typ='ollama' AND basis_url<>$4 THEN NULL ELSE letzter_test END,
          geaendert_am=NOW() WHERE id=$1 RETURNING *`, [alt.id, name, anzeige, basis, art, typ, rechner, JSON.stringify(parameter), aktiv])
      : await pool.query<Zeile>(`INSERT INTO modell_endpunkte (name, anzeige_name, basis_url, art, typ, rechner, parameter, aktiv, erstellt_von, account_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10) RETURNING *`, [name, anzeige, basis, art, typ, rechner, JSON.stringify(parameter), aktiv, von, konto ?? '00000000-0000-4000-8000-000000000001']);
    let z = r.rows[0] ?? fehler('tray_knoten_nicht_im_konto');
    if (!tray && e.schluessel !== undefined) {
      if (e.schluessel === null || e.schluessel === '') {
        z = (await pool.query<Zeile>('UPDATE modell_endpunkte SET chiffre=NULL, schluessel_id=NULL, geaendert_am=NOW() WHERE id=$1 RETURNING *', [z.id])).rows[0];
      } else {
        if (typeof e.schluessel !== 'string' || e.schluessel.length > 4096) fehler('schluessel_ungueltig');
        const v = verschluesseleAgentToken((e.schluessel as string).trim(), tresorId(z.id));
        z = (await pool.query<Zeile>('UPDATE modell_endpunkte SET chiffre=$2, schluessel_id=$3, geaendert_am=NOW() WHERE id=$1 RETURNING *', [z.id, v.chiffre, v.schluessel_id])).rows[0];
      }
    }
    // Registry der importierten Modelle mitziehen (Kontext/Korridor/Preise/aktiv aus den wirksamen Parametern).
    await zieheRegistryNach(z);
    return (await listeEndpunkte(tray ? besitzer : undefined)).find((x) => x.id === z.id)!;
  } catch (err) {
    if (err instanceof EndpunktFehler || err instanceof TokenTresorFehler) throw err;
    const code = (err as { code?: string }).code;
    if (code === '23505') fehler('endpunkt_doppelt', { grund: 'Name oder Adresse schon eingetragen' });
    throw err;
  }
}

export async function loescheEndpunkt(id: string): Promise<{ geloescht: boolean; modelle_entfernt: number }> {
  await schalterPflicht();
  await zeile(id);
  const m = await getPool().query('DELETE FROM model_registry WHERE endpunkt_id = $1', [id]);
  const r = await getPool().query('DELETE FROM modell_endpunkte WHERE id = $1', [id]);
  return { geloescht: (r.rowCount ?? 0) > 0, modelle_entfernt: m.rowCount ?? 0 };
}

/** Fuer den Transport: Basis-URL und Schluessel eines importierten Modells (alias). Wirft EndpunktFehler mit klarem Code. */
export async function endpunktZugang(alias: string): Promise<{
  endpunkt_id: string; name: string; basis: string; key: string | null; parameter: Record<string, { wert: unknown; quelle: ParamQuelle }>;
  modell: string; unterstuetzt: string[] | null; regeln: Record<string, ModellRegel>;
}> {
  await schalterPflicht();
  const r = await getPool().query<Zeile & { modell_full_id: string }>(
    'SELECT e.*, m.full_id AS modell_full_id FROM model_registry m JOIN modell_endpunkte e ON e.id = m.endpunkt_id WHERE m.alias = $1', [alias]);
  const z = r.rows[0] ?? fehler('endpunkt_unbekannt', { alias });
  if (!z.aktiv) fehler('endpunkt_aus', { name: z.name });
  if (z.herkunft === 'tray') fehler('endpunkt_tray_api_lauf_nicht_unterstuetzt');
  let key: string | null = null;
  if (z.chiffre) {
    try { key = entschluesseleAgentToken(z.chiffre, tresorId(z.id), z.schluessel_id); } catch (err) { fehler('schluessel_nicht_lesbar', { code: (err as { code?: string }).code ?? 'tresor' }); }
  }
  const parameter = wirksameParameter(z.parameter ?? {}, (z.letzter_test?.ausgelesen ?? null) as Record<string, unknown> | null, z.art);
  const testModell = ((z.letzter_test?.modelle ?? []) as Array<{ id: string; parameter?: string[] | null }>).find((m) => m.id === z.modell_full_id);
  if (z.typ === 'ollama' && (!z.letzter_test?.ok || !testModell)) fehler('ollama_modell_nicht_bestaetigt', { hinweis: 'Ollama-Endpunkt unter Anbindungen erneut testen und das Modell übernehmen.' });
  return { endpunkt_id: z.id, name: z.name, basis: basisNorm(z.basis_url), key, parameter, modell: z.modell_full_id,
    unterstuetzt: testModell?.parameter ?? null, regeln: (parameter.modell_regeln?.wert ?? {}) as Record<string, ModellRegel> };
}

// ---------------------------------------------------------------------------------------------
// Test (auslesen) und Import
// ---------------------------------------------------------------------------------------------
/** Rein, testbar: Modelle und Kontext aus einer /v1/models-Antwort (OpenAI, llama.cpp, vLLM, Ollama-kompatibel). */
/**
 * Rein, testbar: Modelle, Kontext und gemeldete Parameter aus einer /v1/models-Antwort (OpenAI, llama.cpp, vLLM, Ollama-kompatibel).
 * parameter: Konvention supported_parameters (wie OpenRouter), Liste der Body-Feldnamen, die das Modell versteht
 * (z. B. temperature, top_p, stop, reasoning_effort). null = Dienst meldet nichts, dann sind alle Regler frei.
 */
export function modelleAusAntwort(d: unknown): Array<{ id: string; kontext: number | null; parameter: string[] | null }> {
  const liste = Array.isArray((d as { data?: unknown })?.data) ? (d as { data: unknown[] }).data : Array.isArray((d as { models?: unknown })?.models) ? (d as { models: unknown[] }).models : [];
  const zahl = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
  return liste.map((m) => m as Record<string, unknown>).map((m) => {
    const id = typeof m.id === 'string' ? m.id : typeof m.name === 'string' ? m.name : typeof m.model === 'string' ? m.model : '';
    const meta = (m.meta ?? {}) as Record<string, unknown>;
    const kontext = zahl(m.context_length) ?? zahl(m.max_model_len) ?? zahl(m.context_window) ?? zahl(meta.n_ctx) ?? zahl(meta.n_ctx_train);
    const sp = m.supported_parameters;
    const parameter = Array.isArray(sp) ? [...new Set(sp.filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(x)))].slice(0, 100) : null;
    return { id, kontext, parameter };
  }).filter((m) => m.id && m.id.length <= 200);
}

/** GET /api/tags kennzeichnet hochgestufte Cloud-Modelle; der lokale Adapter führt sie nicht zum Nulltarif. */
export function lokaleOllamaModelle(d: unknown): ReturnType<typeof modelleAusAntwort> {
  const modelle = (d as { models?: unknown } | null)?.models;
  if (!Array.isArray(modelle)) throw new Error('ollama_katalog_format');
  return modelleAusAntwort({ models: modelle.filter(m => {
    const id = m?.model ?? m?.name;
    return typeof id === 'string' && !m.remote_model && !m.remote_host && !/[:.-]cloud(?:[:.-]|$)/i.test(id);
  }) });
}

export async function leseEndpunktTransport(id: string): Promise<'tray' | 'direkt'> {
  const z = await zeile(id);
  return z.herkunft === 'tray' ? 'tray' : 'direkt';
}

export async function testeEndpunkt(
  id: string, holen: typeof fetch = fetch, trayModelle?: () => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>,
): Promise<Record<string, unknown>> {
  await schalterPflicht();
  const z = await zeile(id);
  const basis = basisNorm(z.basis_url);
  const ollama = z.typ === 'ollama';
  let key: string | null = null;
  const tray = z.herkunft === 'tray';
  if (tray && !trayModelle) fehler('endpunkt_tray_test_weg_fehlt');
  if (!tray && z.chiffre) { try { key = entschluesseleAgentToken(z.chiffre, tresorId(z.id), z.schluessel_id); } catch { /* unten im Ergebnis */ } }
  const kopf: Record<string, string> = { Accept: 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) };
  const ergebnis: Record<string, unknown> = { am: new Date().toISOString(), ...(tray ? { transport: 'tray' } : { basis }) };
  const start = Date.now();
  try {
    const r = tray
      ? await trayModelle!()
      : await holen(ollama ? basis.slice(0, -3) + '/api/tags' : basis + '/models', { headers: kopf, signal: AbortSignal.timeout(ZEITLIMIT_MS), ...(ollama ? { redirect: 'error' } : {}) });
    ergebnis.models_http = r.status;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const daten = await r.json();
    const modelle = ollama ? lokaleOllamaModelle(daten) : modelleAusAntwort(daten);
    ergebnis.modelle = modelle;
    ergebnis.models_ms = Date.now() - start;
    const kontext = modelle.find((m) => m.kontext)?.kontext ?? null;
    ergebnis.ausgelesen = { ...(kontext ? { kontext_tokens: kontext } : {}) };
    if (ollama && !modelle.length) throw new Error('ollama_keine_lokalen_modelle: Installiere ein lokales Modell und teste die Verbindung erneut.');
    if (modelle[0] && (z.typ === 'llm' || ollama)) {
      const t = Date.now();
      const c = await holen(basis + '/chat/completions', { method: 'POST', headers: { ...kopf, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(Math.max(ZEITLIMIT_MS, 60_000)), ...(ollama ? { redirect: 'error' } : {}),
        body: JSON.stringify({ model: modelle[0].id, messages: [{ role: 'user', content: 'Antworte nur mit: OK' }], max_tokens: 16, stream: false }) });
      ergebnis.chat_http = c.status;
      ergebnis.chat_ms = Date.now() - t;
      const j = c.ok ? await c.json().catch(() => null) as { choices?: Array<{ message?: { content?: unknown } }> } | null : null;
      const text = j?.choices?.[0]?.message?.content;
      ergebnis.chat_antwort = typeof text === 'string' ? text.slice(0, 200) : null;
    }
    ergebnis.ok = (ergebnis.models_http === 200) && ((z.typ !== 'llm' && !ollama) || ergebnis.chat_http === 200);
  } catch (err) {
    ergebnis.ok = false;
    const t = err instanceof Error ? err.message : String(err);
    ergebnis.fehler = (key ? t.split(key).join('***') : t).slice(0, 300);
  }
  const gespeichert = await getPool().query<Zeile>(
    'UPDATE modell_endpunkte SET letzter_test=$2::jsonb, geaendert_am=NOW() WHERE id=$1 AND basis_url=$3 RETURNING *',
    [z.id, JSON.stringify(ergebnis), z.basis_url]);
  if (ollama && gespeichert.rows[0]) await zieheRegistryNach(gespeichert.rows[0]);
  if (ollama && !gespeichert.rows[0]) fehler('ollama_url_geaendert', { hinweis: 'Die aktuelle Ollama-Adresse erneut testen.' });
  return ergebnis;
}

/** Rein: Registry-Alias eines Endpunkt-Modells. */
export function endpunktAlias(endpunkt: string, modell: string): string {
  const s = (modell.split('/').pop() ?? modell).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'modell';
  return ('ep-' + endpunkt + '-' + s).slice(0, 160);
}

/** Uebernimmt Modelle (Standard: alle aus dem letzten Test) in model_registry; vorhandene werden aktualisiert. */
export async function importiereModelle(id: string, nur?: string[]): Promise<{ importiert: string[]; aktualisiert: string[] }> {
  await schalterPflicht();
  const z = await zeile(id);
  if (z.typ === 'ollama' && !z.letzter_test?.ok) fehler('ollama_test_fehlt', { hinweis: 'Den Ollama-Endpunkt unter Anbindungen erfolgreich testen und die Modelle danach übernehmen.' });
  const modelle = ((z.letzter_test?.modelle ?? []) as Array<{ id: string; kontext: number | null }>).filter((m) => !nur?.length || nur.includes(m.id));
  if (!modelle.length) fehler('keine_modelle', { hinweis: 'Erst testen: POST /api/anbindungen/endpunkte/<id>/test' });
  const importiert: string[] = [], aktualisiert: string[] = [];
  const provider = z.typ === 'ollama' ? 'ollama-api' : ENDPUNKT_ANBIETER;
  for (const m of modelle) {
    const alias = endpunktAlias(z.name, m.id);
    const r = await getPool().query<{ neu: boolean }>(
      `WITH importiert AS (
         INSERT INTO model_registry (alias, full_id, provider, runtime_binary, runtime_path, corridor_min, corridor_max, endpunkt_id, enabled)
         VALUES ($1,$2,$3,'node','@synapse/agents/api-worker',73,88,$4,true)
         ON CONFLICT (alias) DO UPDATE SET full_id=EXCLUDED.full_id, endpunkt_id=EXCLUDED.endpunkt_id, updated_at=NOW()
         WHERE model_registry.provider = $3 AND model_registry.endpunkt_id = $4 RETURNING (xmax = 0) AS neu
       ), sperre AS (
         INSERT INTO anbindung_freigaben (anbieter,modell,frei,grund,gesetzt_von)
         SELECT $3,$1,false,'Neu im Ollama-Katalog','endpunkt-import' FROM importiert WHERE neu AND $3='ollama-api'
         ON CONFLICT DO NOTHING
       ) SELECT neu FROM importiert`, [alias, m.id, provider, z.id]);
    if (!r.rows[0]) fehler('alias_belegt', { alias, hinweis: 'Alias gehoert einem anderen Anbieter' });
    (r.rows[0].neu ? importiert : aktualisiert).push(alias);
  }
  await zieheRegistryNach(z);
  return { importiert, aktualisiert };
}

/** Kontext, Korridor (Hands-off/Rotation), Ausgabelimit, Preise und aktiv der importierten Modelle aus den wirksamen Parametern. */
async function zieheRegistryNach(z: Zeile): Promise<void> {
  const p = wirksameParameter(z.parameter ?? {}, (z.letzter_test?.ausgelesen ?? null) as Record<string, unknown> | null, z.art);
  const zahl = (k: string): number | null => (typeof p[k]?.wert === 'number' ? p[k].wert as number : null);
  const testModelle = ((z.letzter_test?.modelle ?? []) as Array<{ id: string; kontext: number | null }>);
  const modelle = await getPool().query<{ alias: string; full_id: string }>('SELECT alias, full_id FROM model_registry WHERE endpunkt_id = $1', [z.id]);
  for (const m of modelle.rows) {
    const kontext = p.kontext_tokens?.quelle === 'gesetzt' ? zahl('kontext_tokens') : (testModelle.find((t) => t.id === m.full_id)?.kontext ?? zahl('kontext_tokens'));
    await getPool().query(
      `UPDATE model_registry SET context_window=$2, output_limit=$3, corridor_min=$4, corridor_max=$5, pricing_input_usd_per_mtok=$6,
         pricing_output_usd_per_mtok=$7, enabled=$8, updated_at=NOW() WHERE alias=$1 AND provider=$9`,
      [m.alias, kontext, zahl('max_ausgabe'), zahl('handoff_prozent') ?? 73, zahl('rotation_prozent') ?? 88, zahl('preis_ein'), zahl('preis_aus'), z.aktiv && (z.typ !== 'ollama' || (z.letzter_test?.ok === true && testModelle.some(t => t.id === m.full_id))), z.typ === 'ollama' ? 'ollama-api' : ENDPUNKT_ANBIETER]);
  }
}
