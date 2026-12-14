/**
 * Fix Stop 14.12.2026 (User-Befund koordinator-test-t107): Stop waehrend eines langen Werkzeugs beendet den Turn sofort.
 * Ohne Netz/DB. Nach Build von core: node --test packages/core/tests/api-schleife-stop-werkzeug.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fuehreNachrichtAus, WERKZEUG_ABGEBROCHEN_TEXT } from '../dist/services/api-agent-schleife.js';

function aufbau(werkzeugMs) {
  const verlauf = { liste: [], nachrichten() { return this.liste; }, async fuegeHinzu(n) { this.liste.push(n); }, async vermerkeAufruf() {} };
  const adapter = { name: 't', rufe: async () => ({ inhalt: [{ typ: 'werkzeug_aufruf', id: 'a1', name: 'shell', eingabe: {} }], stop: 'werkzeug', nutzung: null }) };
  let gesehenesSignal = null;
  const ausfuehrer = { rufe: (_n, _e, opt) => { gesehenesSignal = opt?.signal ?? null; return new Promise(res => setTimeout(() => res({ inhalt: [{ typ: 'text', text: 'ok' }], fehler: false }), werkzeugMs)); } };
  return { verlauf, adapter, ausfuehrer, signal: () => gesehenesSignal };
}
const grenzen = { toolrunden_max: 5, laufzeit_ms: 600_000 };

test('Stop waehrend Werkzeug: Turn endet sofort mit abgebrochen, tool_result vorhanden', async () => {
  const a = aufbau(10_000);
  const ac = new AbortController();
  const t0 = Date.now();
  setTimeout(() => ac.abort(), 50);
  const r = await fuehreNachrichtAus({ adapter: a.adapter, werkzeuge: [], ausfuehrer: a.ausfuehrer, verlauf: a.verlauf, system: '', max_tokens: 100, grenzen, signal: ac.signal });
  assert.equal(r.ende, 'abgebrochen');
  assert.ok(Date.now() - t0 < 2_000, 'nicht auf das Werkzeug gewartet');
  const letzte = a.verlauf.liste.at(-1);
  assert.equal(letzte.rolle, 'user');
  assert.equal(letzte.inhalt[0].aufruf_id, 'a1');
  assert.equal(letzte.inhalt[0].fehler, true);
  assert.equal(letzte.inhalt[0].inhalt[0].text, WERKZEUG_ABGEBROCHEN_TEXT);
  assert.equal(a.signal(), ac.signal, 'signal an den Ausfuehrer durchgereicht');
});

test('ohne Stop: Werkzeugergebnis normal im Verlauf', async () => {
  const a = aufbau(5);
  let n = 0;
  a.adapter.rufe = async () => (++n === 1 ? { inhalt: [{ typ: 'werkzeug_aufruf', id: 'a1', name: 'shell', eingabe: {} }], stop: 'werkzeug' } : { inhalt: [{ typ: 'text', text: 'fertig' }], stop: 'ende' });
  const r = await fuehreNachrichtAus({ adapter: a.adapter, werkzeuge: [], ausfuehrer: a.ausfuehrer, verlauf: a.verlauf, system: '', max_tokens: 100, grenzen, signal: new AbortController().signal });
  assert.equal(r.ende, 'fertig');
  assert.equal(a.verlauf.liste.find(m => m.rolle === 'user').inhalt[0].inhalt[0].text, 'ok');
});
