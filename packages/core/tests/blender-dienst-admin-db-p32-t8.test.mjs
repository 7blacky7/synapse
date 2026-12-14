/**
 * P32-T8 Schritt A (ahorn 733d4d46): Dienstverwaltung gegen ein eigenes Wegwerf-Schema in synapse_test:5433 (Muster blender-ablage-db-p32-t13.test.mjs).
 * auth_accounts wird hier NUR mit den benoetigten Spalten nachgebaut (193_auth_accounts.sql haengt an auth_tokens/agent_identitaeten); 200_blender_dienst.sql wird echt geladen.
 * Faelle: Zuweisung (unbekannt/ungueltig/Grund/gesperrt/Wiederholung), Admin braucht eine Zeile, Schalter AUS hat Vorrang, gesperrt wird bei jedem Aufruf geprueft, Entzug, Liste, Knotenliste, Versionseinstellung.
 * ACHTUNG: nur gegen synapse_test (DSN und Datenbank werden vor jeder Verbindung geprueft), sonst uebersprungen. Lauf erst in der Testphase, STRENG NACHEINANDER zu den anderen Blender-Suiten.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const ziel = new URL(process.env.DATABASE_URL ?? 'postgres://invalid/invalid');
const testDb = ziel.port === '5433' && ziel.pathname === '/synapse_test';
const skip = !testDb && 'kein synapse_test';
const pg = createRequire(new URL('../package.json', import.meta.url))('pg');
const schema = 'p32_t8_' + randomUUID().replaceAll('-', '');
let D, c;
const ADMIN = '00000000-0000-4000-8000-000000000001';
const NUTZER = randomUUID();
const GESPERRT = randomUUID();
const db = { query: (sql, v) => c.query(sql, v) };
const audit = async () => (await c.query('SELECT aktion, account_id, project, wert, akteur, grund FROM blender_dienst_audit ORDER BY id')).rows;

before(async () => {
  if (!testDb) return;
  D = await import('../dist/services/blender-dienst-admin.js');
  assert.equal(new URL(process.env.DATABASE_URL).pathname, '/synapse_test');
  c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  assert.equal((await c.query('SELECT current_database() AS n')).rows[0].n, 'synapse_test');
  await c.query('CREATE SCHEMA ' + schema);
  await c.query('SET search_path TO ' + schema + ',public');
  await c.query("CREATE TABLE auth_accounts (id UUID PRIMARY KEY, name TEXT NOT NULL, rolle TEXT NOT NULL, gesperrt BOOLEAN NOT NULL DEFAULT FALSE)");
  await c.query("INSERT INTO auth_accounts(id, name, rolle) VALUES ($1, 'Bestand', 'instanz_admin'), ($2, 'Nutzer', 'account_nutzer')", [ADMIN, NUTZER]);
  await c.query("INSERT INTO auth_accounts(id, name, rolle, gesperrt) VALUES ($1, 'Gesperrt', 'account_nutzer', TRUE)", [GESPERRT]);
  await c.query(await fs.readFile(new URL('../src/db/schema-sql/200_blender_dienst.sql', import.meta.url), 'utf8'));
});
after(async () => { if (c) { await c.query('DROP SCHEMA ' + schema + ' CASCADE'); await c.end(); } });

const o = (account_id, teil = {}) => ({ account_id, akteur: 'koordinator', grund: 'Test der Zuweisung', ...teil });

test('Zuweisen: ungueltige ID, unbekannter Account, kurzer Grund, fehlender Akteur, gesperrter Account', { skip }, async () => {
  assert.equal((await D.weiseBlenderDienstZu(db, o('keine-uuid'))).code, 'account_ungueltig');
  assert.equal((await D.weiseBlenderDienstZu(db, o(randomUUID()))).code, 'account_unbekannt');
  assert.equal((await D.weiseBlenderDienstZu(db, o(NUTZER, { grund: 'kurz' }))).code, 'grund_fehlt');
  assert.equal((await D.weiseBlenderDienstZu(db, o(NUTZER, { akteur: ' ' }))).code, 'akteur_fehlt');
  assert.equal((await D.weiseBlenderDienstZu(db, o(GESPERRT))).code, 'account_gesperrt');
  assert.equal((await c.query('SELECT count(*)::int AS n FROM blender_dienst_zuweisung')).rows[0].n, 0);
  assert.equal((await audit()).length, 0);
});

test('Zugriff: ohne Zeile kein Zugriff, auch nicht fuer den Admin; Schalter AUS hat Vorrang', { skip }, async () => {
  assert.deepEqual(await D.pruefeBlenderZugriff(db, { account_id: NUTZER, schalter_an: true }), { erlaubt: false, grund: 'nicht_zugewiesen' });
  assert.deepEqual(await D.pruefeBlenderZugriff(db, { account_id: ADMIN, schalter_an: true }), { erlaubt: false, grund: 'nicht_zugewiesen' });
  assert.deepEqual(await D.pruefeBlenderZugriff(db, { account_id: randomUUID(), schalter_an: true }), { erlaubt: false, grund: 'account_unbekannt' });
  assert.deepEqual(await D.pruefeBlenderZugriff(db, { account_id: 'x', schalter_an: true }), { erlaubt: false, grund: 'account_ungueltig' });
  assert.deepEqual(await D.pruefeBlenderZugriff(db, { account_id: NUTZER, schalter_an: false }), { erlaubt: false, grund: 'schalter_aus' });
});

test('Zuweisen: Erfolg, Wiederholung ist ein No-op ohne zweiten Audit-Eintrag; der Admin kann sich selbst zuweisen', { skip }, async () => {
  assert.deepEqual(await D.weiseBlenderDienstZu(db, o(NUTZER)), { ok: true, geaendert: true });
  assert.deepEqual(await D.weiseBlenderDienstZu(db, o(NUTZER)), { ok: true, geaendert: false });
  assert.deepEqual(await D.weiseBlenderDienstZu(db, o(ADMIN, { akteur: 'user', grund: 'Admin weist sich zu' })), { ok: true, geaendert: true });
  const a = await audit();
  assert.equal(a.length, 2);
  assert.deepEqual(a.map((x) => [x.aktion, x.account_id, x.akteur]), [['zuweisen', NUTZER, 'koordinator'], ['zuweisen', ADMIN, 'user']]);
  assert.equal(a[0].grund, 'Test der Zuweisung');
  assert.deepEqual(await D.pruefeBlenderZugriff(db, { account_id: NUTZER, schalter_an: true }), { erlaubt: true });
  assert.deepEqual(await D.pruefeBlenderZugriff(db, { account_id: ADMIN, schalter_an: true }), { erlaubt: true });
  assert.deepEqual(await D.pruefeBlenderZugriff(db, { account_id: NUTZER, schalter_an: false }), { erlaubt: false, grund: 'schalter_aus' });
});

test('Liste: Zuweisungen mit Name, Rolle und Zeitpunkt', { skip }, async () => {
  const l = await D.leseBlenderDienstZuweisungen(db);
  assert.deepEqual(l.map((x) => x.account_id).sort(), [ADMIN, NUTZER].sort());
  const n = l.find((x) => x.account_id === NUTZER);
  assert.equal(n.name, 'Nutzer');
  assert.equal(n.rolle, 'account_nutzer');
  assert.equal(n.gesperrt, false);
  assert.equal(n.zugewiesen_von, 'koordinator');
  assert.match(n.zugewiesen_am, /^\d{4}-\d\d-\d\dT/);
});

test('Gesperrt wird bei JEDEM Aufruf geprueft, nicht nur beim Zuweisen', { skip }, async () => {
  await c.query('UPDATE auth_accounts SET gesperrt = TRUE WHERE id = $1', [NUTZER]);
  assert.deepEqual(await D.pruefeBlenderZugriff(db, { account_id: NUTZER, schalter_an: true }), { erlaubt: false, grund: 'account_gesperrt' });
  await c.query('UPDATE auth_accounts SET gesperrt = FALSE WHERE id = $1', [NUTZER]);
  assert.deepEqual(await D.pruefeBlenderZugriff(db, { account_id: NUTZER, schalter_an: true }), { erlaubt: true });
});

test('Entzug: wirkt sofort, Wiederholung ist ein No-op, Audit; auch ein gesperrter Account laesst sich entziehen', { skip }, async () => {
  assert.equal((await D.entzieheBlenderDienst(db, o(NUTZER, { grund: 'x' }))).code, 'grund_fehlt');
  assert.deepEqual(await D.entzieheBlenderDienst(db, o(NUTZER, { grund: 'Entzug im Test' })), { ok: true, geaendert: true });
  assert.deepEqual(await D.entzieheBlenderDienst(db, o(NUTZER, { grund: 'Entzug im Test' })), { ok: true, geaendert: false });
  assert.deepEqual(await D.pruefeBlenderZugriff(db, { account_id: NUTZER, schalter_an: true }), { erlaubt: false, grund: 'nicht_zugewiesen' });
  assert.equal((await D.entzieheBlenderDienst(db, o('nicht-uuid'))).code, 'account_ungueltig');
  await c.query('UPDATE auth_accounts SET gesperrt = TRUE WHERE id = $1', [NUTZER]);
  await c.query("INSERT INTO blender_dienst_zuweisung(account_id, zugewiesen_von) VALUES ($1, 'test')", [NUTZER]);
  assert.deepEqual(await D.entzieheBlenderDienst(db, o(NUTZER, { grund: 'Entzug gesperrt' })), { ok: true, geaendert: true });
  const a = (await audit()).filter((x) => x.aktion === 'entziehen');
  assert.equal(a.length, 2);
});

test('Knotenliste: Server-Knoten steht auf aus, solange der Schalter AUS ist', { skip }, async () => {
  await c.query("UPDATE blender_knoten SET zustand = 'aktiv', plaetze_gesamt = 2 WHERE id = 'server'");
  const an = await D.leseBlenderKnoten(db, { schalter_an: true });
  assert.equal(an.length, 1);
  assert.deepEqual({ id: an[0].id, typ: an[0].typ, zustand: an[0].zustand, plaetze_gesamt: an[0].plaetze_gesamt, plaetze_belegt: an[0].plaetze_belegt, heartbeat_am: an[0].heartbeat_am }, { id: 'server', typ: 'server', zustand: 'aktiv', plaetze_gesamt: 2, plaetze_belegt: 0, heartbeat_am: null });
  assert.equal((await D.leseBlenderKnoten(db, { schalter_an: false }))[0].zustand, 'aus');
});

test('Versionseinstellung: setzen, gleiche Version ist No-op, Pruefregeln, entfernen, Audit', { skip }, async () => {
  const installiert = { '5.1': '5.1.1', '5.2': '5.2.0' };
  const v = (version, teil = {}) => ({ project: 'p32-t8-proj', version, akteur: 'user', grund: 'Version festlegen', installiert, ...teil });
  assert.equal(await D.leseBlenderVersionEinstellung(db, 'p32-t8-proj'), null);
  assert.deepEqual(await D.setzeBlenderVersionEinstellung(db, v('5.1')), { ok: true, geaendert: true });
  assert.deepEqual(await D.setzeBlenderVersionEinstellung(db, v('5.1')), { ok: true, geaendert: false });
  assert.equal(await D.leseBlenderVersionEinstellung(db, 'p32-t8-proj'), '5.1');
  assert.deepEqual(await D.setzeBlenderVersionEinstellung(db, v('5.2.0')), { ok: true, geaendert: true });
  assert.equal(await D.leseBlenderVersionEinstellung(db, 'p32-t8-proj'), '5.2');
  assert.equal((await D.setzeBlenderVersionEinstellung(db, v('abc'))).code, 'einstellung_ungueltig');
  assert.equal((await D.setzeBlenderVersionEinstellung(db, v('9.9'))).code, 'version_nicht_installiert');
  assert.equal((await D.setzeBlenderVersionEinstellung(db, v('5.1', { hoechsteDateiSerie: '5.2' }))).code, 'einstellung_aelter_als_datei');
  assert.equal(await D.leseBlenderVersionEinstellung(db, 'p32-t8-proj'), '5.2');
  assert.equal((await D.setzeBlenderVersionEinstellung(db, v('5.1', { grund: 'kurz' }))).code, 'grund_fehlt');
  assert.equal((await D.setzeBlenderVersionEinstellung(db, v('5.1', { project: ' ' }))).code, 'projekt_ungueltig');
  assert.deepEqual(await D.setzeBlenderVersionEinstellung(db, v(null)), { ok: true, geaendert: true });
  assert.deepEqual(await D.setzeBlenderVersionEinstellung(db, v('')), { ok: true, geaendert: false });
  assert.equal(await D.leseBlenderVersionEinstellung(db, 'p32-t8-proj'), null);
  const a = (await audit()).filter((x) => x.project === 'p32-t8-proj');
  assert.deepEqual(a.map((x) => [x.aktion, x.wert]), [['version_setzen', '5.1'], ['version_setzen', '5.2'], ['version_entfernen', null]]);
});
