/**
 * P29-T17 Teil D2: Speichern und Lesen der Claude-Messung der Mod in runtime_ueberwachung_stand gegen ein eigenes Wegwerf-Schema in synapse_test:5433.
 * Das Schema kommt aus dem Laufzeit-Spiegel (RUNTIME_UEBERWACHUNG_SCHEMA_SQL), wird zweimal geladen (idempotent) und enthaelt die zwei neuen Spalten.
 *   A Spalten additiv (jsonb/timestamptz), Sperrspalten unberuehrt vorhanden, zweites Laden ohne Fehler
 *   B speichern: erste Messung; aeltere ueberschreibt NICHT; gleich alte und neuere ueberschreiben; gespeichert wird nur die gepruefte Form (keine fremden Schluessel)
 *   C Sperre (kontingent_bis/_art) bleibt beim Speichern unberuehrt; ungueltige Messung und fremde Runtime werden nicht gespeichert
 *   D lesen: ohne Zeile/Messung nicht_verfuegbar (Grund), mit Messung gemessen (Labels 5 h/Woche, Quelle mod), nach 25 h veraltet, Runtime codex unbekannt, DB-Fehler ohne Fehlertext
 * ACHTUNG: nur gegen synapse_test (DSN und Datenbank werden vor jeder Verbindung geprueft), sonst uebersprungen. Lauf erst in der Testphase.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const ziel = new URL(process.env.DATABASE_URL ?? 'postgres://invalid/invalid');
const testDb = ziel.port === '5433' && ziel.pathname === '/synapse_test';
const skip = !testDb && 'kein synapse_test';
const pg = createRequire(new URL('../package.json', import.meta.url))('pg');
const schema = 'p29t17k_' + randomUUID().replaceAll('-', '');
let S, sch, c;
const db = { query: (sql, v) => c.query(sql, v) };
const JETZT = Date.now();
const messung = (teil = {}) => ({ gemessen_ms: JETZT - 60_000, fenster: [
  { kind: 'five_hour', prozent: 7.04, reset_am: new Date(JETZT + 2 * 3_600_000).toISOString() },
  { kind: 'seven_day', prozent: 22, reset_am: new Date(JETZT + 5 * 86_400_000).toISOString() },
], ...teil });
const zeile = async () => (await c.query("SELECT kontingent_messung, kontingent_messung_am, kontingent_bis, kontingent_art FROM runtime_ueberwachung_stand WHERE runtime = 'claude'")).rows[0];

before(async () => {
  if (!testDb) return;
  S = await import('../dist/services/cli-kontingent-mod-speicher.js');
  sch = await import('../dist/db/runtime-ueberwachung-schema.js');
  assert.equal(new URL(process.env.DATABASE_URL).pathname, '/synapse_test');
  c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  assert.equal((await c.query('SELECT current_database() AS n')).rows[0].n, 'synapse_test');
  await c.query('CREATE SCHEMA ' + schema);
  await c.query('SET search_path TO ' + schema + ',public');
  await c.query(sch.RUNTIME_UEBERWACHUNG_SCHEMA_SQL);
});
after(async () => { if (c) { await c.query('DROP SCHEMA ' + schema + ' CASCADE'); await c.end(); } });

test('A Spalten additiv und idempotent', { skip }, async () => {
  await c.query(sch.RUNTIME_UEBERWACHUNG_SCHEMA_SQL);
  const r = await c.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'runtime_ueberwachung_stand' AND column_name IN ('kontingent_messung','kontingent_messung_am','kontingent_bis','kontingent_art')", [schema]);
  const spalten = Object.fromEntries(r.rows.map((x) => [x.column_name, x.data_type]));
  assert.deepEqual(spalten, { kontingent_messung: 'jsonb', kontingent_messung_am: 'timestamp with time zone', kontingent_bis: 'timestamp with time zone', kontingent_art: 'text' });
});

test('B Speichern: juengste Messung gewinnt, nur die gepruefte Form', { skip }, async () => {
  const a = await S.speichereModKontingent('claude', messung({ konto: 'acc-1', token: 'sk-geheim' }), db);
  assert.deepEqual(a, { gespeichert: true, grund: null });
  let z = await zeile();
  assert.equal(JSON.stringify(z.kontingent_messung).includes('geheim'), false);
  assert.equal(JSON.stringify(z.kontingent_messung).includes('acc-1'), false);
  assert.deepEqual(Object.keys(z.kontingent_messung).sort(), ['fenster', 'gemessen_ms']);
  assert.equal(z.kontingent_messung.fenster[0].prozent, 7);
  const aelter = await S.speichereModKontingent('claude', messung({ gemessen_ms: JETZT - 120_000, fenster: [{ kind: 'five_hour', prozent: 99, reset_am: null }] }), db);
  assert.deepEqual(aelter, { gespeichert: false, grund: 'aelter_als_gespeichert' });
  z = await zeile();
  assert.equal(z.kontingent_messung.fenster[0].prozent, 7);
  const gleich = await S.speichereModKontingent('claude', messung({ fenster: [{ kind: 'five_hour', prozent: 8, reset_am: null }] }), db);
  assert.equal(gleich.gespeichert, true);
  assert.equal((await zeile()).kontingent_messung.fenster[0].prozent, 8);
  const neuer = await S.speichereModKontingent('claude', messung({ gemessen_ms: JETZT - 1000, fenster: [{ kind: 'seven_day', prozent: 30, reset_am: null }] }), db);
  assert.equal(neuer.gespeichert, true);
  z = await zeile();
  assert.equal(z.kontingent_messung.fenster[0].kind, 'seven_day');
  assert.equal(new Date(z.kontingent_messung_am).getTime(), JETZT - 1000);
});

test('C Sperre unberuehrt; Ungueltiges und fremde Runtime werden nicht gespeichert', { skip }, async () => {
  await c.query("UPDATE runtime_ueberwachung_stand SET kontingent_bis = now() + interval '1 hour', kontingent_art = 'weekly' WHERE runtime = 'claude'");
  const vorher = await zeile();
  await S.speichereModKontingent('claude', messung({ gemessen_ms: JETZT - 500 }), db);
  const nachher = await zeile();
  assert.equal(new Date(nachher.kontingent_bis).getTime(), new Date(vorher.kontingent_bis).getTime());
  assert.equal(nachher.kontingent_art, 'weekly');
  const stand = JSON.stringify(nachher.kontingent_messung);
  assert.deepEqual(await S.speichereModKontingent('claude', { gemessen_ms: JETZT, fenster: [{ kind: 'spend_limit', prozent: 5 }] }, db), { gespeichert: false, grund: 'messung_ungueltig' });
  assert.deepEqual(await S.speichereModKontingent('claude', null, db), { gespeichert: false, grund: 'messung_ungueltig' });
  assert.deepEqual(await S.speichereModKontingent('codex', messung(), db), { gespeichert: false, grund: 'runtime_unbekannt' });
  assert.equal(JSON.stringify((await zeile()).kontingent_messung), stand);
  assert.equal((await c.query("SELECT 1 FROM runtime_ueberwachung_stand WHERE runtime = 'codex'")).rows.length, 0);
});

test('D Lesen: Eintrag im Anzeigeformat, nie eine Zahl ohne Messzeit, kein Fehlertext', { skip }, async () => {
  await c.query("UPDATE runtime_ueberwachung_stand SET kontingent_messung = NULL, kontingent_messung_am = NULL WHERE runtime = 'claude'");
  const leer = await S.leseModKontingent('claude', JETZT, db);
  assert.deepEqual([leer.status, leer.quelle, leer.grund, leer.fenster.length, leer.gemessen_am], ['nicht_verfuegbar', 'mod', 'noch_keine_messung_der_mod', 0, null]);
  await S.speichereModKontingent('claude', messung(), db);
  const e = await S.leseModKontingent('claude', JETZT, db);
  assert.equal(e.status, 'gemessen');
  assert.equal(e.quelle, 'mod');
  assert.deepEqual(e.fenster.map((f) => f.label), ['5 h', 'Woche']);
  assert.equal(e.gemessen_am, new Date(JETZT - 60_000).toISOString());
  assert.equal((await S.leseModKontingent('claude', JETZT + 25 * 3_600_000, db)).status, 'veraltet');
  assert.equal((await S.leseModKontingent('codex', JETZT, db)).grund, 'runtime_unbekannt');
  const kaputt = await S.leseModKontingent('claude', JETZT, { query: async () => { throw new Error('db weg: geheim'); } });
  assert.deepEqual([kaputt.status, kaputt.grund], ['nicht_verfuegbar', 'lesen_fehlgeschlagen']);
  assert.equal(JSON.stringify(kaputt).includes('geheim'), false);
  await c.query("UPDATE runtime_ueberwachung_stand SET kontingent_messung = '{\"kaputt\":true}'::jsonb WHERE runtime = 'claude'");
  assert.equal((await S.leseModKontingent('claude', JETZT, db)).grund, 'messung_ungueltig');
});
