/**
 * P29-T17 Teil D2: ermittleKontingent mit der Messung der Claude-Mod. Ohne Datenbank, ohne Docker. Lauf erst in der Testphase.
 *   A Schalter EIN: claude kommt aus leseClaude (Quelle mod, Zahlen unveraendert); codex bleibt ohne Container unbekannt; agy nicht_verfuegbar
 *   B Schalter AUS: kein Lesen, funktion_aus ohne claude-Feld
 *   C leseClaude wirft oder fehlt: claude bleibt wie bisher nicht_verfuegbar (nur_ueber_mod_in_laufender_sitzung), kein Fehler nach aussen
 *   D ein veralteter Eintrag wird unveraendert durchgereicht (die Messzeit entscheidet die Anzeige, nicht die API)
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const P = await import(new URL('../dist/services/agent-runtime/cli-kontingent-probe.js', import.meta.url).href);
const eintrag = (teil = {}) => ({ status: 'gemessen', quelle: 'mod', grund: null, plan: null, gemessen_am: '2026-12-14T10:00:00.000Z',
  fenster: [{ label: '5 h', fenster_minuten: 300, prozent: 7, reset_am: '2026-12-14T15:00:00.000Z', abgelaufen: false }], tag_geliefert: true, erreicht_text: null, ...teil });
const schalter = (aktiv) => ({ aktiv, quelle: 'test' });

test('A Schalter EIN: claude aus der Mod, codex ohne Container unbekannt', async () => {
  let n = 0;
  const a = await P.ermittleKontingent({ schalter: schalter(true), containerLaeuft: false, zugriff: null, leseClaude: async () => { n++; return eintrag(); } });
  assert.equal(a.status, 'aktiv');
  assert.equal(n, 1);
  assert.equal(a.claude.quelle, 'mod');
  assert.equal(a.claude.status, 'gemessen');
  assert.equal(a.claude.fenster[0].prozent, 7);
  assert.equal(a.codex.status, 'unbekannt');
  assert.equal(a.agy.status, 'nicht_verfuegbar');
});

test('B Schalter AUS: nicht gelesen, nur der Schalterstand', async () => {
  let n = 0;
  const a = await P.ermittleKontingent({ schalter: schalter(false), containerLaeuft: true, zugriff: null, leseClaude: async () => { n++; return eintrag(); } });
  assert.equal(a.status, 'funktion_aus');
  assert.equal(n, 0);
  assert.equal('claude' in a, false);
});

test('C leseClaude wirft oder fehlt: wie bisher nicht_verfuegbar', async () => {
  const wirft = await P.ermittleKontingent({ schalter: schalter(true), containerLaeuft: false, zugriff: null, leseClaude: async () => { throw new Error('db weg: geheim'); } });
  assert.equal(wirft.claude.status, 'nicht_verfuegbar');
  assert.equal(wirft.claude.grund, 'nur_ueber_mod_in_laufender_sitzung');
  assert.equal(JSON.stringify(wirft).includes('geheim'), false);
  const fehlt = await P.ermittleKontingent({ schalter: schalter(true), containerLaeuft: false, zugriff: null });
  assert.equal(fehlt.claude.grund, 'nur_ueber_mod_in_laufender_sitzung');
});

test('D veralteter Eintrag unveraendert durchgereicht', async () => {
  const a = await P.ermittleKontingent({ schalter: schalter(true), containerLaeuft: false, zugriff: null, leseClaude: async () => eintrag({ status: 'veraltet' }) });
  assert.equal(a.claude.status, 'veraltet');
  assert.equal(a.claude.gemessen_am, '2026-12-14T10:00:00.000Z');
});
