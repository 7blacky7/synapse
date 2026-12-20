/**
 * P22-T281 (User 08.11.2026): Logik der API-Gruppen im bestehenden Modell-Chip (HauptagentModellChip), ohne React und DOM.
 * Verträge unverändert aus P22-T202/T278: GET /api/main-agent/api/laeufe/auswahl?identity_id, GET /api/main-agent/api/laeufe?project,
 * POST /api/main-agent/api/laeufe/starten | cli | steuern. Die CLI/API-Sperre, Budget und Freigaben prüft weiter der Server.
 */
export type ApiModell = { alias: string; anbieter: string; anbieter_modell: string; anbieter_fehlt_seit?: string | null; context_window: number | null; eingabe: number | null; ausgabe: number | null; cache_lesen: number | null };
export type ApiWahl = { modell: string; anbieter: string; phase: string; fehler?: string };
export type ApiAuswahlStand = {
  schalter: { aktiv: boolean; quelle: string; letzter_fehler?: string | null };
  identity: { identity_id: string; project: string; rolle: string } | null;
  wahl: ApiWahl | null; modelle: ApiModell[]; blocker?: string[];
  /** P22-T333 F3: gescheiterte Laufwahl (nur mit Schalter api_laufwahl_robust): Code, Klartext und beide Wege. */
  wahl_hinweis?: { fehler: string | null; text: string; wege: string[] } | null;
  budget?: { rest_usd: number | null; erlaubte_modelle: string[] } | null;
  freigabe?: { aktiv: boolean; modelle: string[]; rest_usd: number | null } | null;
  anbieter?: Record<string, { vorhanden: boolean; quelle: string | null; schalter_aktiv?: boolean; schalter_quelle?: string }> | null;
  debug?: unknown;
};
/** P22-T278 B: gebuchte Aufrufe (Cache-Treffer, Cache-Fehlschuss, Ausgabe, USD inkl. Tarif). */
export type Verbrauch = { aufrufe: number; treffer: number; fehlschuss: number; ausgabe: number; usd: number } | null;
export type ApiLauf = {
  identity_id: string; agent_id: string; project: string; modell: string; anbieter: string; status: string;
  kontext_tokens: number | null; kontext_fenster: number | null; kosten_usd: number; kosten_usd_sitzung: number;
  letzter_turn?: { kosten_usd: number; ende: string; meldung?: string | null } | null; letzter_fehler?: string | null; offene_eingaenge: number;
  verbrauch_heute?: Verbrauch; verbrauch_sitzung?: Verbrauch; verbrauch_letzter_turn?: Verbrauch;
};

export const API_BASIS = '/api/main-agent/api/laeufe';
/** Gruppen im Chip-Menü, unter „Claude Code“ und „Codex“. */
export const API_GRUPPEN: ReadonlyArray<{ anbieter: string; titel: string }> = [
  { anbieter: 'anthropic-api', titel: 'API · Claude' },
  { anbieter: 'openrouter-api', titel: 'API · OpenRouter' },
  { anbieter: 'deepseek-api', titel: 'API · DeepSeek' },
  { anbieter: 'venice-api', titel: 'API · Venice' },
  { anbieter: 'google-api', titel: 'API · Google Gemini' },
  { anbieter: 'ollama-api', titel: 'API · Ollama' },
];
const ANBIETER_NAME: Record<string, string> = { 'anthropic-api': 'Claude', 'openrouter-api': 'OpenRouter', 'deepseek-api': 'DeepSeek', 'venice-api': 'Venice', 'google-api': 'Google Gemini', 'ollama-api': 'Ollama' };
export const anbieterName = (a: string): string => ANBIETER_NAME[a] ?? a;

/** Automatischer Grund und erster Auftrag des API-Wechsels aus dem Chip (der Server verlangt beide, das Formular entfällt). */
export const AUTO_GRUND = 'Modellwahl in der Web-UI';
export const AUTO_AUFTRAG = 'Modellwahl in der Web-UI. Setze deine Arbeit an den offenen Aufgaben fort.';
export const neuerStartSchluessel = (): string => Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');

const KURZGRUND: Record<string, string> = {
  modell_beim_anbieter_weggefallen: 'bei Venice weggefallen',
  google_aus: 'Gemini-API aus', ollama_aus: 'Modell-Endpunkte aus', ollama_endpunkt_freigabe_fehlt: 'Ollama-Endpunkt nicht freigegeben',
  funktion_aus: 'Funktion api aus', api_lauf_aus: 'API-Lauf aus', budget_fehlt: 'kein Budget', budget_erschoepft: 'Budget erschöpft',
  api_freigabe_fehlt: 'keine Freigabe', agent_budget_erschoepft: 'Limit erreicht', api_laufplaetze_belegt: 'Laufplätze belegt',
  preis_fehlt: 'kein Preis', nicht_im_budget: 'nicht im Budget', deepseek_aus: 'DeepSeek aus', venice_aus: 'Venice aus', api_zugang_fehlt: 'kein Key', zugang_unbekannt: 'Zugang unbekannt',
  nicht_freigeschaltet: 'nicht freigeschaltet', api_agent_gesperrt: 'Agent gesperrt', anbieter_budget_erschoepft: 'Anbieter-Budget erreicht',
};

/** Code, warum ein API-Modell nicht startbar ist; null = startbar (der Server prüft beim Start erneut). Klartext: kurzGrund/fehlerText. */
export function sperrCode(s: ApiAuswahlStand, m: ApiModell): string | null {
  const b = (s.blocker ?? [])[0];
  if (b) return b;
  if (m.anbieter === 'venice-api' && m.anbieter_fehlt_seit) return 'modell_beim_anbieter_weggefallen';
  const preisBekannt = m.anbieter === 'ollama-api' ? m.eingabe === 0 && m.ausgabe === 0 : (m.eingabe ?? 0) > 0 && (m.ausgabe ?? 0) > 0;
  if (!preisBekannt) return 'preis_fehlt';
  // P30-T7: mit account-weiten Freigaben (Server liefert die wirksame Liste) heisst der Grund „nicht freigeschaltet“.
  if (!s.budget?.erlaubte_modelle.includes(m.alias)) return (s.debug as { anbindung?: { aktiv?: boolean } } | null | undefined)?.anbindung?.aktiv ? 'nicht_freigeschaltet' : 'nicht_im_budget';
  if (s.identity && s.identity.rolle !== 'main' && !s.freigabe?.modelle.includes(m.alias)) return 'api_freigabe_fehlt';
  if (m.anbieter === 'deepseek-api' && !s.anbieter?.['deepseek-api']?.schalter_aktiv) return 'deepseek_aus';
  if (m.anbieter === 'venice-api' && !s.anbieter?.['venice-api']?.schalter_aktiv) return 'venice_aus';
  if (m.anbieter === 'google-api' && !s.anbieter?.['google-api']?.schalter_aktiv) return 'google_aus';
  if (m.anbieter === 'ollama-api' && !s.anbieter?.['ollama-api']?.schalter_aktiv) return 'ollama_aus';
  // P22-T279 Punkt 6: ohne Anbieter-Stand ist der Zugang unbekannt, nicht „fehlt“.
  const z = s.anbieter?.[m.anbieter];
  if (!z) return 'zugang_unbekannt';
  if (!z.vorhanden) return 'api_zugang_fehlt';
  return null;
}
/** P30-T7: Antwort von GET /api/anbindungen/freigaben. */
export type AnbindungKurz = { schalter: { aktiv: boolean }; freigaben: Array<{ anbieter: string; modell: string; frei: boolean }> };
/** Ist dieses CLI-Modell account-weit gesperrt? Ohne Stand oder Schalter AUS: nein (der Server prüft beim Wechsel). */
export function cliGesperrt(a: AnbindungKurz | null, runtime: string, modell: string): boolean {
  if (!a?.schalter.aktiv) return false;
  const schluessel = runtime === 'codex' && !modell.startsWith('codex/') ? 'codex/' + modell : modell;
  const zeile = (name: string) => a.freigaben.find((z) => z.anbieter === runtime && z.modell === name);
  return zeile('*')?.frei === false || zeile(schluessel)?.frei === false;
}

/**
 * Ist das API-Modell freigeschaltet? Der Server liefert in budget.erlaubte_modelle die wirksame Liste (account-weite Freigaben aus Anbindungen bzw.
 * API-Budget). Ohne Budget-Stand ist es unbekannt: dann nichts ausblenden (der Server prüft beim Start).
 */
export const apiFreigeschaltet = (s: ApiAuswahlStand, m: ApiModell): boolean => (s.budget ? s.budget.erlaubte_modelle.includes(m.alias) : true);

/**
 * Modelle eines Anbieters für das Chip-Menü: NUR freigeschaltete (nicht freigeschaltete gar nicht, auch nicht ausgegraut); das gerade laufende
 * API-Modell bleibt sichtbar. Leere Liste = der Anbieter-Abschnitt entfällt.
 */
export function apiModelleSichtbar(s: ApiAuswahlStand, anbieter: string, aktuell: { modell: string; anbieter: string } | null): ApiModell[] {
  return s.modelle.filter((m) => m.anbieter === anbieter && (apiFreigeschaltet(s, m) || (!!aktuell && aktuell.modell === m.alias && aktuell.anbieter === m.anbieter)));
}

/**
 * Fußhinweis im API-Teil des Chip-Menüs, nur über die FREIGESCHALTETEN Modelle (das laufende, nicht freigeschaltete Modell zählt nicht):
 * 'ausgegraut' = mindestens ein freigeschaltetes Modell ist nicht startbar (Budget, Schalter, Zugang); 'keine_freigabe' = es gibt API-Modelle, aber
 * keines ist freigeschaltet (Freigabe unter Anbindungen); null = nichts zu sagen. Ausgeblendete Modelle lösen nie den Ausgegraut-Hinweis aus.
 */
export function apiMenueHinweis(s: ApiAuswahlStand): 'ausgegraut' | 'keine_freigabe' | null {
  // Nur freigeschaltete Modelle zählen: ein laufendes, nicht (mehr) freigeschaltetes Modell steht zwar im Menü, ist aber wegen „aktiv“ deaktiviert
  // und löst keinen Ausgegraut-Hinweis aus (ohne weiteres freigeschaltetes Modell gilt dann 'keine_freigabe').
  const frei = s.modelle.filter((m) => apiFreigeschaltet(s, m));
  if (!frei.length) return s.modelle.length ? 'keine_freigabe' : null;
  return frei.some((m) => !!sperrGrund(s, m)) ? 'ausgegraut' : null;
}

export const kurzGrund = (code: string): string => KURZGRUND[code] ?? code;
/** Kurzer Grund für die Zeile im Chip; null = startbar. */
export function sperrGrund(s: ApiAuswahlStand, m: ApiModell): string | null {
  const code = sperrCode(s, m);
  return code ? kurzGrund(code) : null;
}

const zahl = (n: number): string => n.toLocaleString('de-DE', { maximumFractionDigits: 2 });
/** Kleines Preis-Etikett der Zeile: Eingabe / Ausgabe in USD je 1 Mio Tokens. */
export const preisEtikett = (m: ApiModell): string => (m.eingabe == null || m.ausgabe == null ? 'ohne Preis' : zahl(m.eingabe) + ' / ' + zahl(m.ausgabe) + ' $');
export const preisTitel = (m: ApiModell): string => m.anbieter_modell + ' · USD je 1 Mio Tokens: Eingabe ' + (m.eingabe ?? '?') + ', Ausgabe ' + (m.ausgabe ?? '?')
  + ', Cache-Lesen ' + (m.cache_lesen ?? '?') + (m.context_window ? ' · Kontext ' + m.context_window.toLocaleString('de-DE') + ' Tokens' : '')
  + (m.anbieter === 'deepseek-api' ? ' · Spitzenpreis, Nebenzeit halber Preis' : '');

export const usd = (n: number | null | undefined): string => (n == null ? '–' : n.toLocaleString('de-DE', { maximumFractionDigits: 4 }) + ' $');
const tok = (n: unknown): string => Number(n ?? 0).toLocaleString('de-DE');
export function verbrauchText(v: Verbrauch | undefined): string {
  if (!v || !Number(v.aufrufe)) return '–';
  const ein = Number(v.treffer) + Number(v.fehlschuss), quote = ein ? Math.round(Number(v.treffer) / ein * 100) : 0;
  return 'Cache-Treffer ' + tok(v.treffer) + ' · Fehlschuss ' + tok(v.fehlschuss) + ' · Ausgabe ' + tok(v.ausgabe) + ' · Cache-Quote ' + quote + ' % · '
    + Number(v.usd).toLocaleString('de-DE', { maximumFractionDigits: 6 }) + ' USD';
}
/** Eine Zeile zum laufenden API-Lauf (Chip-Menü, Einstellungen). */
export const laufZeile = (l: ApiLauf): string => l.status + ' · Sitzung ' + usd(l.kosten_usd_sitzung) + ' · zuletzt ' + usd(l.letzter_turn?.kosten_usd)
  + (l.kontext_tokens ? ' · Kontext ' + tok(l.kontext_tokens) + (l.kontext_fenster ? ' / ' + tok(l.kontext_fenster) : '') : '')
  + (l.offene_eingaenge ? ' · ' + l.offene_eingaenge + ' offen' : '');

const HINWEIS: Record<string, string> = {
  google_aus: 'Gemini-API unter Anbindungen einschalten.',
  ollama_aus: 'Modell-Endpunkte einschalten und den Ollama-Rechner unter Anbindungen testen.',
  ollama_endpunkt_freigabe_fehlt: 'Den Ollama-Endpunkt unter Anbindungen testen, das lokale Modell übernehmen und für das Projekt freigeben.',
  ollama_modell_nicht_installiert: 'Lokales Modell auf dem Ollama-Rechner installieren und den Endpunkt unter Anbindungen erneut testen.',
  // P29-T2: jede Sperre nennt Grund und Ausweg statt des Rohcodes.
  api_wechsel_nicht_bereit: 'Der letzte Modellwechsel ist nicht abgeschlossen. Im Modell-Chip ein CLI-Modell oder dasselbe API-Modell erneut wählen.',
  api_lauf_nicht_bereit: 'Der API-Lauf ist angehalten oder hat einen Fehler. Im Modell-Chip das API-Modell erneut wählen oder auf ein CLI-Modell wechseln.',
  api_lauf_gewaehlt: 'Für diesen Agenten ist ein API-Modell gewählt. Erst im Modell-Chip ein CLI-Modell wählen.',
  modell_nicht_erlaubt: 'Das Modell ist nicht freigeschaltet bzw. im globalen Budget nicht erlaubt (Anbindungen bzw. Einstellungen › API-Agenten › Budget).',
  modell_nicht_freigegeben: 'Das Modell ist für diesen Agenten nicht freigegeben (Einstellungen › API-Agenten › Freigaben je Agent).',
  api_agent_gesperrt: 'Dieser Agent ist für API-Modelle gesperrt (Einstellungen › API-Agenten › Freigaben je Agent).',
  preis_unbekannt: 'Für dieses Modell fehlt ein Preis in der Modell-Registry. Bitte ein anderes Modell wählen.',
  modell_unbekannt: 'Dieses Modell gibt es in der Modell-Registry nicht (mehr). Bitte ein anderes wählen.',
  budget_fehlt: 'Kein API-Budget gesetzt (Einstellungen › API-Agenten › Budget).', budget_erschoepft: 'Das globale API-Restbudget reicht nicht aus. Budget unter Einstellungen prüfen und den Lauf fortsetzen.',
  api_freigabe_fehlt: 'Für diesen Agenten fehlt eine API-Freigabe (Einstellungen › API-Agenten › Freigaben je Agent).', agent_budget_erschoepft: 'Das eigene API-Limit ist erreicht.',
  // P22-T279 Punkt 8: jeder Blocker nennt den Schalter bzw. den Ort zum Beheben.
  funktion_aus: 'Funktion api ist AUS (Schalter hauptagent_api; für Agenten zusätzlich api_agenten im Projekt) – Einstellungen › API-Agenten.',
  api_lauf_aus: 'Die API-Laufverwaltung ist AUS (Schalter api_agenten_lauf_intern).',
  preis_fehlt: 'Der Modellpreis fehlt. Tarif unter Anbindungen prüfen und eintragen.',
  anbieter_budget_erschoepft: 'Das Budget dieses Anbieters ist erreicht (Anbindungen › Anbieter-Budget). Ein Modell eines anderen Anbieters wählen.',
  nicht_freigeschaltet: 'Das Modell ist nicht freigeschaltet. User oder Koordinator geben es account-weit unter Anbindungen frei.',
  nicht_im_budget: 'Das Modell ist im globalen Budget nicht erlaubt (Einstellungen › API-Agenten › Budget).',
  zugang_unbekannt: 'Der Zugang dieses Anbieters ist unbekannt (Stand nicht lesbar).',
  api_laufplaetze_belegt: 'Alle API-Laufplätze sind belegt.', deepseek_aus: 'DeepSeek ist AUS (Schalter api_deepseek_direkt).', venice_aus: 'Venice ist ausgeschaltet. Produkt-Schalter api_venice_direkt einschalten.',
  modell_beim_anbieter_weggefallen: 'Das Modell ist im Venice-Katalog weggefallen. Unter Anbindungen abgleichen und ein verfügbares Modell wählen.',
  api_zugang_fehlt: 'Für diesen Anbieter ist kein API-Schlüssel hinterlegt. Unter Anbindungen hinterlegen.', api_zugang_ungueltig: 'Der Anbieter lehnt den API-Schlüssel ab (HTTP 401/403). Unter Anbindungen prüfen oder ersetzen.',
  anbieter_guthaben_fehlt: 'Beim Anbieter fehlt Guthaben (HTTP 402).',
  cli_laeuft: 'Der Agent läuft gerade als CLI. Ein API-Modell im Modell-Chip wählen, um kontrolliert zu wechseln.',
  api_lauf_aktiv: 'Der Agent läuft als API-Lauf. Ein CLI-Modell im Modell-Chip wählen, um zu wechseln.',
  lauf_turn_aktiv: 'Der bisherige API-Lauf wird noch beendet (ein laufendes Werkzeug oder der Stopp); gleich erneut wählen.', wechsel_laeuft: 'Ein Wechsel läuft bereits.',
  api_eingaenge_offen: 'API gestoppt; offene API-Aufträge erst erledigen.', main_chat_turn_aktiv: 'Der Hauptagent antwortet gerade; danach erneut wählen.',
  // P22-T326: Plattform-Modellwechsel (runtime-agenten/modellwechsel).
  kein_startrezept: 'Für diese Identität gibt es kein Startrezept (nie auf der Plattform gestartet). Schalter modellwechsel_rezept_erzeugen erzeugt eines aus der Identität.',
  externer_lauf_aktiv: 'Die Identität läuft gerade außerhalb der Plattform; der Wechsel braucht eine Bestätigung.',
  spawn_fehlgeschlagen: 'Start mit dem neuen Modell fehlgeschlagen.', start_nicht_bestaetigt: 'Start mit dem neuen Modell nicht bestätigt.',
  stop_fehlgeschlagen: 'Der laufende Agent ließ sich nicht stoppen; nichts geändert.', anderer_lauf_aktiv: 'Ein anderer Lauf dieser Identität ist aktiv; nichts geändert.',
};
const limitName = (code: string): string => /((?:Tages|Wochen|Monats|Budget)limit) erschoepft/.exec(code)?.[1] ?? 'Tageslimit';
export const istRueckfall = (code: string): boolean => code.startsWith('rueckfall_container');
/** Fehlercode bzw. Rückfall-Marke des Laufs als Klartext; der Rohtext bleibt im title-Attribut. */
export function fehlerText(code: string): string {
  if (code.startsWith('rueckfall_container:')) {
    if (code.includes('ausdrueckliche CLI-Wahl')) return 'Auf CLI gewechselt (eigene Wahl).';
    const modell = /gestartet \(([^)]+)\)/.exec(code)?.[1] ?? /Modellwechsel auf ([^)\s,]+)/.exec(code)?.[1] ?? null;
    return limitName(code) + ' erreicht: weiter im CLI-Abo' + (modell ? ' mit ' + modell : '') + '. Kein automatischer Rückwechsel; das API-Modell im Modell-Chip neu wählen.';
  }
  if (code.startsWith('rueckfall_container_fehlgeschlagen:')) return limitName(code) + ' erreicht, Rückfall auf das CLI-Abo fehlgeschlagen. Offene Aufträge bleiben liegen.';
  const kern = code.replace(/ \(HTTP \d+\)$/, '');
  return HINWEIS[kern] ?? code;
}

/** P22-T326 F4: externer aktiver Lauf aus der Antwort des Plattform-Modellwechsels, sonst null. Rein. */
export function externerLauf(r: Record<string, unknown> | null | undefined): { herkunftsort: string; zuletzt_aktiv: string | null } | null {
  if (!r || r.success !== false || r.error !== 'externer_lauf_aktiv') return null;
  const e = (r.extern ?? {}) as Record<string, unknown>;
  return { herkunftsort: typeof e.herkunftsort === 'string' ? e.herkunftsort : 'extern', zuletzt_aktiv: typeof e.zuletzt_aktiv === 'string' ? e.zuletzt_aktiv : null };
}
/** P22-T326 F4: Rueckfrage vor dem Abloesen eines externen Laufs. Rein. */
export function uebernahmeFrage(e: { herkunftsort: string; zuletzt_aktiv: string | null }): string {
  const zeit = e.zuletzt_aktiv ? new Date(e.zuletzt_aktiv) : null;
  return 'Diese Identität läuft gerade außerhalb der Plattform (' + e.herkunftsort
    + (zeit && !Number.isNaN(zeit.getTime()) ? ', zuletzt aktiv ' + zeit.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '') + ').\n'
    + 'Der Lauf dort wird beim Start abgelöst. Trotzdem im Container starten?';
}
/** P22-T326 F4: Antwort des Plattform-Modellwechsels als Klartext; null = Erfolg. Nennt einen Rückfall auf das bisherige Modell. Rein. */
export function modellwechselFehler(r: Record<string, unknown> | null | undefined): string | null {
  if (!r || r.success !== false) return null;
  const basis = fehlerText(typeof r.error === 'string' ? r.error : 'fehler');
  const rf = (r.rueckfall ?? null) as Record<string, unknown> | null;
  const api = rf?.art === 'api';
  const was = String(rf?.modell ?? '');
  if (rf?.status === 'gestartet') return basis + (api ? ' Der bisherige API-Lauf (' + was + ') läuft wieder.' : ' Das bisherige Modell ' + was + ' läuft wieder.');
  if (rf?.status === 'fehlgeschlagen') return basis + (api ? ' Auch der Neustart des bisherigen API-Laufs (' + was + ') ist fehlgeschlagen; der Agent ist gerade nicht ansprechbar.'
    : ' Auch der Neustart mit dem bisherigen Modell ist fehlgeschlagen; der Agent ist gerade nicht ansprechbar.');
  if (api && rf?.status === 'uebersprungen' && rf.grund !== 'kein_api_lauf_vorher' && rf.grund !== 'api_lief_nicht')
    return basis + ' Der API-Lauf ist beendet, ein Neustart war nicht möglich (' + String(rf.grund) + ').';
  return basis;
}
