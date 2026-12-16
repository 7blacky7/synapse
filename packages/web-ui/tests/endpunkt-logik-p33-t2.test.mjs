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
// User 16.12.: Listen/JSON, gemeldete Parameter, Regeln je Modell
const K2 = {...K, stop: {art: 'liste', standard: null, max: 8, anfrage: 'stop', beschreibung: ''}, anfrage_felder: {art: 'objekt', standard: null, beschreibung: ''},
  top_p: {art: 'zahl', standard: null, min: 0, max: 1, anfrage: 'top_p', beschreibung: ''}, aufwand: {art: 'text', standard: null, werte: ['low', 'medium', 'high'], anfrage: 'reasoning_effort', beschreibung: ''}};
const b2 = L.sendeKoerper({...f, parameter: {stop: 'A\n\nB', anfrage_felder: '{"moo": 1}'}}, K2);
assert.deepEqual(b2.parameter, {stop: ['A', 'B'], anfrage_felder: {moo: 1}}, '23 Liste und JSON');
assert.match(L.formularFehler({...f, parameter: {anfrage_felder: '{kaputt'}}, K2), /kein gültiges JSON/, '24 JSON kaputt');
assert.match(L.formularFehler({...f, parameter: {anfrage_felder: '[1]'}}, K2), /JSON-Objekt/, '25 kein Objekt');
const e2 = {...e, parameter: {stop: {wert: ['X', 'Y'], quelle: 'gesetzt'}, anfrage_felder: {wert: {a: 1}, quelle: 'gesetzt'}},
  letzter_test: {ok: true, modelle: [{id: 'a', kontext: null, parameter: ['temperature', 'moo_kreativ']}, {id: 'b', kontext: null, parameter: ['stop']}, {id: 'c', kontext: null}]}};
assert.deepEqual(L.formularAus(e2, K2).parameter, {stop: 'X\nY', anfrage_felder: '{\n  "a": 1\n}'}, '26 Liste/Objekt zurueck ins Feld');
assert.deepEqual(L.gemeldeteParameter(e2), ['moo_kreativ', 'stop', 'temperature'], '27 gemeldet vereinigt');
assert.equal(L.gemeldeteParameter(e), null, '28 nichts gemeldet = null');
assert.equal(L.reglerFrei(K2.top_p, ['temperature']), false, '29 nicht gemeldet = gesperrt');
assert.equal(L.reglerFrei(K2.top_p, null), true, '30 ohne Meldung frei');
assert.equal(L.reglerFrei(K.kontext_tokens, ['x']), true, '31 Nicht-Sampling immer frei');
assert.deepEqual(L.weitereGemeldete(L.gemeldeteParameter(e2), K2), ['moo_kreativ', 'temperature'], '32 ohne eigenen Regler (K2 kennt temperature nicht)');
let r = L.setzeRegel('', 'a', {max_parallel: 1});
assert.deepEqual(JSON.parse(r), {a: {max_parallel: 1}}, '33 Regel setzen');
r = L.setzeRegel(r, 'a', {sperrt: ['b']});
assert.deepEqual(L.regelnAus(r), {a: {max_parallel: 1, sperrt: ['b']}}, '34 Regel ergaenzen');
assert.equal(L.regelText(L.regelnAus(r).a), 'nur einmal · sperrt 1', '35 Regeltext');
r = L.setzeRegel(r, 'a', {max_parallel: undefined, sperrt: []});
assert.equal(r, '', '36 leere Regel faellt weg');
assert.equal(L.regelText({max_parallel: 0}), 'gesperrt', '37 0 = gesperrt');
assert.deepEqual(L.regelnAus('{kaputt'), {}, '38 Unlesbares = leer');
// Schritt 5: Verteilung/Last
const J = Date.parse('2026-12-16T12:00:00Z');
assert.equal(L.zuletztText(null, J), 'nie genutzt', '39 nie');
assert.equal(L.zuletztText('2026-12-16T11:59:30Z', J), 'gerade eben', '40 gerade');
assert.equal(L.zuletztText('2026-12-16T11:55:00Z', J), 'vor 5 Min.', '41 Minuten');
assert.equal(L.zuletztText('2026-12-16T09:00:00Z', J), 'vor 3 Std.', '42 Stunden');
assert.equal(L.zuletztText('2026-12-15T12:00:00Z', J), 'vor 1 Tag', '43 ein Tag');
assert.equal(L.lastText(undefined), 'noch keine Last', '44 keine Last');
assert.equal(L.lastText({project: 'p', aufrufe: 12, fehler: 1, tokens_ein: 3000, tokens_aus: 400, dauer_ms: 5040, letzte_am: null}), '12 Aufrufe · 1 Fehler · 3.400 Tokens · Ø 420 ms', '45 Lastzeile');
assert.equal(L.lastText({project: 'p', aufrufe: 1, fehler: 0, tokens_ein: 0, tokens_aus: 0, dauer_ms: 90, letzte_am: null}), '1 Aufruf · Ø 90 ms', '46 ein Aufruf ohne Tokens');
const v = {id: 'x', name: 'a', eigen: true, variablen: {}, projekte: [{project: 'moo', freigegeben_am: '', gesetzt_von: 'user'}, {project: 'synapse', freigegeben_am: '', gesetzt_von: 'koordinator:1'}], last: [], letzte_nutzung: null, laeuft_gerade: 0};
assert.equal(L.verteilungKurz(v), 'in 2 Projekten · nie genutzt', '47 Kurzzeile');
assert.equal(L.verteilungKurz({...v, projekte: []}), 'in keinem Projekt · nie genutzt', '48 kein Projekt');
assert.deepEqual(L.freieProjekte(v, ['tv-remote', 'moo', 'synapse', 'coedit-test']), ['coedit-test', 'tv-remote'], '49 freie Projekte sortiert');
console.log('OK endpunkt-logik-p33-t2');
