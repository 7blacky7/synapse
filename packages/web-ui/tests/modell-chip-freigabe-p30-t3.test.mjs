/** Modell-Chip im Hauptagent-Chat: nur freigeschaltete Modelle. node --experimental-strip-types packages/web-ui/tests/modell-chip-freigabe-p30-t3.test.mjs */
import assert from 'node:assert/strict';
import { apiFreigeschaltet, apiMenueHinweis, apiModelleSichtbar, cliGesperrt } from '../src/components/api-laufwahl-logik.ts';

const m = (alias, anbieter) => ({ alias, anbieter, anbieter_modell: alias, context_window: 1000, eingabe: 1, ausgabe: 2, cache_lesen: null });
const viele = [m('api-haiku', 'anthropic-api'), m('vn-uncensored', 'venice-api'), m('vn-glm-5', 'venice-api'), ...Array.from({ length: 300 }, (_, i) => m('or-m' + i, 'openrouter-api'))];
const stand = (erlaubt, extra = {}) => ({ schalter: { aktiv: true, quelle: 'x' }, identity: null, wahl: null, modelle: viele, budget: { rest_usd: 5, erlaubte_modelle: erlaubt }, ...extra });
const ids = (l) => l.map((x) => x.alias);

// Nur freigeschaltete erscheinen, nicht freigeschaltete gar nicht (auch nicht ausgegraut)
const s = stand(['api-haiku', 'vn-uncensored', 'or-m7']);
assert.deepEqual(ids(apiModelleSichtbar(s, 'venice-api', null)), ['vn-uncensored']);
assert.deepEqual(ids(apiModelleSichtbar(s, 'openrouter-api', null)), ['or-m7']);
assert.deepEqual(ids(apiModelleSichtbar(s, 'anthropic-api', null)), ['api-haiku']);

// Anbieter ohne freigeschaltetes Modell: leere Liste, der Abschnitt entfaellt
assert.deepEqual(apiModelleSichtbar(stand(['api-haiku']), 'openrouter-api', null), []);
assert.deepEqual(apiModelleSichtbar(stand([]), 'venice-api', null), []);

// Das laufende Modell bleibt sichtbar, auch wenn es nicht (mehr) freigeschaltet ist
assert.deepEqual(ids(apiModelleSichtbar(stand([]), 'venice-api', { modell: 'vn-glm-5', anbieter: 'venice-api' })), ['vn-glm-5']);
assert.deepEqual(apiModelleSichtbar(stand([]), 'openrouter-api', { modell: 'vn-glm-5', anbieter: 'venice-api' }), []);

// Ohne Budget-Stand ist die Freigabe unbekannt: nichts ausblenden
assert.equal(apiModelleSichtbar(stand([], { budget: null }), 'openrouter-api', null).length, 300);
assert.equal(apiFreigeschaltet(stand(['x'], { budget: undefined }), m('y', 'venice-api')), true);

// CLI: account-weit gesperrte Modelle sind gesperrt (die Chip-Zeile blendet sie aus, ausser sie laufen)
const a = { schalter: { aktiv: true }, freigaben: [{ anbieter: 'codex', modell: 'codex/gpt-x', frei: false }, { anbieter: 'claude', modell: '*', frei: false }] };
assert.equal(cliGesperrt(a, 'codex', 'gpt-x'), true);
assert.equal(cliGesperrt(a, 'codex', 'gpt-y'), false);
assert.equal(cliGesperrt(a, 'claude', 'opus'), true);
assert.equal(cliGesperrt({ schalter: { aktiv: false }, freigaben: a.freigaben }, 'codex', 'gpt-x'), false);
// N1: Fusshinweis nur ueber sichtbare Modelle (hunderte gesperrte, ausgeblendete Modelle loesen ihn nicht aus)
const zugang = { 'anthropic-api': { vorhanden: true, quelle: 'env', schalter_aktiv: true }, 'venice-api': { vorhanden: true, quelle: 'env', schalter_aktiv: true }, 'openrouter-api': { vorhanden: true, quelle: 'env', schalter_aktiv: true } };
assert.equal(apiMenueHinweis(stand(['api-haiku'], { anbieter: zugang })), null);
assert.equal(apiMenueHinweis(stand(['api-haiku'], { anbieter: { ...zugang, 'anthropic-api': { vorhanden: false, quelle: null } } })), 'ausgegraut');
assert.equal(apiMenueHinweis(stand([], { anbieter: zugang })), 'keine_freigabe');
// laufendes, nicht freigeschaltetes Modell bleibt im Menue sichtbar, loest aber keinen Ausgegraut-Hinweis aus: ohne freigeschaltetes Modell gilt 'keine_freigabe'
assert.equal(apiMenueHinweis(stand([], { anbieter: zugang })), 'keine_freigabe');
assert.deepEqual(ids(apiModelleSichtbar(stand([], { anbieter: zugang }), 'venice-api', { modell: 'vn-glm-5', anbieter: 'venice-api' })), ['vn-glm-5']);
assert.equal(apiMenueHinweis(stand(['api-haiku'], { anbieter: zugang, modelle: [] })), null);
console.log('P30-T3 Modell-Chip Freigabe: ok');
