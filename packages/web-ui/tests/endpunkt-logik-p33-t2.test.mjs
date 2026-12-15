/**
 * P33-T2: reine Logik des Abschnitts „Eigene Endpunkte“ (web-ui views/anbindungen/endpunkt-logik.ts).
 *   node packages/web-ui/tests/endpunkt-logik-p33-t2.test.mjs
 */
import assert from 'node:assert/strict';
import {dirname, resolve, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const L = await import(pathToFileURL(join(repo, 'packages/web-ui/src/views/anbindungen/endpunkt-logik.ts')).href);

const K = {
  kontext_tokens: {art: 'ganzzahl', standard: null, min: 512, max: 10000000, beschreibung: ''},
  temperatur: {art: 'zahl', standard: null, min: 0, max: 2, beschreibung: ''},
  werkzeuge: {art: 'bool', standard: true, beschreibung: ''},
  vergabe: {art: 'text', standard: 'parallel', werte: ['exklusiv', 'parallel'], beschreibung: ''},
};
const f = {...L.leeresFormular(), name: ' Mac ', basis_url: 'http://192.168.50.20:8094/v1'};
assert.equal(L.formularFehler(f, K), null, '1 gueltig (Name wird klein)');
assert.match(L.formularFehler({...f, name: 'mac pc'}, K), /Kurzname/, '2 Name');
assert.match(L.formularFehler({...f, basis_url: 'ftp://x'}, K), /Adresse/, '3 Adresse');
assert.match(L.formularFehler({...f, parameter: {kontext_tokens: '100'}}, K), /512 bis/, '4 Bereich');
assert.match(L.formularFehler({...f, parameter: {kontext_tokens: '1.5'}}, K), /ganze Zahl/, '5 Ganzzahl');
assert.equal(L.formularFehler({...f, parameter: {temperatur: '0,7'}}, K), null, '6 Komma');

const b = L.sendeKoerper({...f, parameter: {kontext_tokens: '32768', temperatur: '0,7', werkzeuge: 'false', vergabe: 'exklusiv', unbekannt: '1'}}, K);
assert.deepEqual(b.parameter, {kontext_tokens: 32768, temperatur: 0.7, werkzeuge: false, vergabe: 'exklusiv'}, '7 Parameter typisiert, Unbekanntes weg');
assert.equal(b.name, 'mac', '8 Name klein, getrimmt');
assert.equal('schluessel' in b, false, '9 leerer Schluessel = unveraendert');
assert.equal(L.sendeKoerper({...f, schluessel: ' sk-1 '}, K).schluessel, 'sk-1', '10 Schluessel setzen');
assert.equal(L.sendeKoerper({...f, schluessel: 'x', schluessel_entfernen: true}, K).schluessel, null, '11 entfernen = null');
assert.equal(b.anzeige_name, null, '12 leerer Anzeigename = null');

const e = {id: 'x', name: 'mac', anzeige_name: null, basis_url: 'http://a/v1', art: 'lan', typ: 'llm', herkunft: 'manuell', rechner: null, hat_schluessel: false, aktiv: true,
  parameter: {kontext_tokens: {wert: 65536, quelle: 'ausgelesen'}, max_parallel: {wert: 2, quelle: 'gesetzt'}, vision: {wert: false, quelle: 'standard'}},
  letzter_test: {ok: true, chat_ms: 120, modelle: [{id: 'Qwen/Qwen4', kontext: 65536}, {id: 'b', kontext: null}]}, modelle: [{alias: 'ep-mac-qwen4', modell: 'Qwen/Qwen4', kontext: 65536, aktiv: true}]};
assert.deepEqual(L.formularAus(e).parameter, {max_parallel: '2'}, '13 nur gesetzte Werte ins Feld');
assert.equal(L.platzhalter(e.parameter.kontext_tokens), '65536 · ausgelesen', '14 Platzhalter mit Quelle');
assert.equal(L.platzhalter(e.parameter.vision), 'nein · Standard', '15 Platzhalter bool');
assert.equal(L.platzhalter(undefined), 'leer (Gegenseite entscheidet)', '16 leer');
assert.deepEqual(L.testText(e.letzter_test), {ton: 'ok', text: 'Erreichbar · 2 Modelle · Antwort in 120 ms'}, '17 Testtext ok');
assert.deepEqual(L.testText({ok: false, fehler: 'HTTP 401'}), {ton: 'fehler', text: 'Fehler: HTTP 401'}, '18 Testtext Fehler');
assert.equal(L.testText(null).ton, 'aus', '19 nie getestet');
assert.deepEqual(L.testModelle(e).map((m) => m.uebernommen), [true, false], '20 uebernommen markiert');
assert.equal(L.fehlerText(new Error('endpunkt_doppelt')), 'Kurzname oder Adresse ist schon eingetragen.', '21 Fehlertext');
assert.equal(L.fehlerText(new Error('HTTP 500')), 'HTTP 500', '22 Unbekanntes bleibt');
console.log('OK endpunkt-logik-p33-t2');
