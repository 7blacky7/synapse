/** P31-T5: Session-Verwaltung erfordert einen User-Bearer. Fastify.inject mit Fake-PG. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';

const fixtureUrl = 'postgresql://fixture:fixture@127.0.0.1:5433/synapse_test';
process.env.DATABASE_URL = fixtureUrl;
process.env.SYNAPSE_DATABASE_URL = fixtureUrl;

const Fastify = createRequire(new URL('../package.json', import.meta.url))('fastify');
const core = await import('../../core/dist/index.js');
const { authRoutes } = await import('../dist/routes/auth.js');
const pool = core.getPool();
const original = pool.query;
const hash = (token) => createHash('sha256').update(token).digest('hex');
const now = new Date();
const ziel = hash('fixture-zielsitzung');
const sessions = new Map([
  [hash('fixture-user'), { kind: 'session', scope: null, client_id: null }],
  [hash('fixture-legacy-tray'), { kind: 'session', scope: 'daemon:tray', client_id: null }],
  [hash('fixture-service'), { kind: 'service', scope: 'daemon:tray', client_id: null }],
  [hash('fixture-oauth'), { kind: 'access', scope: null, client_id: 'fixture-client' }],
]);
const abfragen = [];
pool.query = async (sql, params = []) => {
  if (/UPDATE auth_tokens/.test(sql)) {
    const row = sessions.get(params[0]);
    return { rows: row ? [{ token_hash: params[0], ...row }] : [] };
  }
  if (/SELECT.*FROM auth_tokens/s.test(sql)) {
    abfragen.push('list');
    return { rows: [{ token_hash: ziel, kind: 'session', created_at: now }] };
  }
  if (/DELETE FROM auth_tokens/.test(sql)) {
    abfragen.push('delete');
    assert.equal(params[0], ziel);
    return { rowCount: 1 };
  }
  throw new Error('Unerwartete Datenbankabfrage');
};

const app = Fastify({ logger: false });
await authRoutes(app);
await app.ready();
test.after(async () => {
  await app.close();
  pool.query = original;
  await core.closePool();
});

const endpunkte = [
  { method: 'GET', url: '/api/auth/sessions' },
  { method: 'DELETE', url: '/api/auth/sessions/' + ziel },
];
const bearer = (token) => ({ authorization: 'Bearer ' + token });

test('P31-T5: Ohne gültigen User-Bearer wird keine Session gelesen oder gelöscht', async () => {
  for (const route of endpunkte) {
    for (const headers of [{}, bearer('fixture-unbekannt'), { cookie: 'synapse_session=fixture-user' }]) {
      const antwort = await app.inject({ ...route, headers });
      assert.equal(antwort.statusCode, 401, route.method + ' ohne gültigen User-Bearer');
    }
    for (const token of ['fixture-legacy-tray', 'fixture-service', 'fixture-oauth']) {
      const antwort = await app.inject({ ...route, headers: bearer(token) });
      assert.equal(antwort.statusCode, 403, route.method + ' mit anderem Token-Typ oder Scope');
    }
  }
  assert.deepEqual(abfragen, []);
});

test('P31-T5: Ein User-Bearer kann Sessions verwalten', async () => {
  const headers = bearer('fixture-user');
  const liste = await app.inject({ ...endpunkte[0], headers });
  assert.equal(liste.statusCode, 200);
  assert.equal(liste.json().sessions[0].id, ziel);
  const revocation = await app.inject({ ...endpunkte[1], headers });
  assert.equal(revocation.statusCode, 200);
  assert.equal(revocation.json().revoked, 1);
});
