/** API-Dialog Hinzufuegen-Liste (P30-T3 E): nur nicht angebundene Anbieter mit Eingabe in der Oberflaeche, erst nach geladenem Stand. node --experimental-strip-types packages/web-ui/tests/api-dialog-liste-p30-t3.test.mjs */
import assert from 'node:assert/strict';
import { hinzufuegenListe } from '../src/views/anbindungen/api-dialog-logik.ts';

const alle = ['deepseek-api', 'venice-api', 'openrouter-api', 'anthropic-api'].map((id) => ({ id }));
const ids = (r) => r.anbieter.map((a) => a.id);

// Beide ohne Schluessel: nur Anthropic und Venice, feste Reihenfolge; Env-Anbieter nie
let r = hinzufuegenListe(alle, { 'anthropic-api': false, 'venice-api': false });
assert.equal(r.status, 'bereit');
assert.deepEqual(ids(r), ['anthropic-api', 'venice-api']);

// Bereits angebundene verschwinden
assert.deepEqual(ids(hinzufuegenListe(alle, { 'anthropic-api': true, 'venice-api': false })), ['venice-api']);
r = hinzufuegenListe(alle, { 'anthropic-api': true, 'venice-api': true });
assert.equal(r.status, 'bereit');
assert.deepEqual(ids(r), []);

// Erst nach geladenem Stand: laedt -> leere Liste (kein Flackern)
r = hinzufuegenListe(alle, { 'anthropic-api': false, 'venice-api': 'laedt' });
assert.equal(r.status, 'laedt');
assert.deepEqual(ids(r), []);

// Ladefehler oder fehlender Stand: NUR der betroffene Anbieter bekommt einen Hinweis, der Rest bleibt waehlbar (N3)
r = hinzufuegenListe(alle, { 'anthropic-api': 'fehler', 'venice-api': false });
assert.equal(r.status, 'bereit');
assert.deepEqual(ids(r), ['venice-api']);
assert.deepEqual(r.fehler.map((a) => a.id), ['anthropic-api']);
r = hinzufuegenListe(alle, { 'venice-api': false });
assert.deepEqual(r.fehler.map((a) => a.id), ['anthropic-api']);
assert.deepEqual(ids(r), ['venice-api']);
r = hinzufuegenListe(alle, { 'anthropic-api': 'fehler', 'venice-api': 'laedt' });
assert.equal(r.status, 'laedt');
assert.deepEqual(ids(r), []);

// Nur Env-Anbieter in der Liste: nichts zum Hinzufuegen
assert.deepEqual(hinzufuegenListe([{ id: 'openrouter-api' }, { id: 'deepseek-api' }], {}), { status: 'bereit', anbieter: [], fehler: [] });
console.log('P30-T3 API-Dialog Hinzufuegen-Liste: ok');
