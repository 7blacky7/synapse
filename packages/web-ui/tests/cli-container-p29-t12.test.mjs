/**
 * P29-T12 (ahorn 63f57e86): Logik und Einbau der Zeile 'synapse-runtime-cli' im Dialog 'Container hinzufuegen'. Die Browserabnahme (hell/dunkel,
 * Seeds in synapse_test) macht ein Agent im KI-Browser.
 *   node --experimental-strip-types packages/web-ui/tests/cli-container-p29-t12.test.mjs
 * Herkunft: Muster spezialist-starten-p29-t3.test.mjs (Logik per strip-types, Einbau per Quelltext).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const L = await import(pathToFileURL(join(repo, 'packages/web-ui/src/views/anbindungen/cli-container-logik.ts')).href);
const quelle = (rel) => fs.readFileSync(join(repo, 'packages/web-ui/src', rel), 'utf8');

const antwort = (teil = {}) => ({
  success: true, name: L.CLI_CONTAINER_NAME, schalter: { an: true, quelle: 'global' },
  container: { status: 'not_created', grund: null },
  image: { name: 'synapse-agent-runtime:t1', zustand: 'vorhanden', grund: null },
  clis: [], agy: { bereit: null, grund: 'pruefung_beim_start', letzte_pruefung: null },
  zustand: 'nicht_angelegt', aktionen: { anlegen: true, starten: false, erneut_pruefen: true }, hinweis: null,
  debug: { container_quelle: 'docker', laufende_status_eintraege: 0 }, ...teil,
});
const stand = (a, fehler = null, laedt = false) => ({ antwort: a, fehler, laedt });

assert.equal(L.CLI_CONTAINER_NAME, 'synapse-runtime-cli');

// Zustaende: Text, genau eine Hauptaktion
let v = L.cliContainerAnsicht(stand(antwort()));
assert.deepEqual([v.sichtbar, v.zustandText, v.haupt, v.hauptText], [true, 'Nicht angelegt', 'anlegen', 'Container anlegen']);
v = L.cliContainerAnsicht(stand(antwort({ zustand: 'image_fehlt', image: { name: 'x:1', zustand: 'fehlt', grund: null }, aktionen: { anlegen: false, starten: false, erneut_pruefen: true } })));
assert.deepEqual([v.zustandText, v.haupt], ['Image fehlt', 'erneut'], 'kein Bauen, nur Erneut pruefen');
assert.match(v.text, /Deploy/);
assert.doesNotMatch(v.hauptText + v.text, /Bauen anstoßen|Image bauen/i, 'kein Bau-Knopf');
v = L.cliContainerAnsicht(stand(antwort({ zustand: 'status_unbekannt', image: { name: 'x:1', zustand: 'unbekannt', grund: 'docker_nicht_erreichbar' }, aktionen: { anlegen: false, starten: false, erneut_pruefen: true } })));
assert.deepEqual([v.zustandText, v.haupt], ['Status unbekannt', 'erneut']);
v = L.cliContainerAnsicht(stand(antwort({ zustand: 'gestoppt', aktionen: { anlegen: false, starten: true, erneut_pruefen: true } })));
assert.deepEqual([v.zustandText, v.haupt, v.hauptText], ['Gestoppt', 'starten', 'Container starten']);
v = L.cliContainerAnsicht(stand(antwort({ zustand: 'schalter_aus', schalter: { an: false, quelle: 'standard' }, aktionen: { anlegen: false, starten: false, erneut_pruefen: true } })));
assert.deepEqual([v.zustandText, v.haupt], ['Schalter AUS', null]);
assert.match(v.text, /cli_container_gemeinsam/);
v = L.cliContainerAnsicht(stand(antwort({ zustand: 'laeuft', aktionen: { anlegen: false, starten: false, erneut_pruefen: true } })));
assert.deepEqual([v.zustandText, v.haupt], ['Läuft', null]);
v = L.cliContainerAnsicht(stand(antwort({ zustand: 'bereit', aktionen: { anlegen: false, starten: false, erneut_pruefen: true } })));
assert.equal(v.ton, 'ok');
assert.equal(L.cliContainerAnsicht(stand(antwort({ zustand: 'etwas_neues' }))).zustandText, 'Status unbekannt', 'unbekannter Zustand = unbekannt, nie roh');

// Fehler: 401/403 stumm, sonst unbekannt mit Erneut pruefen, kein Projekt erklaert
assert.equal(L.cliContainerAnsicht(stand(null, { code: 'recht_fehlt', status: 403 })).sichtbar, false);
assert.equal(L.cliContainerAnsicht(stand(null, { code: 'unauthorized', status: 401 })).sichtbar, false);
v = L.cliContainerAnsicht(stand(null, { code: 'http_503', status: 503 }));
assert.deepEqual([v.sichtbar, v.zustandText, v.haupt], [true, 'Status unbekannt', 'erneut']);
assert.match(v.text, /http_503/);
assert.match(L.cliContainerAnsicht(stand(null, { code: 'kein_projekt', status: 0 })).text, /Projekt/);
v = L.cliContainerAnsicht(stand(null, null));
assert.deepEqual([v.sichtbar, v.zustandText, v.haupt], [true, 'Wird geprüft', null]);

// agy-Zeile (selbe Quelle wie Spezialist starten)
assert.equal(L.agyZeile({ bereit: true, grund: null, letzte_pruefung: null }), 'bereit');
assert.equal(L.agyZeile({ bereit: false, grund: 'agy_instanz_nicht_aktiv', letzte_pruefung: null }), 'nicht bereit: Antigravity ist für diesen Container nicht aktiviert');
assert.equal(L.agyZeile({ bereit: false, grund: 'seltsamer_code', letzte_pruefung: null }), 'nicht bereit: seltsamer_code');
assert.match(L.agyZeile({ bereit: null, grund: 'pruefung_beim_start', letzte_pruefung: { stand: 'anmeldepruefung_ok', zeit: '2026-12-14T05:00:00Z' } }), /wird beim Start geprüft \(letzte Prüfung .*anmeldepruefung_ok\)/);
assert.equal(L.agyZeile(null), 'unbekannt');

// Debug-Zeile
assert.match(L.debugText(stand(antwort())), /Container not_created \(Quelle docker\), Image vorhanden, Schalter cli_container_gemeinsam AN \(global\)/);
assert.match(L.debugText(stand(antwort({ schalter: { an: false, quelle: null } }))), /cli_container_gemeinsam AUS/);
assert.equal(L.debugText(stand(null, { code: 'recht_fehlt', status: 403 })), null, 'keine Rechte-Gruende nach aussen');
assert.match(L.debugText(stand(null, { code: 'netz', status: 0 })), /nicht lesbar \(netz\)/);

// Einbau (Quelltext)
const dialog = quelle('views/anbindungen/ContainerDialog.tsx');
const zeile = quelle('views/anbindungen/CliContainerZeile.tsx');
const api = quelle('api/anbindungen.ts');
const view = quelle('views/anbindungen/AnbindungenView.tsx');
const workspace = quelle('components/workspace/SynapseWorkspace.tsx');
assert.match(dialog, /\{!gruppen\.some\(\(g\) => g\.name === CLI_CONTAINER_NAME\) && <CliContainerZeile /, 'Zeile immer, wenn der Container nicht schon als Gruppe steht');
assert.match(dialog, /ladeCliContainerZustand\(project \?\? ''\)/, 'Zustand vom Server');
assert.match(dialog, /Das Image ist am Zielhost nicht bestätigt vorhanden/, 'Image wird vor dem Anlegen erneut geprueft');
assert.match(dialog, /await ladeCli\(\); onGeaendert/, 'nach jeder Aktion neu lesen');
assert.match(dialog, /g\.name === CLI_CONTAINER_NAME && cli\.antwort && /, 'agy-Zeile auch in der bestehenden Gruppe');
assert.doesNotMatch(dialog + zeile, /docker (pull|build)|baueImage|imageBauen/i, 'kein Pull, kein Build aus dem Dialog');
assert.match(zeile, /aria-controls="cd2-cli-container"/);
assert.match(zeile, /ev\.key|e\.key === 'Escape' && offen/, 'Escape schliesst');
assert.match(api, /'\/cli-container-zustand'/);
assert.match(api, /status: r\.status/, 'HTTP-Status fuer stummes 401/403');
assert.match(view, /AnbindungenView\(\{ project \}: \{ project\?: string \}\)/);
assert.match(view, /<ContainerDialog project=\{project\}/);
assert.match(workspace, /<AnbindungenView project=\{selectedProject\} \/>/);
console.log('cli-container-p29-t12: gruen.');
