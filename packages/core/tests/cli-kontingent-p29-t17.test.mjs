/**
 * P29-T17 (Plan A): Kontingent je CLI - Parser, Befehlsvorlage, Cache-Regel, Antwort-Baustein. Ohne Datenbank, ohne Docker.
 *   node --experimental-strip-types packages/core/tests/cli-kontingent-p29-t17.test.mjs
 * Herkunft: Muster agy-status-p29-t15.test.mjs. Fixture = das rate_limits-Objekt der ECHTEN Zeile aus dem Container (Koordinator, thought f02b0e51,
 * 14.12.2026), auf Objekt + timestamp reduziert, ohne Sitzungs-/Konto-IDs, balance entfernt; die Fehlerfaelle sind erfunden.
 */
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const K = await import(pathToFileURL(join(repo, 'packages/core/src/services/cli-kontingent.ts')).href);

const TS_ISO = '2026-12-14T09:19:55.058Z';
const TS = Date.parse(TS_ISO);
const RESET = 1797655487; // Epoch in SEKUNDEN = 19.12.2026 ~04:24 UTC (Fixture)
const JETZT = TS + 3 * 3600_000; // 3 h nach der Messung
const ausgabe = (rl = {}, zeit = TS_ISO) => JSON.stringify({ timestamp: zeit, rate_limits: { limit_id: 'codex', plan_type: 'pro', rate_limit_reached_type: null, primary: { used_percent: 22.0, window_minutes: 10080, resets_at: RESET }, secondary: null, ...rl } });

// A Fixture: ein Fenster (Woche), kein Tageswert
const a = K.parseCodexKontingent(ausgabe(), JETZT, { exitCode: 0, dauerMs: 120 });
assert.equal(a.status, 'gemessen');
assert.equal(a.quelle, 'sitzungsdatei');
assert.equal(a.grund, null);
assert.equal(a.plan, 'pro');
assert.equal(a.gemessen_am, TS_ISO);
assert.deepEqual(a.fenster, [{ label: 'Woche', fenster_minuten: 10080, prozent: 22, reset_am: new Date(RESET * 1000).toISOString(), abgelaufen: false }]);
assert.equal(a.tag_geliefert, false, 'Codex Pro liefert nur die Woche: Tag nicht geliefert');
assert.equal(a.erreicht_text, null);
assert.deepEqual(a.debug, { ausgabe_bytes: ausgabe().length, exit_code: 0, dauer_ms: 120, fehler: null });
assert.ok(!JSON.stringify(a).includes('credits') && !JSON.stringify(a).includes('balance'), 'A1: weder credits noch balance in der Antwort');

// B zwei Fenster: nach Laenge sortiert, Tageswert geliefert
const b = K.parseCodexKontingent(ausgabe({ secondary: { used_percent: 40.5, window_minutes: 300, resets_at: Math.floor(JETZT / 1000) + 3600 } }), JETZT);
assert.deepEqual(b.fenster.map((f) => f.label), ['5 h', 'Woche']);
assert.equal(b.fenster[0].prozent, 40.5);
assert.equal(b.tag_geliefert, true);

// C Alter: > 24 h = veraltet, Zahlen bleiben mit Messzeit sichtbar
const c = K.parseCodexKontingent(ausgabe(), TS + 25 * 3600_000);
assert.equal(c.status, 'veraltet');
assert.equal(c.fenster.length, 1);
assert.equal(K.parseCodexKontingent(ausgabe(), TS + 23 * 3600_000).status, 'gemessen');

// D Reset schon vorbei (frische Messung kurz vor dem Reset): Fenster abgelaufen, Status veraltet
const vorReset = new Date(RESET * 1000 - 600_000).toISOString();
const d = K.parseCodexKontingent(ausgabe({}, vorReset), RESET * 1000 + 60_000);
assert.equal(d.fenster[0].abgelaufen, true);
assert.equal(d.status, 'veraltet');

// E Fehler- und Randfaelle: nie eine Zahl, nie ein Wurf
const faelle = [
  ['', { exitCode: 0 }, 'keine_ausgabe'],
  ['  \n', { exitCode: 0 }, 'keine_ausgabe'],
  ['', { exitCode: 1 }, 'lesen_fehlgeschlagen'],
  ['{}', {}, 'noch_kein_lauf'],
  ['kein json', {}, 'ausgabe_ungueltig'],
  ['[]', {}, 'ausgabe_ungueltig'],
  ['null', {}, 'ausgabe_ungueltig'],
  [ausgabe(), { fehler: 'exec_fehlgeschlagen' }, 'lesen_fehlgeschlagen'],
  ['x'.repeat(K.KONTINGENT_AUSGABE_MAX + 1), {}, 'ausgabe_zu_gross'],
  [ausgabe({}, null), {}, 'messzeit_fehlt'],
  [ausgabe({}, 'kein datum'), {}, 'messzeit_fehlt'],
  [ausgabe({}, new Date(JETZT + 10 * 60_000).toISOString()), {}, 'messzeit_fehlt'],
];
for (const [stdout, meta, grund] of faelle) {
  const r = K.parseCodexKontingent(stdout, JETZT, meta);
  assert.equal(r.status, 'unbekannt', grund);
  assert.equal(r.grund, grund);
  assert.deepEqual(r.fenster, [], 'keine Zahl ohne Messzeit oder bei Fehler: ' + grund);
}
const kaputt = [
  { primary: { used_percent: 120, window_minutes: 10080, resets_at: RESET } },
  { primary: { used_percent: -1, window_minutes: 10080, resets_at: RESET } },
  { primary: { used_percent: 22, window_minutes: 0, resets_at: RESET } },
  { primary: { used_percent: 22, window_minutes: 1.5, resets_at: RESET } },
  { primary: { used_percent: 22, window_minutes: 600000, resets_at: RESET } },
  { primary: { used_percent: '22', window_minutes: 10080, resets_at: RESET } },
  { primary: { used_percent: 22, window_minutes: 10080, resets_at: Math.floor(JETZT / 1000) + 30 * 86400 } },
  { primary: null },
];
for (const rl of kaputt) {
  const r = K.parseCodexKontingent(ausgabe(rl), JETZT);
  assert.equal(r.status, 'unbekannt', JSON.stringify(rl));
  assert.equal(r.grund, 'kein_fenster');
  assert.deepEqual(r.fenster, []);
  assert.equal(r.gemessen_am, TS_ISO, 'Messzeit bleibt bekannt');
}

// F Kurztexte nur mit Whitelist (nicht ausgewertet)
assert.equal(K.parseCodexKontingent(ausgabe({ rate_limit_reached_type: 'usage_limit_reached' }), JETZT).erreicht_text, 'usage_limit_reached');
assert.equal(K.parseCodexKontingent(ausgabe({ rate_limit_reached_type: 'Cyber Policy!' }), JETZT).erreicht_text, null);
assert.equal(K.parseCodexKontingent(ausgabe({ rate_limit_reached_type: 'a'.repeat(41) }), JETZT).erreicht_text, null);
assert.equal(K.parseCodexKontingent(ausgabe({ plan_type: 'pro<b>' }), JETZT).plan, null);
assert.equal(K.parseCodexKontingent(ausgabe({ plan_type: 'x'.repeat(21) }), JETZT).plan, null);

// G Hilfsfunktionen
assert.equal(K.resetEpochZuMs(RESET), RESET * 1000, 'Sekunden');
assert.equal(K.resetEpochZuMs(RESET * 1000), RESET * 1000, 'Millisekunden');
assert.deepEqual([300, 1440, 10080, 20160, 45, 120, 2880].map(K.fensterLabel), ['5 h', 'Tag', 'Woche', '2 Wochen', '45 min', '2 h', '2 Tage']);
assert.equal(K.kontingentCacheGueltig(1000, 1000 + 59_999, false), true);
assert.equal(K.kontingentCacheGueltig(1000, 1000 + 60_000, false), false);
assert.equal(K.kontingentCacheGueltig(1000, 1000 + 10, true), false, 'neu = live');
assert.equal(K.kontingentCacheGueltig(5000, 1000, false), false, 'Zeit in der Zukunft gilt nicht');

// H Befehlsvorlage: fest, ohne Nutzertext, ohne credits/balance (Auflage ahorn A1), Pfad nur per Parameter
assert.equal(K.CODEX_SITZUNGEN_VERZEICHNIS, '/root/.codex/sessions');
const befehl = K.baueCodexKontingentBefehl();
assert.equal(befehl.length, 3);
assert.equal(befehl[0], 'node');
assert.equal(befehl[1], '-e');
assert.ok(befehl[2].includes(JSON.stringify('/root/.codex/sessions')));
assert.ok(!befehl[2].includes('${'), 'keine unaufgeloeste Einsetzung im Skript');
assert.ok(!/balance|credits/i.test(befehl[2]), 'A1: der Auszug kennt credits/balance nicht');
assert.ok(befehl[2].length < 4000);
const anderer = K.baueCodexKontingentBefehl('/tmp/x y/sessions');
assert.ok(anderer[2].includes(JSON.stringify('/tmp/x y/sessions')) && !anderer[2].includes('/root/.codex'));

// I Antwort-Baustein
const aus = K.baueKontingentAntwort({ schalter: { aktiv: false, quelle: 'standard' }, codex: a, geprueftAm: null, containerLaeuft: true });
assert.deepEqual(aus, { schalter: { an: false, quelle: 'standard' }, status: 'funktion_aus' });
const ein = K.baueKontingentAntwort({ schalter: { aktiv: true, quelle: 'produkt-schalter' }, codex: a, geprueftAm: '2026-12-14T12:00:00.000Z', containerLaeuft: true });
assert.equal(ein.status, 'aktiv');
assert.equal(ein.geprueft_am, '2026-12-14T12:00:00.000Z');
assert.equal(ein.codex, a);
assert.equal(ein.claude.status, 'nicht_verfuegbar');
assert.equal(ein.claude.grund, 'nur_ueber_mod_in_laufender_sitzung');
assert.equal(ein.agy.status, 'nicht_verfuegbar');
assert.equal(ein.agy.grund, 'vom_anbieter_nicht_geliefert');
const ohneLesen = K.baueKontingentAntwort({ schalter: { aktiv: true, quelle: null }, codex: null, geprueftAm: null, containerLaeuft: true });
assert.deepEqual([ohneLesen.codex.status, ohneLesen.codex.grund, ohneLesen.codex.fenster], ['unbekannt', 'nicht_gelesen', []]);
const ohneContainer = K.baueKontingentAntwort({ schalter: { aktiv: true, quelle: null }, codex: null, geprueftAm: null, containerLaeuft: false });
assert.equal(ohneContainer.codex.grund, 'container_laeuft_nicht');

console.log('cli-kontingent-p29-t17: gruen.');
