/** API-Dialog (Schalter anbindungen_container_ansicht): Reihenfolge, Kurzstatus, Statuszeilen ohne Variablennamen. node --experimental-strip-types packages/web-ui/tests/api-dialog-p30-t3.test.mjs */
import assert from 'node:assert/strict';
import { API_ANBIETER_INFO, schluesselKurzstatus, schluesselStatusZeile, schluesselWarnung, sortiereApiAnbieter } from '../src/views/anbindungen/api-dialog-logik.ts';

assert.deepEqual(sortiereApiAnbieter([{ id: 'deepseek-api' }, { id: 'venice-api' }, { id: 'xyz' }, { id: 'anthropic-api' }, { id: 'openrouter-api' }]).map((x) => x.id),
  ['anthropic-api', 'venice-api', 'openrouter-api', 'deepseek-api', 'xyz']);

const an = API_ANBIETER_INFO['anthropic-api'], vn = API_ANBIETER_INFO['venice-api'], orr = API_ANBIETER_INFO['openrouter-api'];
// Env-Anbieter sind als „aus Server-Umgebung“ markiert, ohne Schluessel als „Kein Schluessel“
assert.deepEqual(schluesselKurzstatus(orr, null, 'authenticated'), { text: 'Schlüssel aus Server-Umgebung', ton: 'ok' });
assert.deepEqual(schluesselKurzstatus(orr, null, 'not_authenticated'), { text: 'Kein Schlüssel', ton: 'warn' });
assert.equal(schluesselKurzstatus(an, { vorhanden: true, quelle: 'webui' }).text, 'Schlüssel hinterlegt');
assert.equal(schluesselKurzstatus(vn, { vorhanden: true, quelle: 'env' }).text, 'Schlüssel aus Server-Umgebung');
assert.equal(schluesselKurzstatus(an, { vorhanden: false, quelle: null }).ton, 'warn');

// Statuszeilen: nie ein Variablenname im Fliesstext
const stand = (o = {}) => ({ vorhanden: true, quelle: 'webui', letzte4: 'ab12', eingabeMoeglich: true, eingabeAus: false, tresorFehlt: false, gespeichert: true, ...o });
for (const z of [
  schluesselStatusZeile(orr, null, 'authenticated'), schluesselStatusZeile(orr, null, 'not_authenticated'),
  schluesselStatusZeile(an, stand()), schluesselStatusZeile(an, stand({ vorhanden: false, quelle: null, letzte4: null, gespeichert: false })),
  schluesselStatusZeile(vn, stand({ quelle: 'env', gespeichert: false })), schluesselStatusZeile(vn, null),
]) assert.doesNotMatch(z, /SYNAPSE_/);
assert.match(schluesselStatusZeile(an, stand()), /Hinterlegt in der Oberfläche · endet auf ab12/);
assert.match(schluesselStatusZeile(vn, stand({ quelle: 'env', gespeichert: false })), /Server-Umgebung/);
assert.match(schluesselStatusZeile(an, stand({ vorhanden: false, quelle: null, letzte4: null })), /Noch kein Schlüssel/);

// Warnung nur bei ausgeschalteter Eingabe oder fehlendem Tresor
assert.equal(schluesselWarnung(stand()), null);
assert.match(schluesselWarnung(stand({ eingabeAus: true, eingabeMoeglich: false })), /ausgeschaltet/);
assert.match(schluesselWarnung(stand({ tresorFehlt: true, eingabeMoeglich: false })), /Tresor/);
assert.equal(schluesselWarnung(null), null);
// Env-Namen stehen nur im Detail der Anbieter-Info
assert.match(orr.env, /^SYNAPSE_OPENROUTER_API_KEY$/);
console.log('P30-T3 API-Dialog UI-Logik: ok');
