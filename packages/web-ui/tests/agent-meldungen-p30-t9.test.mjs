/** P30-T9: reine Logik der Meldungsanzeige. node --experimental-strip-types packages/web-ui/tests/agent-meldungen-p30-t9.test.mjs */
import assert from 'node:assert/strict';
import { artText, fuerIdentitaet, markenText } from '../src/components/agent-meldungen-logik.ts';

const m = (id, art, identity_id) => ({ id, art, identity_id, project: 'p', agent_name: 'a', task_id: null, task_blockiert: false, anfrage: null, grund: 'g', quelle: 'x', zeit: '2026-12-11T00:00:00Z' });
const liste = [m('1', 'ablehnung', 'A'), m('2', 'stillstand', 'A'), m('3', 'ablehnung', 'B'), m('4', 'stau', null)];
assert.deepEqual(fuerIdentitaet(liste, 'A').map((x) => x.id), ['1', '2']);
assert.deepEqual(fuerIdentitaet(liste, null), []);
assert.equal(markenText([]), '');
assert.equal(markenText([liste[0]]), '1 Ablehnung');
assert.equal(markenText([liste[0], m('5', 'ablehnung', 'A')]), '2 Ablehnungen');
assert.equal(markenText([liste[0], liste[1]]), '2 Meldungen');
assert.equal(artText('stau'), 'Warteschlange');
console.log('P30-T9 UI-Logik: ok');
