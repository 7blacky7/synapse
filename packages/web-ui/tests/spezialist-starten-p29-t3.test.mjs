/**
 * P29-T3 (Entwurf 43eb547a): reine Logik und Einbau des Dialogs 'Spezialist starten'. Die Browserabnahme (hell/dunkel, echte API) macht ein Agent im KI-Browser.
 *   node --experimental-strip-types packages/web-ui/tests/spezialist-starten-p29-t3.test.mjs
 * Herkunft: Muster runtime-agenten-panel-p22-t122.test.mjs (Logik per strip-types laden, Einbau per Quelltext pruefen).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const L = await import(pathToFileURL(join(repo, 'packages/web-ui/src/components/spezialist-starten-logik.ts')).href);
const quelle = rel => fs.readFileSync(join(repo, 'packages/web-ui/src', rel), 'utf8');

// Lesevertrag 38963: bereit true | false | null (null = wird beim Start geprueft), je Ort ort_container / ort_pc.
const bereit = { bereit: true, grund: null, letzte_pruefung: null };
const opt = {
  success: true,
  schalter_spezialisten_container: { an: true, quelle: 'projekt', grund: null },
  orte: [{ id: 'container', verfuegbar: true }, { id: 'pc', verfuegbar: true }],
  modelle: [
    { id: 'opus', name: 'Opus', ort_container: bereit, ort_pc: bereit, effort_stufen: ['low', 'high'] },
    { id: 'antigravity', name: 'Antigravity', ort_container: { bereit: false, grund: 'agy_instanz_nicht_aktiv', letzte_pruefung: null } },
    { id: 'agy-pruefung', name: 'Antigravity (Prüfung)', ort_container: { bereit: null, grund: 'pruefung_beim_start', letzte_pruefung: { stand: 'anmeldepruefung_ok', zeit: '2026-12-13T03:00:00Z' } } },
  ],
  namensregel: { max_laenge: 32, verbotene_zeichen: ['#'], reserviert: ['user'] },
};
const eingabe = (teil = {}) => ({ ...L.LEERE_EINGABE, name: 'agy-test', modell: 'opus', fachgebiet: 'Web-UI', aufgabe: 'Dialog pruefen', ...teil });

// Einstieg: nur bei ausdruecklich eingeschaltetem Schalter
assert.equal(L.einstiegSichtbar(null), false);
assert.equal(L.einstiegSichtbar({}), false);
assert.equal(L.einstiegSichtbar({ schalter_spezialisten_container: { an: false } }), false);
assert.equal(L.einstiegSichtbar({ schalter_spezialisten_container: { an: 'true' } }), false, 'nur der Wert true zaehlt');
assert.equal(L.einstiegSichtbar(opt), true);

// Debug-Zeile: Schalter aus nennt den Grund; 401/403 bleiben stumm; andere Fehler nennen den Code
assert.match(L.debugZeile({ schalter_spezialisten_container: { an: false, grund: 'spezialisten_container_aus' } }, null), /ausgeschaltet: spezialisten_container_aus/);
assert.match(L.debugZeile({ success: true }, null), /spezialisten_container steht auf AUS/);
assert.equal(L.debugZeile(opt, null), null);
assert.equal(L.debugZeile(null, null), null);
assert.equal(L.debugZeile(null, { code: 'nur_user_oder_koordinator', status: 403 }), null, 'keine Rechte-Gruende an Unbefugte');
assert.equal(L.debugZeile(null, { code: 'unauthorized', status: 401 }), null);
assert.match(L.debugZeile(null, { code: 'http_500', status: 500 }), /nicht ladbar \(http_500\)/);
assert.match(L.debugZeile(null, { code: 'netz', status: 0 }), /nicht ladbar \(netz\)/);

// Modelle: Reihenfolge des Servers, nicht bereite sichtbar mit Grund, kein Rueckfall
const mc = L.modellOptionen(opt, 'container');
assert.deepEqual(mc.map(m => m.id), ['opus', 'antigravity', 'agy-pruefung']);
assert.equal(mc[0].waehlbar, true);
assert.equal(mc[0].hinweis, '');
assert.equal(mc[1].waehlbar, false, 'nicht bereit: sichtbar, aber nicht waehlbar');
assert.match(mc[1].label, /Antigravity \(antigravity\) – nicht bereit: agy_instanz_nicht_aktiv/);
assert.equal(mc[2].waehlbar, true, 'wird beim Start geprueft: waehlbar');
assert.match(mc[2].hinweis, /wird beim Start geprüft \(letzte Prüfung /);
const mp = L.modellOptionen(opt, 'pc');
assert.equal(mp.find(m => m.id === 'antigravity').waehlbar, false, 'am PC nicht angeboten');
assert.match(mp.find(m => m.id === 'antigravity').hinweis, /nicht angeboten/);
assert.deepEqual(L.modellOptionen(null, 'container'), [], 'ohne Serverliste keine Modelle (keine feste Liste)');
assert.deepEqual(L.modellOptionen({ modelle: [{ id: 'a' }, { id: 'a' }, { id: '' }, {}] }, 'container').map(m => m.id), ['a'], 'doppelte und leere IDs entfallen');
assert.match(L.modellOptionen({ modelle: [{ id: 'x', ort_container: { bereit: 'komisch' } }] }, 'container')[0].hinweis, /Bereitschaft unbekannt/, 'bereit weder true, false noch null: unbekannt, nicht waehlbar');
assert.equal(L.modellOptionen({ modelle: [{ id: 'x', ort_container: { bereit: 'komisch' } }] }, 'container')[0].waehlbar, false);

// Effort
assert.deepEqual(L.effortStufen(opt, 'opus'), ['low', 'high']);
assert.deepEqual(L.effortStufen(opt, 'antigravity'), [], 'Stufen liefert der Server nur je Modell');
assert.deepEqual(L.effortStufen({ modelle: [{ id: 'm' }] }, 'm'), []);

// Vorpruefung in Feldreihenfolge
assert.equal(L.pruefeEingabe(eingabe(), opt), null);
assert.equal(L.pruefeEingabe(eingabe({ name: '  ' }), opt), 'Name fehlt.');
assert.match(L.pruefeEingabe(eingabe({ name: 'a#b' }), opt), /verbotene Zeichen #/);
assert.match(L.pruefeEingabe(eingabe({ name: 'User' }), opt), /reserviert/);
assert.match(L.pruefeEingabe(eingabe({ name: 'x'.repeat(33) }), opt), /zu lang \(höchstens 32 Zeichen\)/);
assert.equal(L.pruefeEingabe(eingabe({ name: 'Gross' }), opt), null, 'Gross-/Kleinschreibung ist keine Regel des Servers');
assert.equal(L.namensregelText(opt.namensregel), 'höchstens 32 Zeichen; verboten: #; reserviert: user');
assert.equal(L.namensregelText(null), null);
assert.equal(L.pruefeEingabe(eingabe({ name: 'x' }), { ...opt, namensregel: {} }), null, 'leere Namensregel: der Server entscheidet');
assert.match(L.pruefeEingabe(eingabe({ ort: 'pc' }), { ...opt, orte: [{ id: 'pc', verfuegbar: false, grund: 'kein PC-Daemon' }] }), /Ort PC ist nicht verfügbar: kein PC-Daemon/);
assert.match(L.pruefeEingabe(eingabe(), { ...opt, schalter_spezialisten_container: { an: false } }), /ausgeschaltet/);
assert.equal(L.pruefeEingabe(eingabe({ modell: '' }), opt), 'Modell fehlt.');
assert.match(L.pruefeEingabe(eingabe({ modell: 'gibt-es-nicht' }), opt), /nicht in der Liste/);
assert.match(L.pruefeEingabe(eingabe({ modell: 'antigravity' }), opt), /Antigravity ist für Container nicht wählbar: nicht bereit: agy_instanz_nicht_aktiv/);
assert.equal(L.pruefeEingabe(eingabe({ modell: 'agy-pruefung' }), opt), null);
assert.equal(L.pruefeEingabe(eingabe({ fachgebiet: ' ' }), opt), 'Fachgebiet fehlt.');
assert.equal(L.pruefeEingabe(eingabe({ aufgabe: '\n' }), opt), 'Aufgabe fehlt.');
assert.match(L.pruefeEingabe(eingabe({ effort: 'ultra' }), opt), /Effort-Stufe ultra passt nicht.*low, high/);
assert.equal(L.pruefeEingabe(eingabe({ effort: 'high' }), opt), null);

// Koerper: nie hostname/cwd/Akteursfelder, getrimmt, optionale Felder nur wenn gesetzt
const k = L.spawnKoerper(eingabe({ name: ' agy-test ', channel: ' ', effort: '' }));
assert.deepEqual(k, { name: 'agy-test', model: 'opus', expertise: 'Web-UI', task: 'Dialog pruefen', ort: 'container' });
for (const verboten of ['hostname', 'cwd', 'actor', 'akteur', 'runtime']) assert.equal(verboten in k, false, verboten);
assert.deepEqual(L.spawnKoerper(eingabe({ ort: 'pc', channel: 'c1', effort: 'low', keepAlive: true })), { name: 'agy-test', model: 'opus', expertise: 'Web-UI', task: 'Dialog pruefen', ort: 'pc', channel: 'c1', effort: 'low', keep_alive: true });

// Zusammenfassung
const lang = 'a '.repeat(200);
const z = L.zusammenfassung(eingabe({ aufgabe: lang }), opt);
assert.equal(z[0], 'Name: agy-test');
assert.equal(z[1], 'Ort: Container');
assert.equal(z[2], 'Modell: Opus (opus)');
assert.ok(z[4].length <= 'Aufgabe: '.length + L.AUFGABE_KURZ_MAX, 'Aufgabe gekuerzt');
assert.ok(z[4].endsWith('…'));
assert.equal(L.aufgabeKurz('a\n\n  b'), 'a b');
assert.ok(L.zusammenfassung(eingabe({ keepAlive: true, channel: 'c1', effort: 'low' }), opt).join('|').includes('keep_alive'));

// Fehlertexte: jeder Code des Servers (codex-astra 45376) hat einen eigenen Klartext; der Code steht immer dabei
const SERVER_CODES = ['ort_ungueltig', 'zielhost_widerspruch', 'unauthorized', 'nur_user_oder_koordinator', 'ausweis_ungueltig', 'project_fehlt', 'projekt_virtuell', 'spezialisten_container_aus', 'recht_fehlt', 'invalid_spawn_args', 'invalid_effort', 'runtime_unbekannt', 'cli_container_gemeinsam_aus', 'cli_katalog_aus', 'agy_modell_fehlt', 'agy_instanz_nicht_aktiv', 'kontingent_erreicht', 'runtime_daemon_nicht_angemeldet', 'identitaet_nicht_aktiv', 'container_spawn_fehler', 'container_spawn_fehlgeschlagen', 'name_ungueltig', 'agy_container_bindung_fehlt', 'agy_binary_fehlt', 'agy_anmeldung_fehlt', 'agy_anmeldepruefung_zeitlimit', 'agy_anmeldepruefung_ausgabe_zu_gross'];
for (const c of SERVER_CODES) {
  assert.notEqual(L.fehlerText(c), L.FEHLER_RUECKFALL, 'eigener Text fuer ' + c);
  assert.ok(L.fehlerZeile(c).endsWith('(' + c + ')'), 'Code in der Zeile: ' + c);
  assert.ok(L.FEHLER_CODES.includes(c));
}
assert.equal(L.fehlerText('constructor'), L.FEHLER_RUECKFALL, 'Prototyp-Namen sind keine Codes');
assert.equal(L.fehlerZeile('mein_neuer_code'), L.FEHLER_RUECKFALL + ' (mein_neuer_code)');
assert.equal(L.fehlerZeile('', 'Netzwerk weg'), L.FEHLER_RUECKFALL + ' (Netzwerk weg)');
assert.equal(L.fehlerZeile(''), L.FEHLER_RUECKFALL);

// Einbau (Quelltext)
const panel = quelle('components/RuntimeAgentenPanel.tsx');
const dialog = quelle('components/SpezialistStartenDialog.tsx');
const api = quelle('api/spezialist-starten.ts');
const css = quelle('runtime-agenten-panel.css');
// Einstieg in BEIDEN Darstellungen (neu = panel_neu AN, alt = AUS): je Einbau genau zwei Treffer.
const zaehle = re => (panel.match(re) ?? []).length;
assert.equal(zaehle(/\{einstiegSichtbar\(spawnOpt\) && <button[^\n]*Spezialist starten …<\/button>\}/g), 2, 'Knopf nur bei Schalter an, in neuer und alter Darstellung');
assert.equal(zaehle(/\{spawnDebug && <small className="rap-hinweis">\{spawnDebug\}<\/small>\}/g), 2, 'Debug-Zeile erklaert den ausgeschalteten Zustand, in beiden Darstellungen');
assert.equal(zaehle(/\{spawnDialog && spawnOpt && einstiegSichtbar\(spawnOpt\) && <div className="rap-overlay"><SpezialistStartenDialog /g), 2, 'Dialog nur bei Schalter an, im Overlay wie der ModellDialog, in beiden Darstellungen');
assert.match(panel, /useEffect\(\(\) => \{ if \(panelSichtbar\) void ladeSpawnOptionen\(\); \}/, 'Optionen laden, sobald das Panel in irgendeiner Darstellung sichtbar ist');
assert.ok(panel.indexOf('const neu = daten.panel_neu === true;') < panel.indexOf('const spawnDebug'), 'spawnDebug nach der Panel-Entscheidung');
assert.match(panel, /setSpawnOpt\(null\); setSpawnFehler\(null\); setSpawnDialog\(false\);/, 'Projektwechsel verwirft Optionen und Dialog');
assert.match(dialog, /role="dialog" aria-modal="true" aria-label="Spezialist starten"/);
assert.match(dialog, /ev\.key === 'Escape' && !laeuft/, 'Escape schliesst, nicht waehrend des Starts');
assert.match(dialog, /disabled=\{!m\.waehlbar\}>\{m\.label\}/, 'nicht bereite Modelle sichtbar, aber nicht waehlbar');
assert.match(dialog, /fehlerZeile\(err instanceof SpawnFehler \? err\.code : ''/, 'Fehler mit Servercode');
assert.match(dialog, /if \(aktiv\.current\) onGestartet\(antwort\)/, 'Antwort nach Unmount verwerfen');
assert.doesNotMatch(dialog + api, /hostname|cwd/, 'weder hostname noch cwd im Dialog oder Client');
assert.match(api, /'\/specialists\/spawn-optionen'/);
assert.match(api, /'\/specialists\/spawn', \{/);
assert.match(api, /typeof e === 'string' && e \? e : typeof objekt\?\.code/, 'Fehlercode aus error als String oder Objekt');
const block = css.slice(css.indexOf('/* P29-T3 Spezialist starten'));
assert.ok(block.length > 100, 'CSS-Block vorhanden');
assert.doesNotMatch(block, /#[0-9a-fA-F]{3,6}\b|rgb\(|rgba\(/, 'nur Theme-Variablen im neuen CSS (hell und dunkel)');
assert.match(block, /var\(--accent\)/);
assert.equal(quelle('components/Dashboard.tsx').includes('SpezialistStartenDialog'), false, 'tote Dashboard.tsx bleibt unberuehrt');

console.log('spezialist-starten-p29-t3: gruen.');
