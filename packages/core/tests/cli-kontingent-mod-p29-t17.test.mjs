/**
 * P29-T17 Teil D1: Normalisierer und Eintragsbau fuer das Claude-Kontingent aus der Mod. Rein, ohne Datenbank, ohne Docker. Lauf erst in der Testphase.
 *   A gueltige Meldung: Fenster sortiert (5 h vor Woche), Prozent auf eine Nachkommastelle, Reset als ISO
 *   B spend_limit und unbekannte kinds werden NICHT uebernommen; nur spend_limit -> null
 *   C Grenzen: Prozent ausserhalb 0-100, NaN, Messzeit fehlt/Zukunft/keine Ganzzahl, falsche Formen -> null bzw. Fenster verworfen
 *   D Reset: ungueltiger Text -> Fenster ohne Reset; Reset weiter als ein Fenster in der Zukunft -> Fenster verworfen
 *   E fremde Schluessel (Konto, Token, Sitzung) kommen nie in die Ausgabe; doppelte kinds: das erste gilt
 *   F Eintrag: gemessen/veraltet (Alter, abgelaufene Fenster), Labels, Quelle mod, ohne Messung nicht_verfuegbar
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const M = await import(new URL('../dist/services/cli-kontingent-mod.js', import.meta.url).href);
const JETZT = Date.parse('2026-12-14T10:00:00.000Z');
const iso = (min) => new Date(JETZT + min * 60_000).toISOString();
const meldung = (teil = {}) => ({ gemessen_ms: JETZT - 30_000, fenster: [{ kind: 'seven_day', prozent: 22.04, reset_am: iso(5 * 24 * 60) }, { kind: 'five_hour', prozent: 7, reset_am: iso(120) }], ...teil });

test('A gueltige Meldung: sortiert, gerundet, Reset als ISO', () => {
  const r = M.normalisiereModKontingent(meldung(), JETZT);
  assert.deepEqual(r.fenster.map((f) => f.kind), ['five_hour', 'seven_day']);
  assert.equal(r.fenster[1].prozent, 22);
  assert.equal(r.fenster[0].reset_am, iso(120));
  assert.equal(r.gemessen_ms, JETZT - 30_000);
});

test('B spend_limit und unbekannte kinds nie uebernommen', () => {
  const r = M.normalisiereModKontingent(meldung({ fenster: [{ kind: 'spend_limit', prozent: 40, reset_am: null }, { kind: 'x_hour', prozent: 1, reset_am: null }, { kind: 'five_hour', prozent: 3, reset_am: null }] }), JETZT);
  assert.deepEqual(r.fenster.map((f) => f.kind), ['five_hour']);
  assert.equal(M.normalisiereModKontingent(meldung({ fenster: [{ kind: 'spend_limit', prozent: 40, reset_am: null }] }), JETZT), null);
  assert.deepEqual([...M.MOD_KONTINGENT_KINDS], ['five_hour', 'seven_day']);
});

test('C Grenzen und falsche Formen', () => {
  for (const roh of [null, undefined, 'x', 5, [], {}, { gemessen_ms: JETZT }, meldung({ fenster: 'x' }), meldung({ fenster: [] }), meldung({ gemessen_ms: undefined }), meldung({ gemessen_ms: 0 }), meldung({ gemessen_ms: -5 }), meldung({ gemessen_ms: 1.5 }), meldung({ gemessen_ms: NaN }), meldung({ gemessen_ms: '1' }), meldung({ gemessen_ms: JETZT + 6 * 60_000 })]) {
    assert.equal(M.normalisiereModKontingent(roh, JETZT), null, JSON.stringify(roh));
  }
  assert.notEqual(M.normalisiereModKontingent(meldung({ gemessen_ms: JETZT + 4 * 60_000 }), JETZT), null);
  for (const p of [-0.1, 100.1, NaN, Infinity, '5', null, undefined]) assert.equal(M.normalisiereModKontingent(meldung({ fenster: [{ kind: 'five_hour', prozent: p, reset_am: null }] }), JETZT), null, String(p));
  assert.equal(M.normalisiereModKontingent(meldung({ fenster: [{ kind: 'five_hour', prozent: 0, reset_am: null }] }), JETZT).fenster[0].prozent, 0);
  assert.equal(M.normalisiereModKontingent(meldung({ fenster: [{ kind: 'five_hour', prozent: 100, reset_am: null }] }), JETZT).fenster[0].prozent, 100);
  assert.equal(M.normalisiereModKontingent(meldung({ fenster: ['x', null, 5, [], { kind: 'five_hour', prozent: 5 }] }), JETZT).fenster.length, 1);
});

test('D Reset: ungueltig -> ohne Reset, unplausibel weit -> Fenster verworfen', () => {
  const a = M.normalisiereModKontingent(meldung({ fenster: [{ kind: 'five_hour', prozent: 5, reset_am: 'morgen' }] }), JETZT);
  assert.equal(a.fenster[0].reset_am, null);
  assert.equal(M.normalisiereModKontingent(meldung({ fenster: [{ kind: 'five_hour', prozent: 5, reset_am: iso(24 * 60) }] }), JETZT), null);
  assert.equal(M.normalisiereModKontingent(meldung({ fenster: [{ kind: 'five_hour', prozent: 5, reset_am: 'x'.repeat(100) }] }), JETZT).fenster[0].reset_am, null);
  const vergangen = M.normalisiereModKontingent(meldung({ fenster: [{ kind: 'five_hour', prozent: 5, reset_am: iso(-10) }] }), JETZT);
  assert.equal(vergangen.fenster[0].reset_am, iso(-10));
});

test('E fremde Schluessel nie in der Ausgabe; doppelte kinds: das erste gilt', () => {
  const roh = meldung({ konto: 'acc-1', token: 'sk-geheim', sitzung: 's-1', fenster: [{ kind: 'five_hour', prozent: 5, reset_am: null, token: 'sk-geheim', konto: 'acc-1' }, { kind: 'five_hour', prozent: 99, reset_am: null }] });
  const r = M.normalisiereModKontingent(roh, JETZT);
  const text = JSON.stringify(r) + JSON.stringify(M.baueModKontingentEintrag(r, JETZT));
  assert.equal(/geheim|acc-1|s-1|token|konto|sitzung/i.test(text), false, text);
  assert.equal(r.fenster.length, 1);
  assert.equal(r.fenster[0].prozent, 5);
});

test('F Eintrag: gemessen, veraltet, nicht_verfuegbar; Labels und Quelle', () => {
  const m = M.normalisiereModKontingent(meldung(), JETZT);
  const e = M.baueModKontingentEintrag(m, JETZT);
  assert.equal(e.status, 'gemessen');
  assert.equal(e.quelle, 'mod');
  assert.deepEqual(e.fenster.map((f) => f.label), ['5 h', 'Woche']);
  assert.equal(e.gemessen_am, new Date(JETZT - 30_000).toISOString());
  assert.equal(e.tag_geliefert, true);
  assert.equal(e.fenster.every((f) => f.abgelaufen === false), true);
  // Alter ueber der Schwelle
  assert.equal(M.baueModKontingentEintrag(m, JETZT + 25 * 3_600_000).status, 'veraltet');
  // alle Fenster zurueckgesetzt
  const zurueck = M.normalisiereModKontingent({ gemessen_ms: JETZT - 1000, fenster: [{ kind: 'five_hour', prozent: 90, reset_am: iso(-60) }, { kind: 'seven_day', prozent: 40, reset_am: iso(-30) }] }, JETZT);
  assert.equal(M.baueModKontingentEintrag(zurueck, JETZT).status, 'veraltet');
  // ein Fenster abgelaufen, das andere nicht: weiter gemessen, Fenster einzeln markiert
  const gemischt = M.baueModKontingentEintrag(m, JETZT + 3 * 3_600_000);
  assert.equal(gemischt.status, 'gemessen');
  assert.equal(gemischt.fenster[0].abgelaufen, true);
  assert.equal(gemischt.fenster[1].abgelaufen, false);
  // ohne Messung nie eine Zahl
  const leer = M.baueModKontingentEintrag(null, JETZT, 'bruecke_fehlt');
  assert.deepEqual([leer.status, leer.quelle, leer.grund, leer.fenster.length, leer.gemessen_am], ['nicht_verfuegbar', 'mod', 'bruecke_fehlt', 0, null]);
});
