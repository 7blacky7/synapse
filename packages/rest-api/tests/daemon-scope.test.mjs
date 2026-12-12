/** P31-T6: Fastify.inject mit Fake-PG, ohne Live-Tokens oder Netzwerkzugriffe. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';

const fixtureUrl = 'postgresql://fixture:fixture@127.0.0.1:5433/synapse_test';
process.env.DATABASE_URL = fixtureUrl;
process.env.SYNAPSE_DATABASE_URL = fixtureUrl;
process.env.SYNAPSE_API_FEATURE_CATALOG = 'asset_sync';
process.env.SYNAPSE_API_FEATURES = 'asset_sync';
process.env.SYNAPSE_INTERN_TOOL = '0';
delete process.env.SYNAPSE_AUTH_DISABLED;

const Fastify = createRequire(new URL('../package.json', import.meta.url))('fastify');
const core = await import('../../core/dist/index.js');
const { registerAuthHook } = await import('../dist/middleware/auth-hook.js');
const { registerProjectRestoreRoutes } = await import('../dist/routes/project-restore.js');
const { internDaemonRoutes } = await import('../dist/routes/intern-daemon.js');
const { authRoutes } = await import('../dist/routes/auth.js');

const hash = (token) => createHash('sha256').update(token).digest('hex');
const gebunden = 'fixture-daemon-gebunden';
const offen = 'fixture-daemon-ungebunden';
const host = 'fixture-pc';
const bindung = '/api/project-init/restore/host-binding';
const tokens = new Map([
  [hash(gebunden), { kind: 'service', scope: 'daemon:fixture-label' }],
  [hash(offen), { kind: 'service', scope: 'daemon:fixture-label' }],
]);
const hosts = new Map([[hash(gebunden), host]]);
const audit = [];
let beobachtung = true;
const pool = core.getPool();
const original = pool.query;
pool.query = async (abfrage, args = []) => {
  const sql = typeof abfrage === 'string' ? abfrage : abfrage.text;
  if (sql.includes('UPDATE auth_tokens')) {
    const row = tokens.get(args[0]);
    return { rows: row ? [{ ...row, token_hash: args[0] }] : [] };
  }
  if (sql.includes('FROM daemon_restore_host_bindings')) {
    const hostname = hosts.get(args[0]);
    return { rows: hostname ? [{ hostname }] : [] };
  }
  if (sql.includes('INSERT INTO auth_tokens')) {
    tokens.set(args[0], { kind: args[1], scope: args[3] });
    return { rows: [] };
  }
  if (sql.includes('SELECT confirmed_at FROM auth_totp')) return { rows: [{ confirmed_at: new Date() }] };
  if (sql.includes('FROM agent_profil_schalter')) {
    return { rows: beobachtung ? [] : [{
      ebene: 'global', funktion: 'auth_scope_beobachtung', aktiv: false, gesetzt_am: new Date(),
    }] };
  }
  if (sql.includes('INSERT INTO tool_calls')) {
    if (args[3] === 'auth' && args[4] === 'scope_beobachtung') audit.push(JSON.parse(args[9]));
    return { rows: [] };
  }
  throw new Error('Unerwartete Datenbankabfrage');
};

async function appStarten() {
  const app = Fastify({ logger: false });
  registerAuthHook(app);
  app.get('/api/projects/:project/assets/:id', async () => ({ success: true }));
  app.get('/api/projects/:project/events', async () => ({ success: true }));
  app.post('/mcp/messages', async () => ({ success: true }));
  app.post('/api/claude/pre-tool-use', async () => ({ success: true }));
  await authRoutes(app);
  await internDaemonRoutes(app);
  await registerProjectRestoreRoutes(app, {
    verifyTotp: async (code) => code === 'fixture-totp',
    service: {
      daemonHost: async (key) => hosts.get(key) ?? null,
      bindDaemonHost: async (key, hostname) => {
        if (hosts.has(key) && hosts.get(key) !== hostname) throw new core.ProjectRestoreError('host_verboten', 409);
        hosts.set(key, hostname);
        return hosts.get(key);
      },
    },
  });
  return app;
}

const call = (app, method, url, token, payload) => app.inject({
  method, url, headers: { authorization: 'Bearer ' + token, [core.API_CONTRACT_HEADER]: '1' },
  ...(payload ? { payload } : {}),
});

test('S2 A+B: Hostbindung ist Pflicht, bisherige Wege bleiben messbar', async () => {
  const app = await appStarten();
  const assetUrl = '/api/projects/fixture-project/assets/fixture-asset?wert=fixture-query';
  const mcpPayload = { jsonrpc: '2.0', method: 'tools/call', params: { name: 'asset_intel', arguments: { name: 'fixture-body' } } };
  try {
    assert.equal((await call(app, 'GET', assetUrl, offen)).statusCode, 403);
    assert.equal((await call(app, 'POST', '/mcp/messages', offen, mcpPayload)).statusCode, 403);
    const sse = '/api/projects/fixture-project/events?sse_token=';
    assert.equal((await call(app, 'GET', sse + offen, offen)).statusCode, 403);
    assert.equal((await call(app, 'GET', '/api/auth/status', offen)).json().authenticated, false);
    assert.equal((await call(app, 'POST', '/api/auth/service-token', offen, { node_id: 'fixture-gpu' })).statusCode, 403);

    assert.equal((await call(app, 'GET', bindung, offen)).json().hostname, null);
    assert.equal((await call(app, 'POST', bindung, offen, { hostname: 'fixture-zweitrechner' })).statusCode, 403);
    assert.equal((await call(app, 'POST', bindung, offen, { hostname: 'fixture-zweitrechner', code: 'fixture-totp' })).statusCode, 200);
    assert.equal((await call(app, 'POST', bindung, offen, { hostname: 'fixture-zweitrechner' })).statusCode, 200);
    assert.equal((await call(app, 'POST', bindung, offen, { hostname: host })).statusCode, 409);

    assert.equal((await call(app, 'GET', assetUrl, gebunden)).statusCode, 200);
    assert.equal((await call(app, 'POST', '/mcp/messages', gebunden, mcpPayload)).statusCode, 200);
    assert.equal((await call(app, 'POST', '/api/claude/pre-tool-use', gebunden, {})).statusCode, 200);
    assert.equal((await call(app, 'GET', '/api/intern/daemon/befehle?host=fixture-fremd', gebunden)).statusCode, 403);
    assert.equal((await call(app, 'POST', '/api/intern/daemon/antwort', gebunden, { host: 'fixture-fremd' })).statusCode, 403);
    const gpu = await call(app, 'POST', '/api/auth/service-token', gebunden, { node_id: 'fixture-gpu' });
    assert.equal(gpu.statusCode, 200);
    const wrapper = await call(app, 'POST', '/api/auth/service-token', gebunden, { wrapper_agent: 'fixture-wrapper' });
    assert.equal(wrapper.statusCode, 200);
    assert.equal((await call(app, 'POST', '/api/auth/service-token', wrapper.json().token, { wrapper_agent: 'fixture-wrapper' })).statusCode, 200);
    assert.equal((await call(app, 'POST', '/api/auth/service-token', gebunden, { label: 'fixture-mehr' })).statusCode, 403);
  } finally {
    await app.close();
  }
  const gruppen = audit.flatMap((e) => e.gruppen);
  assert.ok(gruppen.some((g) => g.route === '/api/projects/:project/assets/:id' && g.scope === 'daemon:*' && g.anzahl === 2));
  assert.ok(gruppen.some((g) => g.route === '/mcp/messages' && g.mcp === 'asset_intel'));
  assert.ok(gruppen.some((g) => g.route === '/api/claude/pre-tool-use' && g.daemon_kandidat));
  assert.ok(gruppen.some((g) => g.ausgabe === 'compute-node:*'));
  assert.ok(gruppen.some((g) => g.ausgabe === 'wrapper:*'));
  const serialisiert = JSON.stringify(gruppen);
  for (const wert of [gebunden, offen, 'fixture-label', 'fixture-project', 'fixture-asset', 'fixture-query', 'fixture-body', 'fixture-wrapper']) {
    assert.equal(serialisiert.includes(wert), false);
  }
  const vorher = audit.length;
  beobachtung = false;
  const aus = await appStarten();
  try { assert.equal((await call(aus, 'GET', assetUrl, gebunden)).statusCode, 200); }
  finally { await aus.close(); }
  assert.equal(audit.length, vorher);
});

test.after(async () => {
  pool.query = original;
  await core.closePool();
});
