/** Modellliste je Anbieter (Suche, Filter, mehr anzeigen, Markierungen). node --experimental-strip-types packages/web-ui/tests/modell-liste-p30-t3.test.mjs */
import assert from 'node:assert/strict';
import { MODELL_GRENZE, ausschnitt, brauchtSuche, filtereModelle, istNeu, istWeggefallen, preisFehlt, sichtbareFilter, weggefallenText, zaehleFilter, zaehlText } from '../src/views/anbindungen/modell-liste-logik.ts';

const m = (modell, o = {}) => ({ modell, name: modell.toUpperCase(), kontext: 1000, preis_ein: 1, preis_aus: 2, frei: false, quelle: 'standard', eintrag: null, waehlbar: true, grund_code: null, abhilfe: null, ...o });
const viele = Array.from({ length: 120 }, (_, i) => m('or-modell-' + i, i % 3 === 0 ? { frei: true } : {}));
viele.push(m('or-claude-neu', { neu: true }), m('or-alt', { anbieter_fehlt_seit: '2026-12-01T00:00:00Z' }), m('or-ohne-preis', { preis_ein: null, preis_aus: null }));
const an = (x) => x.frei;

// Schwelle fuer Suche/Filter
assert.equal(brauchtSuche(MODELL_GRENZE), false);
assert.equal(brauchtSuche(MODELL_GRENZE + 1), true);

// Suche: alle Woerter, Gross/Klein egal, Name oder Kennung
assert.equal(filtereModelle(viele, { q: 'CLAUDE', filter: 'alle', an }).length, 1);
assert.equal(filtereModelle(viele, { q: 'or modell 7', filter: 'alle', an }).length > 0, true);
assert.equal(filtereModelle(viele, { q: 'or xyz', filter: 'alle', an }).length, 0);
assert.equal(filtereModelle(viele, { q: 'modell-7', filter: 'alle', an }).length > 0, true);
assert.equal(filtereModelle(viele, { q: '  ', filter: 'alle', an }).length, viele.length);

// Filter
const z = zaehleFilter(viele, an);
assert.equal(z.alle, 123); assert.equal(z.frei, 40); assert.equal(z.gesperrt, 83); assert.equal(z.neu, 1); assert.equal(z.weggefallen, 1);
assert.equal(filtereModelle(viele, { q: '', filter: 'frei', an }).length, 40);
assert.equal(filtereModelle(viele, { q: '', filter: 'neu', an })[0].modell, 'or-claude-neu');
assert.equal(filtereModelle(viele, { q: '', filter: 'weggefallen', an })[0].modell, 'or-alt');
assert.equal(filtereModelle(viele, { q: 'modell-1', filter: 'frei', an }).every((x) => x.frei && x.modell.includes('modell-1')), true);

// Filterknoepfe: Neu/Weggefallen nur wenn es welche gibt
assert.deepEqual(sichtbareFilter({ alle: 5, frei: 1, gesperrt: 4, neu: 0, weggefallen: 0 }, 'alle'), ['alle', 'frei', 'gesperrt']);
assert.deepEqual(sichtbareFilter(z, 'alle'), ['alle', 'frei', 'gesperrt', 'neu', 'weggefallen']);
assert.deepEqual(sichtbareFilter({ alle: 5, frei: 1, gesperrt: 4, neu: 0, weggefallen: 0 }, 'neu'), ['alle', 'frei', 'gesperrt', 'neu']);

// Mehr anzeigen
const a = ausschnitt(viele, 20);
assert.equal(a.sichtbar.length, 20); assert.equal(a.rest, 103);
assert.equal(ausschnitt(viele, 500).rest, 0);
assert.equal(zaehlText(20, 123, 123), '20 von 123 Modellen');
assert.match(zaehlText(5, 9, 123), /5 von 9 Treffern \(123 Modelle\)/);

// Markierungen
assert.equal(istNeu(viele[120]), true); assert.equal(istNeu(viele[0]), false);
assert.equal(istWeggefallen(viele[121]), true);
assert.equal(preisFehlt(viele[122], 'api'), true);
assert.equal(preisFehlt(viele[122], 'cli'), false);
assert.equal(preisFehlt(viele[0], 'api'), false);
assert.match(weggefallenText(viele[121]), /nicht mehr gelistet seit .*Freigabe bleibt/);
console.log('P30-T3 Modellliste UI-Logik: ok');
