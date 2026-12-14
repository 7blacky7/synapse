/**
 * P22-T367 (b)/(c): Entscheidung nach einem gescheiterten Zustell-Versuch (bewerteZustellFehler), rein, ohne Datenbank und Netz.
 *   F1 (b) daemon_auftrag_startidentitaet_falsch (Jobmeldung oder Grund) -> sofort fehler, Grund pc_daemon_ohne_wrapper, kein Retry.
 *   F2 (c) beschaeftigt zaehlt nicht: versuche bleibt, fester Takt, auch nach 200 Wiederholungen nie 'fehler'.
 *   F3 (c) beschaeftigt aelter als 24 h -> fehler beschaeftigt_zu_lange; Altersgrenze exakt.
 *   F4 alles andere unveraendert: versuche+1, Backoff min(60 s, 2 s * 2^min(versuche,5)), 50. Versuch endgueltig; nicht_verbunden zaehlt weiter.
 * Herkunft: Befund 45c236de (claude-deploy), Analyse ecd2f366; Muster hauptagent-zustellung (MAX_VERSUCHE 50).
 * AUFRUF: pnpm --filter @synapse/core build && node --test packages/core/tests/zustellung-fehler-p22-t367.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

process.env.DATABASE_URL = 'postgresql://niemand:nichts@127.0.0.1:9/keine';
process.env.SYNAPSE_SKIP_EMBEDDINGS = '1';

const hier = dirname(fileURLToPath(import.meta.url));
const Z = await import(pathToFileURL(join(hier, '..', 'dist', 'services', 'hauptagent-zustellung.js')).href);
const B = Z.bewerteZustellFehler;
const JETZT = Date.parse('2026-12-14T12:00:00Z');
const vor = (ms) => new Date(JETZT - ms);

test('F1 (b) PC-Daemon ohne Wrapper: sofort fehler, klarer Grund, kein Retry', () => {
  for (const a of [{ grund: 'failed', meldung: 'daemon_auftrag_startidentitaet_falsch' }, { grund: 'daemon_auftrag_startidentitaet_falsch', meldung: null }, { grund: 'failed', meldung: 'Fehler: daemon_auftrag_startidentitaet_falsch (x)' }]) {
    const r = B({ ...a, versuche: 0, erstellt_am: vor(1000), jetzt: JETZT });
    assert.deepEqual(r, { grund: 'pc_daemon_ohne_wrapper', versuche: 1, endgueltig: true, wartet_ms: 0 }, JSON.stringify(a));
  }
  assert.equal(B({ grund: 'failed', meldung: 'etwas anderes', versuche: 0, jetzt: JETZT }).endgueltig, false, 'andere Jobfehler bleiben Retry');
});

test('F2 (c) beschaeftigt ist kein Fehlversuch', () => {
  let versuche = 0;
  for (let i = 0; i < 200; i++) {
    const r = B({ grund: 'beschaeftigt', versuche, erstellt_am: vor(60_000), jetzt: JETZT });
    assert.equal(r.endgueltig, false);
    assert.equal(r.versuche, versuche, 'versuche waechst nicht');
    assert.equal(r.wartet_ms, Z.BESCHAEFTIGT_WARTE_MS);
    assert.equal(r.grund, 'beschaeftigt');
    versuche = r.versuche;
  }
  assert.equal(versuche, 0);
  assert.equal(B({ grund: 'beschaeftigt', versuche: 49, erstellt_am: vor(1000), jetzt: JETZT }).endgueltig, false, 'auch bei versuche 49 kein Ende durch beschaeftigt');
  assert.ok(Z.BESCHAEFTIGT_WARTE_MS >= 10_000 && Z.BESCHAEFTIGT_WARTE_MS <= 30_000, 'fester Takt 10 bis 30 s');
});

test('F2b (c) Backoff 15 s bis 5 min nach Alter (A2 ahorn)', () => {
  const w = (alterMs) => B({ grund: 'beschaeftigt', versuche: 0, erstellt_am: vor(alterMs), jetzt: JETZT }).wartet_ms;
  assert.deepEqual([w(0), w(60_000), w(120_000), w(600_000), w(1_200_000), w(3_600_000), w(23 * 3_600_000)], [15_000, 15_000, 30_000, 150_000, 300_000, 300_000, 300_000]);
  assert.equal(B({ grund: 'beschaeftigt', versuche: 0, erstellt_am: null, jetzt: JETZT }).wartet_ms, 15_000, 'ohne Alter der Mindesttakt');
  assert.equal(Z.BESCHAEFTIGT_WARTE_MAX_MS, 300_000);
  let t = 0, n = 0;
  while (t < 24 * 3_600_000) { n++; t += w(t); }
  assert.ok(n < 400, 'Jobs je Zustellung in 24 h: ' + n + ' (statt ca. 5760 bei festem 15-s-Takt)');
});

test('F5 Jobfehler steht in error ODER message (specialist_exception + message)', () => {
  assert.equal(B({ grund: 'failed', meldung: ['specialist_exception', 'daemon_auftrag_startidentitaet_falsch'].join(' '), versuche: 2, jetzt: JETZT }).grund, 'pc_daemon_ohne_wrapper');
});

test('F3 (c) Obergrenze nach Alter', () => {
  const grenze = Z.BESCHAEFTIGT_MAX_ALTER_MS;
  assert.equal(grenze, 24 * 3600 * 1000);
  assert.equal(B({ grund: 'beschaeftigt', versuche: 3, erstellt_am: vor(grenze), jetzt: JETZT }).endgueltig, false, 'genau 24 h noch nicht');
  const r = B({ grund: 'beschaeftigt', versuche: 3, erstellt_am: vor(grenze + 1), jetzt: JETZT });
  assert.deepEqual(r, { grund: 'beschaeftigt_zu_lange', versuche: 4, endgueltig: true, wartet_ms: 0 });
  assert.equal(B({ grund: 'beschaeftigt', versuche: 3, erstellt_am: null, jetzt: JETZT }).endgueltig, false, 'ohne Alter nie endgueltig');
  assert.equal(B({ grund: 'beschaeftigt', versuche: 3, erstellt_am: 'kein-datum', jetzt: JETZT }).endgueltig, false, 'ungueltiges Datum: nie endgueltig');
});

test('F4 alle anderen Gruende wie bisher (Backoff, 50 Versuche, nicht_verbunden zaehlt)', () => {
  assert.deepEqual(B({ grund: 'failed', versuche: 0, jetzt: JETZT }), { grund: 'failed', versuche: 1, endgueltig: false, wartet_ms: 4000 });
  assert.equal(B({ grund: 'failed', versuche: 1, jetzt: JETZT }).wartet_ms, 8000);
  assert.equal(B({ grund: 'failed', versuche: 4, jetzt: JETZT }).wartet_ms, 60_000, 'gekappt bei 60 s');
  assert.equal(B({ grund: 'failed', versuche: 20, jetzt: JETZT }).wartet_ms, 60_000);
  assert.equal(B({ grund: 'failed', versuche: 48, jetzt: JETZT }).endgueltig, false);
  assert.equal(B({ grund: 'failed', versuche: 49, jetzt: JETZT }).endgueltig, true, '50. Versuch ist der letzte');
  const nv = B({ grund: 'nicht_verbunden', versuche: 49, erstellt_am: vor(1000), jetzt: JETZT });
  assert.deepEqual([nv.versuche, nv.endgueltig], [50, true], 'nicht_verbunden zaehlt weiter (nur beschaeftigt ist ausgenommen)');
  assert.equal(B({ grund: null, versuche: 0, jetzt: JETZT }).grund, 'fehler');
});
