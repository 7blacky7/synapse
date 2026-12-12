import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const db = process.env.SYNAPSE_TEST_DATABASE_URL || process.env.DATABASE_URL;
const ziel = db ? new URL(db) : null;
const testDb = ziel && ziel.port === '5433' && ziel.pathname === '/synapse_test';

test('P31-T7: gemeinsamer TOTP-Schutz für REST, OAuth und Setup', { skip: !testDb }, async (t) => {
  const schema = 'p31_totp_' + randomUUID().replaceAll('-', '');
  ziel.searchParams.set('options', '-c search_path=' + schema);
  process.env.DATABASE_URL = ziel.href;
  process.env.SYNAPSE_DATABASE_URL = ziel.href;
  const require = createRequire(new URL('../package.json', import.meta.url));
  const Fastify = require('fastify');
  const { OTP } = require('otplib');
  const otp = new OTP({ strategy: 'totp' });
  const secret = otp.generateSecret();
  const core = await import('../../core/dist/index.js');
  const { authRoutes } = await import('../dist/routes/auth.js');
  const { oauthRoutes } = await import('../dist/routes/oauth.js');
  const { errorHandler } = await import('../dist/middleware/error.js');
  const pool = core.getPool();
  const app = Fastify({ logger: false, trustProxy: true });
  const original = pool.query.bind(pool);
  const audit = [];
  let schemaAngelegt = false;
  t.after(async () => {
    await app.close();
    if (schemaAngelegt) await original('DROP SCHEMA ' + schema + ' CASCADE');
    await core.closePool();
  });
  await original('CREATE SCHEMA ' + schema);
  schemaAngelegt = true;
  const { rows } = await original('SELECT current_schema() AS name');
  assert.equal(rows[0].name, schema);
  const sql = await readFile(new URL('../../core/src/db/schema-sql/70_auth.sql', import.meta.url), 'utf8');
  await original(sql.replaceAll('public.', ''));
  await original('CREATE TABLE agent_identitaeten (id text PRIMARY KEY)');
  await original(core.AUTH_ACCOUNT_SCHEMA_SQL);
  await original('INSERT INTO auth_totp (id, secret) VALUES (1, $1)', [secret]);
  pool.query = async (abfrage, args) => {
    if (typeof abfrage === 'string' && abfrage.includes('INSERT INTO tool_calls')) {
      audit.push({ tool: args[3], aktion: args[4], ...JSON.parse(args[9]) });
      return { rows: [] };
    }
    return original(abfrage, args);
  };
  app.setErrorHandler(errorHandler);
  await authRoutes(app);
  await oauthRoutes(app);
  const redirect_uri = 'http://127.0.0.1:7777/callback';
  const reg = await app.inject({ method: 'POST', url: '/register', payload: { redirect_uris: [redirect_uri] } });
  assert.equal(reg.statusCode, 201);
  const { client_id } = reg.json();
  const post = (url, code, remoteAddress = '192.0.2.1', headers = {}) => app.inject({
    method: 'POST', url, remoteAddress, headers,
    payload: url === '/authorize' ? { client_id, redirect_uri, code_challenge: 'fixture', totp_code: code } : { code },
  });
  const reset = () => original('DELETE FROM auth_totp_versuche');

  await t.test('Bestätigung verbraucht den Code. Das bestätigte Setup gibt auch lokal keinen QR aus.', async () => {
    const code = otp.generateSync({ secret });
    assert.equal((await post('/api/auth/totp/confirm', code)).statusCode, 200);
    assert.equal((await post('/api/auth/verify', code)).statusCode, 401);
    assert.equal((await post('/api/auth/service-token', code)).statusCode, 401);
    assert.equal((await post('/authorize', code)).statusCode, 401);
    const setup = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', remoteAddress: '127.0.0.1' });
    assert.equal(setup.statusCode, 403);
    assert.equal(Object.hasOwn(setup.json(), 'qrDataUrl'), false);
    assert.equal(audit.filter((e) => e.grund === 'wiederverwendet').length, 3);
    assert.equal(JSON.stringify(audit).includes(code), false);
    await reset();
  });

  await t.test('Vertrauenswürdige Quelle ist der TCP-Peer. Fehlversuche über Routen teilen die Sperre.', async () => {
    const routen = ['/api/auth/verify', '/api/auth/service-token', '/api/auth/totp/confirm', '/authorize'];
    for (const [index, route] of routen.entries()) {
      const r = await post(route, 'ungueltig', '192.0.2.1', { 'x-forwarded-for': '198.51.100.' + index });
      assert.equal(r.statusCode, route.endsWith('/confirm') ? 400 : 401);
    }
    const gesperrt = await post('/api/auth/verify', 'ungueltig');
    assert.equal(gesperrt.statusCode, 429);
    assert.equal(gesperrt.headers['retry-after'], '60');
    assert.equal((await post('/api/auth/verify', 'ungueltig', '192.0.2.2')).statusCode, 401);
    await original("UPDATE auth_totp_versuche SET sperre_bis = NOW() - INTERVAL '1 second' WHERE sperre_bis IS NOT NULL");
    const erneut = await post('/api/auth/verify', 'ungueltig');
    assert.equal(erneut.statusCode, 429);
    assert.equal(erneut.headers['retry-after'], '120');
    await reset();
  });

  await t.test('Die globale Grenze greift auch bei wechselnder Quelle.', async () => {
    for (let i = 1; i <= 10; i++) {
      const r = await post('/api/auth/verify', 'ungueltig', '192.0.2.' + i);
      assert.equal(r.statusCode, i === 10 ? 429 : 401);
    }
    const r = await post('/authorize', 'ungueltig', '192.0.2.99');
    assert.equal(r.statusCode, 429);
    assert.ok(Number(r.headers['retry-after']) > 0);
    await reset();
  });

  await t.test('Parallele Anfragen können denselben Zeitschritt nur einmal verbrauchen.', async () => {
    await original('UPDATE auth_totp SET letzter_zeitschritt = NULL WHERE id = 1');
    const code = otp.generateSync({ secret });
    const [a, b] = await Promise.all([
      post('/api/auth/verify', code),
      post('/api/auth/service-token', code, '192.0.2.2'),
    ]);
    const antworten = [a.statusCode, b.statusCode].sort();
    assert.equal(antworten[0], 200);
    assert.ok([401, 429].includes(antworten[1]));
    const count = await original('SELECT count(*)::int AS n FROM auth_tokens');
    assert.equal(count.rows[0].n, 1);
  });

  await t.test('Konto vor TOTP wählen: keine Prüfung gegen fremde Secrets oder Versuchssperren', async () => {
    const vorher = process.env.SYNAPSE_ACCOUNTS_ENABLED;
    process.env.SYNAPSE_ACCOUNTS_ENABLED = '1';
    try {
      const accountSql = await readFile(new URL('../../core/src/db/schema-sql/194_auth_account_totp.sql', import.meta.url), 'utf8');
      await original(accountSql);
      await reset();
      await original('UPDATE auth_totp SET letzter_zeitschritt=NULL WHERE id=1');
      const zweitkonto = randomUUID();
      const epoch = Math.floor(Date.now() / 1000);
      const adminCode = otp.generateSync({ secret, epoch });
      let fremdSecret = otp.generateSecret();
      while (otp.verifySync({ secret: fremdSecret, token: adminCode, epoch, epochTolerance: 60 }).valid) {
        fremdSecret = otp.generateSecret();
      }
      await original("INSERT INTO auth_accounts (id,name,rolle,login_name) VALUES ($1,'Fixture','account_nutzer','fixture')", [zweitkonto]);
      await original('INSERT INTO auth_account_totp (account_id, secret, confirmed_at) VALUES ($1,$2,NOW())', [zweitkonto,fremdSecret]);
      const login = (konto, code) => app.inject({ method:'POST', url:'/api/auth/verify',
        remoteAddress:'192.0.2.77', payload:{ konto, code } });
      assert.equal((await login(undefined, adminCode)).statusCode, 401);
      assert.equal((await login('fixture', adminCode)).statusCode, 401);
      for (let i=0; i<3; i++) assert.equal((await login('fixture', 'ungueltig')).statusCode, 401);
      assert.equal((await login('fixture', 'ungueltig')).statusCode, 429);
      const adm = await login('admin', adminCode);
      assert.equal(adm.statusCode, 200);
      const { validateToken } = await import('../dist/services/auth.js');
      assert.equal((await validateToken(adm.json().token)).account_id,core.BESTANDS_ACCOUNT_ID);

      await reset();
      const fremdCode = otp.generateSync({ secret: fremdSecret });
      const antwort = await login('fixture', fremdCode);
      assert.equal(antwort.statusCode, 200);
      assert.equal((await validateToken(antwort.json().token)).account_id,zweitkonto);
      assert.equal((await login('fixture', fremdCode)).statusCode, 401,'Zeitschritt je Konto nur einmal');
    } finally {
      if (vorher === undefined) delete process.env.SYNAPSE_ACCOUNTS_ENABLED;
      else process.env.SYNAPSE_ACCOUNTS_ENABLED = vorher;
    }
  });
});
