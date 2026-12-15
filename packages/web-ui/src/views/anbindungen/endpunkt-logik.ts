/**
 * P33-T2: reine Logik des Abschnitts „Eigene Endpunkte“ der Seite Anbindungen (ohne React und DOM).
 * Vertraege aus rest-api routes/anbindungen.ts (GET/POST /api/anbindungen/endpunkte, PUT/DELETE …/:id, POST …/:id/test, POST …/:id/importieren)
 * und core services/modell-endpunkte.ts (Parameter-Katalog, Quellen gesetzt|ausgelesen|standard).
 */
export type ParamQuelle = 'gesetzt' | 'ausgelesen' | 'standard';
export interface ParamDef { art: 'ganzzahl' | 'zahl' | 'prozent' | 'bool' | 'text'; standard: unknown; min?: number; max?: number; werte?: readonly string[]; beschreibung: string }
export interface EndpunktTest {
  am?: string; ok?: boolean; fehler?: string; models_http?: number; chat_http?: number; models_ms?: number; chat_ms?: number;
  chat_antwort?: string | null; modelle?: Array<{ id: string; kontext: number | null }>;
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
};
export const WERT_NAMEN: Record<string, string> = { uebergabe: 'mit Übergabe', leeren: 'nur leeren', exklusiv: 'exklusiv (ein Agent)', parallel: 'parallel', true: 'ja', false: 'nein' };

export function leeresFormular(): EndpunktFormular {
  return { name: '', anzeige_name: '', basis_url: '', art: 'lan', typ: 'llm', rechner: '', aktiv: true, schluessel: '', schluessel_entfernen: false, parameter: {} };
}

/** Formular aus einem gespeicherten Endpunkt: nur selbst gesetzte Parameter stehen im Feld, der Rest erscheint als Platzhalter. */
export function formularAus(e: EndpunktSicht): EndpunktFormular {
  const parameter: Record<string, string> = {};
  for (const [k, p] of Object.entries(e.parameter)) if (p.quelle === 'gesetzt' && p.wert !== null && p.wert !== undefined) parameter[k] = String(p.wert);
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
    parameter[k] = d.art === 'bool' ? v === 'true' : d.art === 'text' ? v : Number(v.replace(',', '.'));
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
};
export const fehlerText = (e: unknown): string => {
  const t = e instanceof Error ? e.message : String(e);
  return ENDPUNKT_FEHLER[t] ?? t;
};

/** Modelle des letzten Tests mit Status „schon übernommen“. */
export function testModelle(e: EndpunktSicht): Array<{ id: string; kontext: number | null; uebernommen: boolean }> {
  return (e.letzter_test?.modelle ?? []).map((m) => ({ ...m, uebernommen: e.modelle.some((x) => x.modell === m.id) }));
}
