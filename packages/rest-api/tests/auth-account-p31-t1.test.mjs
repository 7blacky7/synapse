import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const db = process.env.SYNAPSE_TEST_DATABASE_URL || process.env.DATABASE_URL;
const ziel = db ? new URL(db) : null;
const istTestDb = ziel?.port === '5433' && ziel.pathname === '/synapse_test';

test('P31-T1: Account-Prüfungen an HTTP, MCP, OAuth und Sitzungsverwaltung', { skip: !istTestDb }, async (t) => {
  const schema = 'p31_account_' + randomUUID().replaceAll('-', '');
  ziel.searchParams.set('options', '-c search_path=' + schema);
  process.env.DATABASE_URL = ziel.href;
  process.env.SYNAPSE_DATABASE_URL = ziel.href;
  process.env.SYNAPSE_ACCOUNTS_ENABLED = '1';
  delete process.env.SYNAPSE_AUTH_DISABLED;
  const require = createRequire(new URL('../package.json', import.meta.url));
  const Fastify = require('fastify');
  const core = await import('../../core/dist/index.js');
  const { accountMcpErlaubt, kontoDarfKlasse } = await import('../dist/services/account-autorisation.js');
  const { issueAccessToken, issueAuthCode, issueSessionToken, validateToken } = await import('../dist/services/auth.js');
  const { registerAuthHook } = await import('../dist/middleware/auth-hook.js');
  const { authRoutes } = await import('../dist/routes/auth.js');
  const { agentRuntimeRoutes } = await import('../dist/routes/agent-runtimes.js');
  const { RUNTIME_INSTANZ_SCHEMA_SQL } = await import('../../core/dist/db/runtime-instanz-schema.js');
  const { RUNTIME_INSTANZ_DAEMON_SCHEMA_SQL } = await import('../../core/dist/db/runtime-instanz-daemon-schema.js');
  const { oauthRoutes } = await import('../dist/routes/oauth.js');
  const { mcpRoutes } = await import('../dist/routes/mcp.js');
  const { rufeJev } = await import('../../core/dist/services/jev-client.js');
  const app = Fastify({ logger: false });
  const mcpApp = Fastify({ logger: false });
  const pool = core.getPool();
  let schemaAngelegt = false;
  t.after(async () => {
    await app.close();
    await mcpApp.close();
    if (schemaAngelegt) await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
    await core.closePool();
  });
  await pool.query('CREATE SCHEMA ' + schema);
  schemaAngelegt = true;
  const { rows } = await pool.query('SELECT current_schema() AS name');
  assert.equal(rows[0].name, schema);
  const sql = await readFile(new URL('../../core/src/db/schema-sql/70_auth.sql', import.meta.url), 'utf8');
  await pool.query(sql.replaceAll('public.', ''));
  await pool.query("CREATE TABLE agent_identitaeten (id text PRIMARY KEY, status text NOT NULL DEFAULT 'aktiv')");
  await pool.query('CREATE TABLE agent_identitaet_tokens (identity_id text NOT NULL, token_offen text NOT NULL, widerrufen_am timestamptz, gueltig_bis timestamptz)');
  await pool.query(core.AUTH_ACCOUNT_SCHEMA_SQL);
  const zweitkonto = randomUUID();
  await pool.query("INSERT INTO auth_accounts (id,name,rolle) VALUES ($1,'Fixture','account_nutzer')", [zweitkonto]);
  await pool.query('INSERT INTO agent_identitaeten (id,account_id) VALUES ($1,$2),($3,$4)',
    ['fixture-a', core.BESTANDS_ACCOUNT_ID, 'fixture-b', zweitkonto]);
  await pool.query('INSERT INTO agent_identitaet_tokens (identity_id,token_offen) VALUES ($1,$2),($3,$4)',
    ['fixture-a', 'fixture-kennung-a', 'fixture-b', 'fixture-kennung-b']);
  await pool.query("INSERT INTO auth_oauth_clients (client_id,redirect_uris) VALUES ($1,$2)", ['fixture-oauth', ['http://127.0.0.1:7777/callback']]);

  const a = await issueSessionToken(null, undefined, core.BESTANDS_ACCOUNT_ID);
  const b = await issueSessionToken(null, undefined, zweitkonto);
  const oauthB = await issueAccessToken('fixture-oauth', 'mcp:tools', undefined, null, zweitkonto);
  const bearer = ({ token }) => ({ authorization: 'Bearer ' + token });
  const hash = (token) => createHash('sha256').update(token).digest('hex');
  registerAuthHook(app);
  await authRoutes(app);
  await oauthRoutes(app);
  await agentRuntimeRoutes(app);
  registerAuthHook(mcpApp);
  await mcpRoutes(mcpApp);
  app.get('/api/unbekannt', async () => ({ success: true }));
  app.get('/interner-pfad', async () => ({ success: true }));
  app.get('/*', async () => ({ ui: true }));
  app.post('/mcp/messages', async (request, reply) => {
    const { method, params } = request.body;
    if (!(await accountMcpErlaubt(request, method, params))) return reply.code(403).send();
    const jev = await rufeJev({ funktion: 'entscheidung', project: 'fixture-projekt-des-admins',
      state: {}, questions: {} }, { fetch: async () => { throw Error('Jev muss vor dem Aufruf aussteigen'); } });
    return { account: core.aktuellerAccountZugang()?.accountId, jev: jev.ok ? 'an' : jev.grund };
  });

  await t.test('Instanz-Admin und Kontonutzer werden getrennt; unbekannte Routen bleiben gesperrt', async () => {
    assert.equal(kontoDarfKlasse(await validateToken(a.token), 'instanz'), true);
    assert.equal(kontoDarfKlasse(await validateToken(b.token), 'instanz'), false);
    assert.equal(kontoDarfKlasse(await validateToken(b.token), 'gemeinsam'), true);
    assert.throws(() => core.mitAccountZugang({ accountId: zweitkonto, rolle: 'account_nutzer' },
      () => core.mitUserHerkunft('web-ui-chat', () => undefined)), /Instanz-Admin/);
    const origin = core.mitAccountZugang({ accountId: core.BESTANDS_ACCOUNT_ID, rolle: 'instanz_admin' },
      () => core.mitUserHerkunft('web-ui-chat', () => core.aktuelleUserHerkunft()));
    assert.deepEqual(origin, { akteur: 'user', kanal: 'web-ui-chat' });
    for (const token of [a, b]) {
      const gesperrt = await app.inject({ method: 'GET', url: '/api/unbekannt', headers: bearer(token) });
      assert.equal(gesperrt.statusCode, 403);
    }
    const pfad = '/interner-pfad';
    assert.equal((await app.inject({ url: pfad })).statusCode, 401);
    assert.equal((await app.inject({ url: pfad, headers: bearer(a) })).statusCode, 401);
    assert.equal((await app.inject({ url: pfad, headers: bearer(oauthB) })).statusCode, 403);
    assert.equal((await app.inject({ url: '/assets/index.js' })).statusCode, 200);
    const ohneKonto = 'fixture-unzugeordnet';
    await pool.query("INSERT INTO auth_tokens (token_hash,kind) VALUES ($1,'session')", [hash(ohneKonto)]);
    assert.equal(await validateToken(ohneKonto), null);
  });

  await t.test('P35-T46: Kontonutzer können Container freigeben; Sicht und Widerruf sind kontogebunden', async () => {
    const pfad = '/api/anbindungen/container-instanzen';
    assert.equal((await app.inject({ url: pfad, headers: bearer(b) })).statusCode, 409);
    assert.equal((await app.inject({ url: pfad })).statusCode, 401);
    assert.equal((await app.inject({ url: pfad, headers: bearer(oauthB) })).statusCode, 403);
    const ausweis = { ...bearer(b), 'x-synapse-agent-token': 'fixture-kennung-b' };
    assert.equal((await app.inject({ url: pfad, headers: ausweis })).statusCode, 403);
    await pool.query(`CREATE TABLE agent_profil_schalter (
      ebene text, project text, funktion text, aktiv boolean, gesetzt_von text, grund text, gesetzt_am timestamptz DEFAULT now()
    );
    INSERT INTO agent_profil_schalter (ebene, funktion, aktiv) VALUES ('global', 'runtime_container_instanzen', true);
    CREATE TABLE embedding_knoten (node_id text, service_token_hash text, gesperrt_vom_user boolean, capabilities jsonb);
    CREATE TABLE compute_node_policy (node_id text, ausfuehrungsfreigabe boolean, modus text, usersperre jsonb, faehigkeit_schalter jsonb);`);
    await pool.query(`ALTER TABLE agent_identitaeten ADD COLUMN project text, ADD COLUMN agent_id text;
      CREATE TABLE specialist_jobs (LIKE public.specialist_jobs INCLUDING ALL);
      CREATE TABLE agent_identitaet_wrapper_status (LIKE public.agent_identitaet_wrapper_status INCLUDING ALL);`);
    await pool.query(RUNTIME_INSTANZ_SCHEMA_SQL);
    await pool.query(RUNTIME_INSTANZ_DAEMON_SCHEMA_SQL);
    const i = await core.registriereRuntimeInstanz(core.normalisiereInstanz('synapse-runtime-fixture'), zweitkonto, {
      zustand: 'bereit', clis: { codex: 'bereit' },
    });
    const sicht = token => app.inject({ url: pfad, headers: bearer(token) });
    assert.deepEqual((await sicht(a)).json().instanzen, []);
    assert.deepEqual((await sicht(b)).json().instanzen.map(x => x.id), [i.id]);
    const freigaben = pfad + '/' + i.id + '/freigaben';
    const mut = (method, token, ziel, payload) => app.inject({
      method, url: freigaben + '/' + ziel, headers: bearer(token), payload,
    });
    assert.equal((await mut('PUT', a, zweitkonto, {rechte:['einsehen']})).statusCode, 404);
    assert.equal((await mut('PUT', b, core.BESTANDS_ACCOUNT_ID, {rechte:['einsehen']})).statusCode, 200);
    assert.deepEqual((await sicht(a)).json().instanzen.map(x => x.id), [i.id]);
    assert.equal((await app.inject({ url: freigaben, headers: bearer(a) })).statusCode, 404);
    assert.deepEqual((await app.inject({ url: freigaben, headers: bearer(b) })).json().freigaben.map(f => f.freigegeben_an),
      [core.BESTANDS_ACCOUNT_ID]);
    assert.equal((await mut('DELETE', a, core.BESTANDS_ACCOUNT_ID)).json().widerrufen, false);
    const widerruf=await mut('DELETE', b, core.BESTANDS_ACCOUNT_ID);
    assert.equal(widerruf.statusCode,200,widerruf.body);
    assert.deepEqual(widerruf.json(),{success:true,widerrufen:true,stop_auftraege:0});
    assert.deepEqual((await sicht(a)).json().instanzen, []);
  });

  await t.test('Auch der Instanz-Admin listet und widerruft hier nur eigene Sitzungen', async () => {
    for (const [eigen, fremd] of [[a, b], [b, a]]) {
      const liste = await app.inject({ method: 'GET', url: '/api/auth/sessions', headers: bearer(eigen) });
      assert.equal(liste.statusCode, 200);
      const ids = liste.json().sessions.map((s) => s.id);
      assert.ok(ids.includes(hash(eigen.token)));
      assert.ok(!ids.includes(hash(fremd.token)));
      const widerruf = await app.inject({ method: 'DELETE', url: '/api/auth/sessions/' + hash(fremd.token), headers: bearer(eigen) });
      assert.equal(widerruf.statusCode, 404);
      assert.ok(await validateToken(fremd.token));
    }
  });

  await t.test('MCP prüft Account gegen Agenten-Kennung; Jev bleibt im Projekt eines Fremdaccounts aus', async () => {
    const call = (kennung, action = 'anmelden') => app.inject({ method: 'POST', url: '/mcp/messages', headers: bearer(oauthB),
      payload: { method: 'tools/call', params: { name: 'chat', arguments: { action, agent_kennung: kennung } } } });
    assert.equal((await call('fixture-kennung-a')).statusCode, 403);
    assert.equal((await call('fixture-kennung-b', 'koordinator_liste')).statusCode, 403);
    for (const url of ['/', '/mcp/messages']) {
      const rpc = (args) => mcpApp.inject({
        method: 'POST', url, headers: bearer(oauthB), payload: { jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: 'chat', arguments: args } },
      });
      assert.equal((await rpc({ action: 'anmelden', agent_kennung: 'fixture-kennung-a' })).statusCode, 403);
      assert.equal((await rpc({ action: 'anmelden' })).statusCode, 403);
      assert.equal((await rpc({ action: 'anmelden', agent_kennung: 'fixture-kennung-b', token: 'fixture-kennung-a' })).statusCode, 403);
      assert.equal((await rpc({ action: 'koordinator_liste', agent_kennung: 'fixture-kennung-b' })).statusCode, 403);
    }
    const eigenerZugang = await call('fixture-kennung-b');
    assert.equal(eigenerZugang.statusCode, 200);
    assert.deepEqual(eigenerZugang.json(), { account: zweitkonto, jev: 'aus' });
  });

  await t.test('OAuth-Code und Rotation behalten den Account; Sperre trifft aktive Tokens', async () => {
    const verifier = 'fixture-code-verifier';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const issued = await issueAuthCode('fixture-oauth', 'http://127.0.0.1:7777/callback', 'mcp:tools', challenge, undefined, zweitkonto);
    const exchange = await app.inject({ method: 'POST', url: '/token', payload: {
      grant_type: 'authorization_code', client_id: 'fixture-oauth', code: issued.token, code_verifier: verifier,
    } });
    assert.equal(exchange.statusCode, 200);
    assert.equal((await validateToken(exchange.json().access_token)).account_id, zweitkonto);
    const refresh = await app.inject({ method: 'POST', url: '/token', payload: {
      grant_type: 'refresh_token', refresh_token: exchange.json().refresh_token,
    } });
    assert.equal(refresh.statusCode, 200);
    assert.equal((await validateToken(refresh.json().access_token)).account_id, zweitkonto);
    await pool.query('UPDATE auth_accounts SET gesperrt = true WHERE id = $1', [zweitkonto]);
    assert.equal(await validateToken(b.token), null);
    assert.equal(await validateToken(refresh.json().access_token), null);
    const erneut = await app.inject({ method: 'POST', url: '/token', payload: {
      grant_type: 'refresh_token', refresh_token: refresh.json().refresh_token,
    } });
    assert.equal(erneut.statusCode, 400);
    assert.ok(await validateToken(a.token));
  });
});
