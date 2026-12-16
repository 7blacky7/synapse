/**
 * P33-T2: reine Logik des Abschnitts „Eigene Endpunkte“ der Seite Anbindungen (ohne React und DOM).
 * Vertraege aus rest-api routes/anbindungen.ts (GET/POST /api/anbindungen/endpunkte, PUT/DELETE …/:id, POST …/:id/test, POST …/:id/importieren)
 * und core services/modell-endpunkte.ts (Parameter-Katalog, Quellen gesetzt|ausgelesen|standard).
 */
export type ParamQuelle = 'gesetzt' | 'ausgelesen' | 'standard';
export type ParamGruppe = 'kontext' | 'verhalten' | 'sampling' | 'kosten' | 'frei';
export interface ParamDef {
  art: 'ganzzahl' | 'zahl' | 'prozent' | 'bool' | 'text' | 'liste' | 'objekt'; standard: unknown; min?: number; max?: number; werte?: readonly string[]; beschreibung: string;
  gruppe?: ParamGruppe; anfrage?: string;
}
export interface ModellRegel { max_parallel?: number; sperrt?: string[] }
export const GRUPPEN: Array<{ id: ParamGruppe; titel: string }> = [
  { id: 'sampling', titel: 'Sampling' }, { id: 'kontext', titel: 'Kontext' }, { id: 'verhalten', titel: 'Verhalten' }, { id: 'kosten', titel: 'Kosten' }, { id: 'frei', titel: 'Frei (eigene Felder)' },
];
/** Werden nicht im allgemeinen Raster gezeigt, sondern eigens (Regeln je Modell bei den Modellen). */
export const EIGENE_ANZEIGE: readonly string[] = ['modell_regeln'];
export interface EndpunktTest {
  am?: string; ok?: boolean; fehler?: string; models_http?: number; chat_http?: number; models_ms?: number; chat_ms?: number;
  chat_antwort?: string | null; modelle?: Array<{ id: string; kontext: number | null; parameter?: string[] | null }>;
}
export interface EndpunktSicht {
  id: string; name: string; anzeige_name: string | null; basis_url: string; art: 'lan' | 'extern'; typ: string; herkunft: string; rechner: string | null;
  hat_schluessel: boolean; aktiv: boolean; parameter: Record<string, { wert: unknown; quelle: ParamQuelle }>; letzter_test: EndpunktTest | null;
  modelle: Array<{ alias: string; modell: string; kontext: number | null; aktiv: boolean }>;
}
export interface EndpunkteAntwort {
  schalter: { aktiv: boolean; quelle: string }; endpunkte: EndpunktSicht[]; parameter_katalog: Record<string, ParamDef>; typen: string[]; hinweis?: string;
}

/** Formularstand: alles als Text, damit leere Felder „nicht gesetzt“ bedeuten. */
export interface EndpunktFormular {
  name: string; anzeige_name: string; basis_url: string; art: 'lan' | 'extern'; typ: string; rechner: string; aktiv: boolean;
  schluessel: string; schluessel_entfernen: boolean; parameter: Record<string, string>;
}

export const NAME_MUSTER = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const PARAM_NAMEN: Record<string, string> = {
  kontext_tokens: 'Kontext (Tokens)', max_ausgabe: 'Max. Ausgabe (Tokens)', handoff_prozent: 'Übergabe ab %', rotation_prozent: 'Kontextwechsel ab %',
  leeren_prozent: 'Hart leeren ab %', wechsel_art: 'Beim Kontextwechsel', vergabe: 'Vergabe', max_parallel: 'Gleichzeitige Agenten', werkzeuge: 'Werkzeugaufrufe',
  streaming: 'Streaming', vision: 'Bilder', temperatur: 'Temperatur', zeitlimit_s: 'Zeitlimit je Anfrage (s)', preis_ein: 'Preis Eingabe ($/1 Mio.)', preis_aus: 'Preis Ausgabe ($/1 Mio.)',
  top_p: 'Top-p', top_k: 'Top-k', min_p: 'Min-p', repeat_penalty: 'Wiederholungsstrafe', presence_penalty: 'Themen-Strafe', frequency_penalty: 'Häufigkeits-Strafe',
  seed: 'Seed', stop: 'Stop-Folgen (eine je Zeile)', aufwand: 'Aufwand (reasoning_effort)', anfrage_felder: 'Eigene Anfrage-Felder (JSON)', kopfzeilen: 'Eigene Kopfzeilen (JSON)',
  modell_regeln: 'Regeln je Modell',
};
export const WERT_NAMEN: Record<string, string> = { uebergabe: 'mit Übergabe', leeren: 'nur leeren', exklusiv: 'exklusiv (ein Agent)', parallel: 'parallel', true: 'ja', false: 'nein', low: 'niedrig', medium: 'mittel', high: 'hoch' };

/** Text im Feld fuer Listen (Zeilen) und Objekte (JSON, eingerueckt). */
function feldText(d: ParamDef | undefined, w: unknown): string {
  if (Array.isArray(w)) return w.join('\n');
  if (w && typeof w === 'object') return JSON.stringify(w, null, d?.art === 'objekt' ? 2 : 0);
  return String(w);
}

export function leeresFormular(): EndpunktFormular {
  return { name: '', anzeige_name: '', basis_url: '', art: 'lan', typ: 'llm', rechner: '', aktiv: true, schluessel: '', schluessel_entfernen: false, parameter: {} };
}

/** Formular aus einem gespeicherten Endpunkt: nur selbst gesetzte Parameter stehen im Feld, der Rest erscheint als Platzhalter. */
export function formularAus(e: EndpunktSicht, katalog: Record<string, ParamDef> = {}): EndpunktFormular {
  const parameter: Record<string, string> = {};
  for (const [k, p] of Object.entries(e.parameter)) if (p.quelle === 'gesetzt' && p.wert !== null && p.wert !== undefined) parameter[k] = feldText(katalog[k], p.wert);
  return { name: e.name, anzeige_name: e.anzeige_name ?? '', basis_url: e.basis_url, art: e.art, typ: e.typ, rechner: e.rechner ?? '', aktiv: e.aktiv,
    schluessel: '', schluessel_entfernen: false, parameter };
}

/** Prueft das Formular vor dem Senden; null = ok, sonst Text fuer den User. Der Server prueft dasselbe noch einmal. */
export function formularFehler(f: EndpunktFormular, katalog: Record<string, ParamDef>): string | null {
  if (!NAME_MUSTER.test(f.name.trim().toLowerCase())) return 'Kurzname: nur a–z, 0–9 und Bindestrich, höchstens 40 Zeichen.';
  if (!/^https?:\/\/\S+$/i.test(f.basis_url.trim())) return 'Adresse muss mit http:// oder https:// beginnen, z. B. http://192.168.50.20:8094/v1';
  for (const [k, roh] of Object.entries(f.parameter)) {
    const d = katalog[k]; const v = roh.trim();
    if (!d || v === '' || d.art === 'bool' || d.art === 'text') continue;
    if (d.art === 'liste') {
      const z = v.split('\n').filter((x) => x !== '');
      if (z.length > (d.max ?? 8)) return (PARAM_NAMEN[k] ?? k) + ': höchstens ' + (d.max ?? 8) + ' Einträge.';
      continue;
    }
    if (d.art === 'objekt') {
      let o: unknown;
      try { o = JSON.parse(v); } catch { return (PARAM_NAMEN[k] ?? k) + ': kein gültiges JSON.'; }
      if (!o || typeof o !== 'object' || Array.isArray(o)) return (PARAM_NAMEN[k] ?? k) + ': ein JSON-Objekt { … } erwartet.';
      continue;
    }
    const n = Number(v.replace(',', '.'));
    if (!Number.isFinite(n) || (d.art !== 'zahl' && !Number.isInteger(n)) || (d.min !== undefined && n < d.min) || (d.max !== undefined && n > d.max)) {
      return (PARAM_NAMEN[k] ?? k) + ': ' + (d.min !== undefined && d.max !== undefined ? 'erlaubt ' + d.min + ' bis ' + d.max : 'ungültige Zahl') + (d.art !== 'zahl' ? ', ganze Zahl' : '') + '.';
    }
  }
  return null;
}

/** Body fuer POST/PUT. Schluessel: leer = unveraendert, entfernen = null. Parameter: ganzes Objekt der gesetzten Werte (ersetzt serverseitig). */
export function sendeKoerper(f: EndpunktFormular, katalog: Record<string, ParamDef>): Record<string, unknown> {
  const parameter: Record<string, unknown> = {};
  for (const [k, roh] of Object.entries(f.parameter)) {
    const d = katalog[k]; const v = roh.trim();
    if (!d || v === '') continue;
    parameter[k] = d.art === 'bool' ? v === 'true' : d.art === 'text' ? v : d.art === 'liste' ? v.split('\n').map((x) => x.replace(/\r$/, '')).filter((x) => x !== '')
      : d.art === 'objekt' ? JSON.parse(v) as unknown : Number(v.replace(',', '.'));
  }
  const body: Record<string, unknown> = {
    name: f.name.trim().toLowerCase(), anzeige_name: f.anzeige_name.trim() || null, basis_url: f.basis_url.trim(), art: f.art, typ: f.typ,
    rechner: f.rechner.trim() || null, aktiv: f.aktiv, parameter,
  };
  if (f.schluessel_entfernen) body.schluessel = null;
  else if (f.schluessel.trim()) body.schluessel = f.schluessel.trim();
  return body;
}

export function quelleText(q: ParamQuelle): string { return q === 'gesetzt' ? 'gesetzt' : q === 'ausgelesen' ? 'ausgelesen' : 'Standard'; }

/** Platzhalter eines Parameterfelds: wirksamer Wert mit Quelle. */
export function platzhalter(p: { wert: unknown; quelle: ParamQuelle } | undefined): string {
  if (!p || p.wert === null || p.wert === undefined) return 'leer (Gegenseite entscheidet)';
  return (WERT_NAMEN[String(p.wert)] ?? String(p.wert)) + ' · ' + quelleText(p.quelle);
}

export function testText(t: EndpunktTest | null | undefined): { ton: 'ok' | 'fehler' | 'aus'; text: string } {
  if (!t) return { ton: 'aus', text: 'Noch nicht getestet' };
  if (!t.ok) return { ton: 'fehler', text: 'Fehler: ' + (t.fehler ?? (t.chat_http ? 'Chat HTTP ' + t.chat_http : 'HTTP ' + (t.models_http ?? '?'))) };
  const n = t.modelle?.length ?? 0;
  return { ton: 'ok', text: 'Erreichbar · ' + n + (n === 1 ? ' Modell' : ' Modelle') + (t.chat_ms !== undefined ? ' · Antwort in ' + t.chat_ms + ' ms' : '') };
}

// ---------------------------------------------------------------------------------------------
// P33 Schritt 5: Verteilung, Last, letzte Nutzung (GET /api/anbindungen/endpunkte/verteilung)
// ---------------------------------------------------------------------------------------------
export interface LastZeile { project: string; aufrufe: number; fehler: number; tokens_ein: number; tokens_aus: number; dauer_ms: number; letzte_am: string | null }
export interface VerteilungEintrag {
  id: string; name: string; eigen: boolean; variablen: { url: string; key: string; modelle: string };
  projekte: Array<{ project: string; freigegeben_am: string; gesetzt_von: string }>; last: LastZeile[]; letzte_nutzung: string | null; laeuft_gerade: number;
}
export interface VerteilungAntwort { konto: string; endpunkte: VerteilungEintrag[]; projekte: string[] }

/** „gerade eben“, „vor 5 Min.“, „vor 3 Std.“, „vor 2 Tagen“, „nie“ (rein, jetzt einspielbar). */
export function zuletztText(iso: string | null | undefined, jetzt: number = Date.now()): string {
  if (!iso) return 'nie genutzt';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'unbekannt';
  const s = Math.max(0, Math.round((jetzt - t) / 1000));
  if (s < 60) return 'gerade eben';
  if (s < 3600) return 'vor ' + Math.round(s / 60) + ' Min.';
  if (s < 86_400) return 'vor ' + Math.round(s / 3600) + ' Std.';
  const d = Math.round(s / 86_400);
  return 'vor ' + d + (d === 1 ? ' Tag' : ' Tagen');
}
const zahl = (n: number): string => (n >= 1_000_000 ? (n / 1_000_000).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' Mio.' : n >= 10_000 ? Math.round(n / 1000) + ' Tsd.' : n.toLocaleString('de-DE'));
/** Last einer Projektzeile in einer Zeile: „12 Aufrufe · 1 Fehler · 3,4 Tsd. Tokens · Ø 420 ms“. */
export function lastText(l: LastZeile | undefined): string {
  if (!l || !l.aufrufe) return 'noch keine Last';
  const t = l.tokens_ein + l.tokens_aus;
  return [l.aufrufe + (l.aufrufe === 1 ? ' Aufruf' : ' Aufrufe'), l.fehler ? l.fehler + ' Fehler' : '', t ? zahl(t) + ' Tokens' : '',
    'Ø ' + Math.round(l.dauer_ms / l.aufrufe) + ' ms'].filter(Boolean).join(' · ');
}
/** Kurzzeile fuer die Liste: „in 2 Projekten · zuletzt vor 3 Std.“. */
export function verteilungKurz(v: VerteilungEintrag | undefined): string {
  if (!v) return '';
  const n = v.projekte.length;
  return (n ? 'in ' + n + (n === 1 ? ' Projekt' : ' Projekten') : 'in keinem Projekt') + ' · ' + zuletztText(v.letzte_nutzung);
}
/** Projekte, die noch freigegeben werden koennen (alle sichtbaren minus bereits freigegebene). */
export function freieProjekte(v: VerteilungEintrag | undefined, alle: string[]): string[] {
  const schon = new Set((v?.projekte ?? []).map((p) => p.project));
  return alle.filter((p) => !schon.has(p)).sort();
}

/** Fehlercodes des Servers (core modell-endpunkte.ts, Route anbindungen.ts) als lesbarer Text; Unbekanntes bleibt wie es ist. */
export const ENDPUNKT_FEHLER: Record<string, string> = {
  funktion_aus: 'Eigene Endpunkte sind ausgeschaltet (Produkt-Schalter modell_endpunkte).',
  recht_fehlt: 'Eigene Endpunkte verwaltest nur du selbst in der Web-Sitzung.',
  name_ungueltig: 'Kurzname: nur a–z, 0–9 und Bindestrich, höchstens 40 Zeichen.',
  url_ungueltig: 'Die Adresse ist ungültig (http:// oder https://).',
  endpunkt_doppelt: 'Kurzname oder Adresse ist schon eingetragen.',
  endpunkt_unbekannt: 'Diesen Endpunkt gibt es nicht mehr.',
  keine_modelle: 'Erst „Verbindung testen“, dann lassen sich Modelle übernehmen.',
  alias_belegt: 'Ein Modellname ist schon von einem anderen Anbieter belegt.',
  parameter_ungueltig: 'Ein Parameter ist ungültig (Schwellen müssen steigen: Übergabe < Kontextwechsel ≤ Hart leeren).',
  parameter_unbekannt: 'Unbekannter Parameter.',
  schluessel_ungueltig: 'Der Schlüssel ist ungültig.',
  projekt_fehlt: 'Bitte ein Projekt wählen.',
  user_zustimmung_fehlt: 'Ohne deine Zustimmung gibt der Koordinator nichts frei.',
};
export const fehlerText = (e: unknown): string => {
  const t = e instanceof Error ? e.message : String(e);
  return ENDPUNKT_FEHLER[t] ?? t;
};

/**
 * Vom Dienst gemeldete Parameter (supported_parameters aller Modelle des letzten Tests, vereinigt).
 * null = der Dienst meldet nichts, dann sind alle Regler frei.
 */
export function gemeldeteParameter(e: EndpunktSicht | null): string[] | null {
  const listen = (e?.letzter_test?.modelle ?? []).map((m) => m.parameter).filter((p): p is string[] => Array.isArray(p));
  return listen.length ? [...new Set(listen.flat())].sort() : null;
}
/** Regler frei? Nur Sampling-Felder mit Body-Namen haengen an der Meldung; alles andere ist immer frei. */
export function reglerFrei(d: ParamDef, gemeldet: string[] | null): boolean {
  return !d.anfrage || gemeldet === null || gemeldet.includes(d.anfrage);
}
/** Gemeldete Parameter, fuer die Synapse keinen eigenen Regler hat (gehen ueber Eigene Anfrage-Felder). */
export function weitereGemeldete(gemeldet: string[] | null, katalog: Record<string, ParamDef>): string[] {
  const bekannt = new Set(Object.values(katalog).map((d) => d.anfrage).filter(Boolean));
  return (gemeldet ?? []).filter((p) => !bekannt.has(p) && !['model', 'messages', 'tools', 'tool_choice', 'max_tokens', 'stream'].includes(p));
}

/** Regeln je Modell aus dem Formularfeld (JSON-Text); Unlesbares = leer. */
export function regelnAus(text: string | undefined): Record<string, ModellRegel> {
  if (!text?.trim()) return {};
  try { const o = JSON.parse(text) as unknown; return o && typeof o === 'object' && !Array.isArray(o) ? o as Record<string, ModellRegel> : {}; } catch { return {}; }
}
/** Eine Regel aendern; leere Regeln fallen weg, Ergebnis als JSON-Text fuers Formular ('' = keine Regeln). */
export function setzeRegel(text: string | undefined, modell: string, teil: Partial<ModellRegel>): string {
  const alle = { ...regelnAus(text) };
  const r: ModellRegel = { ...alle[modell], ...teil };
  if (r.max_parallel === undefined || r.max_parallel === null || Number.isNaN(r.max_parallel)) delete r.max_parallel;
  if (!r.sperrt?.length) delete r.sperrt;
  if (r.max_parallel === undefined && !r.sperrt) delete alle[modell]; else alle[modell] = r;
  return Object.keys(alle).length ? JSON.stringify(alle) : '';
}
/** Kurztext einer Regel fuer die Liste. */
export function regelText(r: ModellRegel | undefined): string {
  if (!r) return 'keine Regel';
  const teile: string[] = [];
  if (r.max_parallel === 0) teile.push('gesperrt');
  else if (r.max_parallel === 1) teile.push('nur einmal');
  else if (r.max_parallel !== undefined) teile.push('höchstens ' + r.max_parallel + '×');
  if (r.sperrt?.length) teile.push('sperrt ' + r.sperrt.length);
  return teile.join(' · ') || 'keine Regel';
}

/** Modelle des letzten Tests mit Status „schon übernommen“. */
export function testModelle(e: EndpunktSicht): Array<{ id: string; kontext: number | null; parameter: string[] | null; uebernommen: boolean }> {
  return (e.letzter_test?.modelle ?? []).map((m) => ({ id: m.id, kontext: m.kontext, parameter: m.parameter ?? null, uebernommen: e.modelle.some((x) => x.modell === m.id) }));
}
