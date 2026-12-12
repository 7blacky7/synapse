/** Vollständiger Neuaufbau und Wiederholung auf einem leeren, lokalen Wegwerf-Postgres. */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {test} from 'node:test';

const wegwerfUrl = process.env.SYNAPSE_SCHEMA_NEUINSTALLATION_URL;
test('ensureSchema auf einer leeren Datenbank und danach erneut', {
  skip: wegwerfUrl ? false : 'SYNAPSE_SCHEMA_NEUINSTALLATION_URL für den lokalen Wegwerf-Postgres fehlt',
}, async () => {
  const url = new URL(wegwerfUrl);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(url.port && url.port !== '5432' && url.port !== '5433', 'eigener Port für den Wegwerf-Postgres');
  assert.equal(url.pathname, '/synapse_test');
  assert.equal(url.search, '', 'keine Verbindungsparameter, die Host oder Datenbank ändern');
  assert.equal(url.hash, '');

  const {Client} = createRequire(import.meta.url)('pg');
  const db = new Client({connectionString: url.href});
  await db.connect();
  try {
    const {rows: [start]} = await db.query(`
      SELECT current_database() AS datenbank,
        (SELECT pg_get_userbyid(datdba) = current_user FROM pg_database WHERE datname = current_database()) AS eigentuemer,
        (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public') AS relationen,
        (SELECT count(*)::int FROM pg_extension WHERE extname IN ('pgcrypto','pg_trgm')) AS erweiterungen
    `);
    assert.deepEqual(start, {datenbank: 'synapse_test', eigentuemer: true, superuser: false, relationen: 0, erweiterungen: 0});

    const {ensureSchema, pruefeSchema} = await import('../dist/db/schema.js');
    const {mitLesePool} = await import('../dist/db/client.js');
    const verbindung = {
      query: (...args) => db.query(...args),
      connect: async () => ({query: (...args) => db.query(...args), release() {}}),
    };
    await mitLesePool(verbindung, async () => {
      assert.equal((await pruefeSchema()).stand, 'leer');
      for (const lauf of [1, 2]) {
        assert.equal((await ensureSchema({versuche: 1})).probe, false, 'Schema-Aufbau ' + lauf);
        assert.equal((await pruefeSchema()).stand, 'aktuell');
      }
    });

    const {rows: [fertig]} = await db.query(`
      SELECT encode(digest('x','sha256'),'hex') AS sha256, similarity('synapse','synapse') AS aehnlichkeit,
        to_regclass('public.wrapper_status') IS NOT NULL AS wrapper,
        to_regclass('public.teilprojekt_freigaben') IS NOT NULL AS teilprojekt,
        EXISTS(SELECT 1 FROM auth_accounts WHERE rolle = 'instanz_admin' AND login_name IS NOT NULL) AS konto,
        EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid = 'agent_identitaeten'::regclass
          AND attname = 'account_id' AND NOT attisdropped) AS konto_zuordnung,
        EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid = 'api_agent_laeufe'::regclass
          AND conname = 'api_agent_laeufe_anbieter_check' AND pg_get_constraintdef(oid) LIKE '%venice-api%') AS venice
    `);
    assert.deepEqual(fertig, {
      sha256: '2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881',
      aehnlichkeit: 1, wrapper: true, teilprojekt: true, konto: true, konto_zuordnung: true, venice: true,
    });
  } finally {
    await db.end();
  }
});
