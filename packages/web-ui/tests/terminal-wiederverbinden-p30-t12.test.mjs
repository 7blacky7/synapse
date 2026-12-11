/** P30-T12: Entscheidung der Terminal-Wiederverbindung. node --experimental-strip-types packages/web-ui/tests/terminal-wiederverbinden-p30-t12.test.mjs */
import assert from 'node:assert/strict';
import { MAX_NEUVERBINDUNGEN, planeWiederverbindung, sitzungFehlt, STABIL_NACH_MS } from '../src/components/terminal-wiederverbinden.ts';

const jetzt = 1_000_000;
assert.deepEqual(planeWiederverbindung({ versuche: 0, verbundenSeit: null, jetzt }), { aktion: 'neu', versuch: 1, wartenMs: 1000 });
assert.deepEqual(planeWiederverbindung({ versuche: 1, verbundenSeit: jetzt - 1000, jetzt }), { aktion: 'neu', versuch: 2, wartenMs: 2000 });
assert.deepEqual(planeWiederverbindung({ versuche: MAX_NEUVERBINDUNGEN, verbundenSeit: jetzt - 1000, jetzt }), { aktion: 'aufgeben', versuche: MAX_NEUVERBINDUNGEN });
// eine stabil stehende Verbindung setzt die Versuche zurueck
assert.deepEqual(planeWiederverbindung({ versuche: MAX_NEUVERBINDUNGEN, verbundenSeit: jetzt - STABIL_NACH_MS - 1, jetzt }), { aktion: 'neu', versuch: 1, wartenMs: 1000 });
assert.equal(sitzungFehlt('Terminal-Sitzung nicht gefunden'), true);
assert.equal(sitzungFehlt('HTTP 500'), false);
console.log('P30-T12 Terminal-Logik: ok');
