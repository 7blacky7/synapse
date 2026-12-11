/** P29-T10 Nachtrag: Logik des Venice-Schluesselfelds. node --experimental-strip-types packages/web-ui/tests/venice-key-p29-t10.test.mjs */
import assert from 'node:assert/strict';
import { veniceKeyFormOk, veniceKeyStatusText, veniceKeyTestText } from '../src/views/anbindungen/venice-key-logik.ts';

assert.equal(veniceKeyFormOk('abcdefghijklmnop'), true);
assert.equal(veniceKeyFormOk('  abcdefghijklmnop \n'), true);
assert.equal(veniceKeyFormOk('zu-kurz'), false);
assert.equal(veniceKeyFormOk('mit leerzeichen drin 1234'), false);
assert.equal(veniceKeyFormOk(''), false);

assert.match(veniceKeyTestText({ ok: true, quelle: 'webui', http_status: 200, modelle: 12, gueltig: true }), /gilt · 12 Textmodelle/);
assert.match(veniceKeyTestText({ ok: true, quelle: 'env', http_status: 200, modelle: 3, gueltig: null }), /nicht eindeutig/);
assert.match(veniceKeyTestText({ ok: false, quelle: null, http_status: null, fehler: 'api_zugang_fehlt' }), /Kein Schl/);
assert.match(veniceKeyTestText({ ok: false, quelle: 'webui', http_status: 401, fehler: 'api_zugang_ungueltig' }), /lehnt den Schl.*HTTP 401/);
assert.match(veniceKeyTestText({ ok: false, quelle: 'env', http_status: null, fehler: 'anbieter_nicht_erreichbar', text: 'timeout' }), /nicht erreichbar: timeout/);
assert.match(veniceKeyTestText({ ok: false, quelle: 'env', http_status: 500, fehler: 'anbieter_fehler' }), /HTTP 500/);

const s = (o = {}) => ({ vorhanden: true, quelle: 'webui', letzte4: 'ab12', gesetzt_am: null, webui: { gespeichert: true, lesbar: true }, env: { vorhanden: false, name: null }, schalter: { aktiv: true }, tresor: { vorhanden: true }, fehler: null, debug: '', ...o });
assert.match(veniceKeyStatusText(s()), /hier hinterlegt · endet auf ab12/);
assert.match(veniceKeyStatusText(s({ quelle: 'env', env: { vorhanden: true, name: 'SYNAPSE_VENICE_API_KEY' } })), /Server-Umgebung \(SYNAPSE_VENICE_API_KEY\)/);
assert.match(veniceKeyStatusText(s({ vorhanden: false, quelle: null, letzte4: null, fehler: 'zeile_nicht_lesbar' })), /Kein Schl.*zeile nicht lesbar/);
console.log('P29-T10 Venice-Key UI-Logik: ok');
