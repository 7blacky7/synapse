import assert from 'node:assert/strict';
import { test } from 'node:test';
import { berechneContainerKontext } from '../dist/token-stand.js';

const turn = (usage, fenster) => JSON.stringify({ message: { usage }, modell_kontextfenster: fenster });

test('P35-T37: Claude zählt Cache und nur den letzten Turn mit registriertem Kontextfenster', () => {
  const zeilen = [turn({input_tokens: 2000, output_tokens: 4000}),
    turn({input_tokens: 200, cache_read_input_tokens: 350000, cache_creation_input_tokens: 5000, output_tokens: 411})];
  assert.deepEqual(berechneContainerKontext(zeilen, 'anthropic', 1_000_000),
    { input: 355200, output: 411, fenster: 1_000_000 });
  assert.equal(berechneContainerKontext(zeilen, 'anthropic', null), null);
});

test('P35-T37: Codex verwendet gemessenes Fenster und verwirft bloße Turn-Abrechnung', () => {
  const abgerechnet = turn({input_tokens: 600, output_tokens: 80});
  const gemessen = turn({input_tokens: 20000, cache_read_input_tokens: 30000, output_tokens: 100}, 272000);
  assert.deepEqual(berechneContainerKontext([abgerechnet, gemessen], 'openai', 128000),
    { input: 50000, output: 100, fenster: 272000 });
  assert.equal(berechneContainerKontext([gemessen, abgerechnet], 'openai', 128000), null);
});

test('P35-T37: agy-Zeichenschätzung ist kein Kontextmesswert', () => {
  assert.equal(berechneContainerKontext([turn({input_tokens: 37, output_tokens: 27})], 'antigravity', 1000000), null);
});
