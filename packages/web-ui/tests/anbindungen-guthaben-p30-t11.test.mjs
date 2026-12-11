/** P30-T11: Guthaben-Zeile der Seite Anbindungen. node --experimental-strip-types packages/web-ui/tests/anbindungen-guthaben-p30-t11.test.mjs */
import assert from 'node:assert/strict';
import { guthabenText, schwelleEingabe } from '../src/views/anbindungen/anbindungen-logik.ts';

const z = (anbieter, o = {}) => ({ anbieter, status: 'ok', fehler: null, neu: [], fehlen: [], guthaben_usd: null, hinweis: null, ...o });
const a = (anbieter, schwelle = 5) => ({ schalter: { aktiv: true }, zeitpunkt: '2026-12-11T10:00:00Z', naechster_ab: null, preise_fehler: null, aenderungen: [], guthaben_schwelle_usd: schwelle, anbieter });

assert.equal(guthabenText(null, 'openrouter-api'), null);
assert.equal(guthabenText({ ...a([]), zeitpunkt: null }, 'openrouter-api'), null);
assert.match(guthabenText(a([z('deepseek-api', { guthaben_usd: 50 })]), 'deepseek-api').text, /Guthaben beim Anbieter/);
assert.equal(guthabenText(a([z('deepseek-api', { guthaben_usd: 50 })]), 'deepseek-api').warnung, false);
const niedrig = guthabenText(a([z('openrouter-api', { guthaben_usd: 2.5, hinweis: 'Schlüssel-Limit: noch 1 $ von 10 $' })]), 'openrouter-api');
assert.equal(niedrig.warnung, true);
assert.match(niedrig.text, /unter der Warnschwelle/);
assert.match(niedrig.text, /Schlüssel-Limit/);
assert.equal(guthabenText(a([z('openrouter-api', { guthaben_usd: 2.5 })], 0), 'openrouter-api').warnung, false);
assert.match(guthabenText(a([z('anthropic-api')]), 'anthropic-api').text, /siehe Konsole/);
assert.match(guthabenText(a([z('deepseek-api', { status: 'ohne_zugang' })]), 'deepseek-api').text, /kein Schl/);
assert.equal(guthabenText(a([z('deepseek-api', { status: 'fehler', fehler: 'http_500' })]), 'deepseek-api'), null);
assert.equal(schwelleEingabe('10'), 10);
assert.equal(schwelleEingabe(' 0 '), 0);
assert.equal(schwelleEingabe('1,5'), undefined);
assert.equal(schwelleEingabe('-1'), undefined);
assert.equal(schwelleEingabe(''), undefined);
assert.equal(schwelleEingabe('100001'), undefined);
console.log('P30-T11 UI-Logik: ok');
