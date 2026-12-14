/**
 * Aufpasser 14.12.2026: Kontextgrenze greift je Werkzeugrunde, nicht erst nach dem Turn.
 * Ohne Netz/DB. Nach Build von core: node --test packages/core/tests/api-schleife-aufpasser.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fuehreNachrichtAus } from '../dist/services/api-agent-schleife.js';

function lauf(kontextJeRunde, grenze) {
  const verlauf = { liste: [], nachrichten() { return this.liste; }, async fuegeHinzu(n) { this.liste.push(n); }, async vermerkeAufruf() {} };
  let n = 0;
  const adapter = { name: 't', rufe: async () => { n += 1; return { inhalt: [{ typ: 'werkzeug_aufruf', id: 'a' + n, name: 'x', eingabe: {} }], stop: 'werkzeug', nutzung: { input: kontextJeRunde * n, output: 1, cache_read: 0, cache_creation: 0 } }; } };
  const ausfuehrer = { rufe: async () => ({ inhalt: [{ typ: 'text', text: 'ok' }], fehler: false }) };
  const grenzen = { toolrunden_max: 50, laufzeit_ms: 600_000, ...(grenze ? { kontext_tokens_max: grenze } : {}) };
  return fuehreNachrichtAus({ adapter, werkzeuge: [], ausfuehrer, verlauf, system: '', max_tokens: 100, grenzen }).then(r => ({ r, verlauf, n }));
}

test('Grenze je Runde: Turn endet bei Erreichen mit grenze_kontext, Verlauf gueltig', async () => {
  const { r, verlauf, n } = await lauf(10_000, 40_000);
  assert.equal(r.ende, 'grenze_kontext');
  assert.equal(r.runden, 4);
  assert.equal(n, 4);
  assert.equal(verlauf.liste.at(-1).rolle, 'user');
  assert.match(r.meldung, /Kontextgrenze erreicht \(40000 Tokens\)/);
});

test('grosser Startkontext: keine Grenze vor mehr als 6 Nachrichten', async () => {
  const { r } = await lauf(100_000, 40_000);
  // Runde 1: 2 Nachrichten (assistant+user) -> nicht pruefen; Runde 2: 4; Runde 3: 6; Runde 4: 8 -> greift
  assert.equal(r.ende, 'grenze_kontext');
  assert.equal(r.runden, 4);
});

test('ohne Grenze: Bestand (Toolrunden-Grenze)', async () => {
  const { r } = await lauf(10_000, undefined);
  assert.equal(r.ende, 'grenze_toolrunden');
  assert.equal(r.runden, 50);
});
