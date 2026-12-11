/** P30-T8: reine Logik des Tabs Auto-Router. node --experimental-strip-types packages/web-ui/tests/auto-router-p30-t8.test.mjs */
import assert from 'node:assert/strict';
import { preisText, routerFehler, sperrText, verschiebe, waehlbareModelle } from '../src/components/auto-router-logik.ts';

assert.deepEqual(verschiebe(['a', 'b', 'c'], 2, -1), ['a', 'c', 'b']);
assert.deepEqual(verschiebe(['a', 'b'], 0, -1), ['a', 'b']);
const anbieter = [{ id: 'codex', modelle: [
  { modell: 'codex/x', name: 'x', frei: true, preis_ein: null, preis_aus: null },
  { modell: 'codex/y', name: 'y', frei: false, preis_ein: null, preis_aus: null },
  { modell: 'codex/z', name: 'z', frei: true, preis_ein: null, preis_aus: null },
] }];
assert.deepEqual(waehlbareModelle(anbieter, [{ anbieter: 'codex', modell: 'codex/z' }]).map((m) => m.modell), ['codex/x']);
assert.equal(preisText({ anbieter: 'claude' }), 'im Abo');
assert.equal(preisText({ anbieter: 'deepseek-api', preis_ein: 0.27, preis_aus: 1.1 }), '$0,27 / $1,1 je 1 Mio.');
assert.equal(preisText({ anbieter: 'openrouter-api', preis_ein: null, preis_aus: null }), 'Preis unbekannt');
assert.equal(sperrText(null), null);
assert.equal(sperrText('kontingent'), 'Kontingent verbraucht');
assert.equal(routerFehler('unbekannt', 'HTTP 500'), 'HTTP 500');
console.log('P30-T8 UI-Logik: ok');
