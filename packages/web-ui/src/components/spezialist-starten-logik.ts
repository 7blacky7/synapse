/**
 * P29-T3 (Entwurf 43eb547a, GO ahorn und Koordinator 13.12.2026): reine Logik des Dialogs 'Spezialist starten' (Ort Container oder PC, Modell, auch Antigravity).
 * Ohne Netz und Oberflaeche, damit sie ohne Browser testbar ist (node --experimental-strip-types). Die UI leitet NICHTS selbst ab: Schalter, Orte, Modelle und deren
 * Bereitschaft kommen aus GET /api/projects/:name/specialists/spawn-optionen (Lesevertrag des Servers). Keine feste Modellliste, kein stiller Rueckfall auf ein anderes
 * Modell oder auf den PC. Die Namensregel bleibt beim Server, die UI zeigt sie nur vorab.
 */

export type SpawnOrt = 'container' | 'pc';

export interface SpawnLetztePruefung { stand: string; zeit: string }
/** Lesevertrag 38963: bereit true = bereit, false = nicht bereit (mit grund), null = wird beim Start geprueft (letzte_pruefung ist nur ein historischer Beleg). */
export interface SpawnBereitschaft { bereit: boolean | null; grund?: string | null; letzte_pruefung?: SpawnLetztePruefung | null }
export interface SpawnModell { id: string; name?: string | null; ort_container?: SpawnBereitschaft | null; ort_pc?: SpawnBereitschaft | null; rechner?: string[]; effort_stufen?: string[] | null }
/** AGENT_NAMENSREGEL des Servers (agent-ausweis-dienst.ts). */
export interface SpawnNamensregel { max_laenge?: number | null; verbotene_zeichen?: string[] | null; reserviert?: string[] | null }
export interface SpawnOptionen {
  success?: boolean;
  schalter_spezialisten_container?: { an?: boolean; quelle?: string | null; grund?: string | null };
  orte?: Array<{ id: SpawnOrt; verfuegbar?: boolean; grund?: string | null }>;
  modelle?: SpawnModell[];
  rechner?: string[];
  konto_rechner?: string[];
  namensregel?: SpawnNamensregel | null;
}

/** Laden der Optionen gescheitert (HTTP-Status 0 = Netzfehler). */
export interface SpawnLadeFehler { code: string; status: number }

export interface SpawnEingabe { name: string; ort: SpawnOrt; modell: string; fachgebiet: string; aufgabe: string; channel: string; effort: string; keepAlive: boolean }

/** Koerper von POST /api/projects/:name/specialists/spawn. Nie hostname, cwd oder Akteursfelder (der Server verbietet sie bei ort=container). */
export interface SpawnKoerper {
  name: string; model: string; expertise: string; task: string; startart: 'container_cli' | 'desktop_cli';
  hostname?: string; channel?: string; effort?: string; keep_alive?: boolean;
}
export interface StartVorschau {
  stufe: 'rueckfrage'; bestaetigung_id: string; agents: Array<{ name: string; startart: string; ort: string; model: string; effort?: string | null }>;
  hinweis?: string; hinweise?: string[]; fall_skill?: string;
}
export interface StartErgebnis { success: boolean; results: Array<Record<string, unknown>> }

export const LEERE_EINGABE: SpawnEingabe = { name: '', ort: 'container', modell: '', fachgebiet: '', aufgabe: '', channel: '', effort: '', keepAlive: false };
export const ORT_TEXT: Record<SpawnOrt, string> = { container: 'Container', pc: 'PC' };
export const AUFGABE_KURZ_MAX = 160;

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** Der Schalter spezialisten_container ist ausdruecklich an (fehlend oder unklar = aus). */
export function containerSchalterAn(opt: SpawnOptionen | null | undefined): boolean {
  return opt?.schalter_spezialisten_container?.an === true;
}

/** Der Knopf 'Spezialist starten' erscheint nur bei eingeschaltetem Schalter; sonst fehlt er und die Debug-Zeile erklaert warum. */
export function einstiegSichtbar(opt: SpawnOptionen | null | undefined): boolean {
  return containerSchalterAn(opt) || !!opt?.konto_rechner?.length;
}

/** Debug-Zeile im Panel. 401/403 bleiben stumm (keine Rechte-Gruende an Unbefugte, ahorn L2). */
export function debugZeile(opt: SpawnOptionen | null | undefined, fehler: SpawnLadeFehler | null | undefined): string | null {
  if (fehler) {
    if (fehler.status === 401 || fehler.status === 403) return null;
    return 'Spezialist starten: Optionen nicht ladbar (' + (text(fehler.code) || 'unbekannt') + ').';
  }
  if (!opt) return null;
  if (!containerSchalterAn(opt)) {
    const grund = text(opt.schalter_spezialisten_container?.grund);
    return 'Spezialist starten (Container) ist ausgeschaltet: ' + (grund || 'Schalter spezialisten_container steht auf AUS') + '.';
  }
  return null;
}

export interface ModellOption { id: string; name: string; waehlbar: boolean; status: string; hinweis: string; label: string }

function zeitText(iso: string | null | undefined): string {
  const t = text(iso);
  if (!t) return '';
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? t : d.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
}

/**
 * Modelle fuer den gewaehlten Ort, in der Reihenfolge des Servers. Nicht bereite Eintraege bleiben SICHTBAR (mit Grund), sind aber nicht waehlbar.
 * Fehlt der Ort im Eintrag, gilt das Modell dort als nicht angeboten. Keine Liste vom Server = keine Modelle (kein Rueckfall auf feste Werte).
 */
export function modellOptionen(opt: SpawnOptionen | null | undefined, ort: SpawnOrt): ModellOption[] {
  const gesehen = new Set<string>();
  const aus: ModellOption[] = [];
  for (const m of opt?.modelle ?? []) {
    const id = text(m?.id);
    if (!id || gesehen.has(id)) continue;
    gesehen.add(id);
    const name = text(m.name) || id;
    const b = ort === 'container' ? m.ort_container : m.ort_pc;
    let status = 'nicht_angeboten';
    let hinweis = 'für diesen Ort nicht angeboten';
    if (b && b.bereit === true) { status = 'bereit'; hinweis = ''; }
    else if (b && b.bereit === false) { status = 'nicht_bereit'; hinweis = 'nicht bereit' + (text(b.grund) ? ': ' + text(b.grund) : ''); }
    else if (b && b.bereit === null) {
      status = 'wird_beim_start_geprueft';
      const z = zeitText(b.letzte_pruefung?.zeit);
      hinweis = 'wird beim Start geprüft' + (z ? ' (letzte Prüfung ' + z + ')' : '');
    } else if (b) { hinweis = 'Bereitschaft unbekannt'; }
    const basis = name === id ? id : name + ' (' + id + ')';
    aus.push({ id, name, waehlbar: status === 'bereit' || status === 'wird_beim_start_geprueft', status, hinweis, label: basis + (hinweis ? ' – ' + hinweis : '') });
  }
  return aus;
}

/** Effort-Stufen des Modells laut Server, sonst keine (dann blendet die UI das Feld aus). */
export function effortStufen(opt: SpawnOptionen | null | undefined, modellId: string): string[] {
  const m = (opt?.modelle ?? []).find(x => text(x?.id) === modellId);
  const eigene = (m?.effort_stufen ?? []).map(text).filter(Boolean);
  if (eigene.length) return eigene;
  return [];
}

/** Namensregel des Servers als Satz fuer die Anzeige; null = keine Angaben. */
export function namensregelText(regel: SpawnNamensregel | null | undefined): string | null {
  if (!regel) return null;
  const teile: string[] = [];
  if (typeof regel.max_laenge === 'number') teile.push('höchstens ' + regel.max_laenge + ' Zeichen');
  const verboten = (regel.verbotene_zeichen ?? []).filter(z => typeof z === 'string' && z);
  if (verboten.length) teile.push('verboten: ' + verboten.join(' '));
  const reserviert = (regel.reserviert ?? []).filter(r => typeof r === 'string' && r);
  if (reserviert.length) teile.push('reserviert: ' + reserviert.join(', '));
  return teile.length ? teile.join('; ') : null;
}

/** Gleiche Pruefung wie der Server (Laenge, verbotene Zeichen, reservierte Namen ohne Gross-/Kleinschreibung); der Server entscheidet am Ende. */
export function namensregelFehler(name: string, regel: SpawnNamensregel | null | undefined): string | null {
  if (!regel) return null;
  if (typeof regel.max_laenge === 'number' && name.length > regel.max_laenge) return 'Der Name ist zu lang (höchstens ' + regel.max_laenge + ' Zeichen).';
  const zeichen = (regel.verbotene_zeichen ?? []).find(z => typeof z === 'string' && z !== '' && name.includes(z));
  if (zeichen) return 'Der Name enthält das verbotene Zeichen ' + zeichen + '.';
  if ((regel.reserviert ?? []).some(r => typeof r === 'string' && r !== '' && name.toLowerCase() === r.toLowerCase())) return 'Der Name ' + name + ' ist reserviert.';
  return null;
}

/** Erste Meldung der lokalen Vorpruefung in Feldreihenfolge, null = in Ordnung. Der Server entscheidet am Ende allein (Namensregel, Rechte, Kontingent). */
export function pruefeEingabe(e: SpawnEingabe, opt: SpawnOptionen | null | undefined): string | null {
  const name = e.name.trim();
  if (!name) return 'Name fehlt.';
  const regelFehler = namensregelFehler(name, opt?.namensregel);
  if (regelFehler) return regelFehler;
  if (e.ort === 'pc' && !opt?.rechner?.length) return 'Kein freigegebener Rechner für dieses Projekt.';
  const ortInfo = (opt?.orte ?? []).find(o => o.id === e.ort);
  if (ortInfo && ortInfo.verfuegbar === false) return 'Ort ' + ORT_TEXT[e.ort] + ' ist nicht verfügbar' + (text(ortInfo.grund) ? ': ' + text(ortInfo.grund) : '.');
  if (e.ort === 'container' && !containerSchalterAn(opt)) return 'Container-Spezialisten sind ausgeschaltet.';
  const modell = e.modell.trim();
  if (!modell) return 'Modell fehlt.';
  const gewaehlt = modellOptionen(opt, e.ort).find(m => m.id === modell);
  if (!gewaehlt) return 'Das Modell steht nicht in der Liste dieser Instanz.';
  if (!gewaehlt.waehlbar) return 'Das Modell ' + gewaehlt.name + ' ist für ' + ORT_TEXT[e.ort] + ' nicht wählbar: ' + (gewaehlt.hinweis || 'unbekannt') + '.';
  if (!e.fachgebiet.trim()) return 'Fachgebiet fehlt.';
  if (!e.aufgabe.trim()) return 'Aufgabe fehlt.';
  const effort = e.effort.trim();
  if (effort) {
    const stufen = effortStufen(opt, modell);
    if (stufen.length && !stufen.includes(effort)) return 'Die Effort-Stufe ' + effort + ' passt nicht zum Modell (erlaubt: ' + stufen.join(', ') + ').';
  }
  return null;
}

/** Aufgabentext einzeilig und gekuerzt fuer die Zusammenfassung. */
export function aufgabeKurz(aufgabe: string, max: number = AUFGABE_KURZ_MAX): string {
  const eine = aufgabe.replace(/\s+/g, ' ').trim();
  return eine.length > max ? eine.slice(0, Math.max(0, max - 1)) + '…' : eine;
}

/** Zeilen des Bestaetigungsschritts. Nur, was gesendet wird; keine Geheimnisse, keine Serverpfade. */
export function zusammenfassung(e: SpawnEingabe, opt: SpawnOptionen | null | undefined, v?: StartVorschau): string[] {
  const m = modellOptionen(opt, e.ort).find(x => x.id === e.modell.trim());
  const agent = v?.agents[0];
  const zeilen = [
    'Name: ' + e.name.trim(),
    'Ort: ' + (agent?.ort ?? ORT_TEXT[e.ort]),
    'Modell: ' + (agent?.model ?? (m ? m.label : e.modell.trim())),
    'Fachgebiet: ' + e.fachgebiet.trim(),
    'Aufgabe: ' + aufgabeKurz(e.aufgabe),
  ];
  if (e.channel.trim()) zeilen.push('Channel: ' + e.channel.trim());
  const effort = agent?.effort ?? e.effort.trim();
  if (effort) zeilen.push('Effort: ' + effort);
  if (e.keepAlive) zeilen.push('Dauerhaft halten (keep_alive): ja');
  if (v?.hinweis) zeilen.push(v.hinweis);
  if (v?.hinweise?.length) zeilen.push(...v.hinweise);
  if (v?.fall_skill) zeilen.push('Fall-Skill ' + v.fall_skill);
  return zeilen;
}

export function spawnKoerper(e: SpawnEingabe, hostname?: string): SpawnKoerper {
  if (e.ort === 'pc' && !hostname) throw new Error('Zielrechner fehlt.');
  const k: SpawnKoerper = { name: e.name.trim(), model: e.modell.trim(), expertise: e.fachgebiet.trim(), task: e.aufgabe.trim(),
    startart: e.ort === 'pc' ? 'desktop_cli' : 'container_cli', ...(e.ort === 'pc' ? { hostname } : {}) };
  if (e.channel.trim()) k.channel = e.channel.trim();
  if (e.effort.trim()) k.effort = e.effort.trim();
  if (e.keepAlive) k.keep_alive = true;
  return k;
}

/** Klartext je Fehlercode des Servers (codex-astra 45376, Route specialists/spawn und Worker). Unbekannte Codes bekommen den Rueckfalltext; der Code steht IMMER dabei. */
const FEHLER_TEXTE = new Map<string, string>([
  ['ort_ungueltig', 'Der gewählte Ort ist ungültig.'],
  ['zielhost_widerspruch', 'Im Container gibt es keinen Ziel-PC und kein Arbeitsverzeichnis; diese Angaben sind dort nicht erlaubt.'],
  ['unauthorized', 'Du bist nicht angemeldet.'],
  ['nur_user_oder_koordinator', 'Nur der User oder der Koordinator darf Container-Spezialisten starten.'],
  ['ausweis_ungueltig', 'Der Ausweis ist ungültig oder abgelaufen.'],
  ['project_fehlt', 'Das Projekt fehlt oder ist unbekannt.'],
  ['projekt_virtuell', 'Für ein virtuelles Projekt gibt es keine Container-Spezialisten.'],
  ['spezialisten_container_aus', 'Container-Spezialisten sind auf dieser Instanz ausgeschaltet.'],
  ['recht_fehlt', 'Dafür fehlt dir das Recht.'],
  ['invalid_spawn_args', 'Die Angaben sind unvollständig oder ungültig.'],
  ['invalid_effort', 'Die Effort-Stufe passt nicht zum Modell.'],
  ['runtime_unbekannt', 'Für dieses Modell ist keine Runtime bekannt.'],
  ['cli_container_gemeinsam_aus', 'Der gemeinsame CLI-Container ist nicht aktiviert.'],
  ['cli_katalog_aus', 'Der CLI-Katalog ist ausgeschaltet.'],
  ['agy_modell_fehlt', 'Antigravity ist im CLI-Katalog nicht eingetragen.'],
  ['agy_instanz_nicht_aktiv', 'Antigravity ist für diese Instanz nicht aktiviert.'],
  ['kontingent_erreicht', 'Das Kontingent für Container-Agenten ist erreicht.'],
  ['runtime_daemon_nicht_angemeldet', 'Der Runtime-Daemon dieser Instanz ist nicht angemeldet.'],
  ['identitaet_nicht_aktiv', 'Die Agentenidentität ist nicht aktiv.'],
  ['name_ungueltig', 'Der Name verstößt gegen die Namensregel des Servers.'],
  ['container_spawn_fehler', 'Der Start im Container ist fehlgeschlagen.'],
  ['container_spawn_fehlgeschlagen', 'Der Start im Container ist fehlgeschlagen.'],
  ['agy_container_bindung_fehlt', 'Der Container ist nicht an Antigravity gebunden.'],
  ['agy_binary_fehlt', 'Die Antigravity-CLI (agy) fehlt im Container-Image.'],
  ['agy_anmeldung_fehlt', 'Antigravity ist im Container nicht angemeldet.'],
  ['agy_anmeldepruefung_zeitlimit', 'Die Anmeldeprüfung von Antigravity hat das Zeitlimit überschritten.'],
  ['agy_anmeldepruefung_ausgabe_zu_gross', 'Die Anmeldeprüfung von Antigravity lieferte zu viel Ausgabe.'],
]);

export const FEHLER_CODES: string[] = [...FEHLER_TEXTE.keys()];
export const FEHLER_RUECKFALL = 'Der Start wurde abgelehnt oder ist fehlgeschlagen.';

export function fehlerText(code: string): string {
  return FEHLER_TEXTE.get(text(code)) ?? FEHLER_RUECKFALL;
}

/** Anzeigezeile: Klartext plus Servercode; ohne Code die Meldung, falls vorhanden. */
export function fehlerZeile(code: string, meldung?: string): string {
  const c = text(code);
  if (c) return fehlerText(c) + ' (' + c + ')';
  return FEHLER_RUECKFALL + (text(meldung) ? ' (' + text(meldung) + ')' : '');
}
