// P24-T23 Schritt 2b Teil A (Entwurf thought 8620f3ee): KnotenZugriff, OrtZugriff, Vermittler-Freigabe, Geheimnisse, Schema 184.
// Fake-Auftraege ohne Knoten und ohne Docker; der DB-Test nur mit Testdatenbank synapse_test (DATABASE_URL aus der Synapse-Shell).
//   node --test packages/rest-api/tests/runtime-knoten-api-p24-t23.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '@synapse/core';
import { KnotenZugriff, OrtZugriff, GesperrtZugriff, setzeRuntimeOrt } from '../dist/services/agent-runtime/knoten-zugriff.js';
import { LokalDockerZugriff, KNOTEN_API_PLATZHALTER } from '../dist/services/agent-runtime/container-zugriff.js';
import { autorisiereRuntimeJob, legeRuntimeGeheimnisAb, holeRuntimeGeheimnis, RuntimeKnotenFehler, runtimeAuftrag }
  from '../dist/services/runtime-knoten-vermittler.js';
import { runtimeContainerSpez } from '../dist/services/agent-runtime/runtime-container-spez.js';
import { persistentRuntimeBinds } from '../dist/services/agent-runtime/codex-driver.js';

const WERTE = async () => ({ knoten_container_memory_mb: 1536, knoten_container_cpu_kerne: 4, container_pids_limit: 256, container_tmpfs_mb: 256, cli_behalten: 4, knoten_op_frist_ms: 120000 });
const mitDb = /synapse_test/.test(process.env.DATABASE_URL ?? '');

function knoten(antworten) {
  const auftraege = [];
  const z = new KnotenZugriff('knoten-1', 'claude', {
    werte: WERTE,
    auftrag: async (a) => { auftraege.push(a); const f = antworten[a.nachricht.op]; return typeof f === 'function' ? f(a) : (f ?? { ok: true }); },
  });
  return { z, auftraege };
}

test('KnotenZugriff: inspiziere meldet fehlenden Container wie Docker, sonst info', async () => {
  const { z } = knoten({ zustand: (a) => (a.nachricht.name === 'weg' ? { ok: false, fehlt: true } : { ok: true, info: { Id: 'x', State: { Running: true } } }) });
  await assert.rejects(z.inspiziere('weg'), /no such container/i);
  assert.equal((await z.inspiziere('synapse-runtime-claude')).Id, 'x');
  assert.equal(z.art, 'knoten');
  assert.equal(z.lokalerDocker(), null);
});

test('KnotenZugriff: legeAn nur Agent-Runtime-Image, Grenzen aus den Knoten-Einstellwerten', async () => {
  const { z, auftraege } = knoten({ anlegen: { ok: true, id: 'abc' } });
  const root = '/mnt/z/dockdata/synapse-agent-runtime/claude';
  const spez = runtimeContainerSpez('claude', { containerName: 'synapse-runtime-claude', image: 'synapse-agent-runtime:t1', root, binds: persistentRuntimeBinds(root) },
    { container_memory_mb: 2048, container_pids_limit: 256, container_tmpfs_mb: 256, cli_behalten: 3 });
  assert.deepEqual(await z.legeAn(spez), { id: 'abc' });
  const p = auftraege[0].nachricht.parameter;
  assert.equal(auftraege[0].lang, true);
  assert.deepEqual(p, { runtime: 'claude', name: 'synapse-runtime-claude', image: 'synapse-agent-runtime:t1', logische_root: root, memory_mb: 1536, cpu: 4, pids: 256, tmpfs_mb: 256, cli_behalten: 3 });
  await assert.rejects(z.legeAn({ name: 'synapse-runtime-claude', Image: 'node:22-bookworm-slim', Labels: {} }), /nur das Agent-Runtime-Image/);
});

test('KnotenZugriff: execCapture mit Watchdog im Container, Exit 124 -> probe_timeout, Knoten-Frist -> transport', async () => {
  const { z, auftraege } = knoten({ exec: { ok: true, exitCode: 0, stdout: 'claude 1.0', stderr: '' } });
  const r = await z.execCapture('synapse-runtime-claude', ['claude', '--version'], ['HOME=/root'], 5000);
  assert.equal(r.stdout, 'claude 1.0');
  assert.equal(auftraege[0].nachricht.cmd[0], '/usr/local/bin/node');
  assert.deepEqual(auftraege[0].nachricht.cmd.slice(-2), ['claude', '--version']);
  const t = knoten({ exec: { ok: true, exitCode: 124, stdout: '', stderr: '' } });
  await assert.rejects(t.z.execCapture('synapse-runtime-claude', ['x'], [], 1000), (e) => e.code === 'probe_timeout' && e.art === 'container_watchdog');
  const f = new KnotenZugriff('knoten-1', 'claude', { werte: WERTE, auftrag: async () => { throw new RuntimeKnotenFehler('runtime_knoten_frist', 'zu langsam'); } });
  await assert.rejects(f.execCapture('synapse-runtime-claude', ['x'], [], 1000), (e) => e.code === 'probe_timeout' && e.art === 'transport');
});

test('KnotenZugriff: execMitEingabe - stdin nur als Geheimnis, nie in der Nachricht', async () => {
  const { z, auftraege } = knoten({ exec_eingabe: { ok: true, exitCode: 0 } });
  const r = await z.execMitEingabe('synapse-runtime-claude', { cmd: ['node', '-e', 'x'], eingabe: Buffer.from('{"synapse_api_token":"GEHEIM"}'), demux: true, apiBasisErsetzen: true });
  assert.equal(r.exitCode, 0);
  assert.ok(!JSON.stringify(auftraege[0].nachricht).includes('GEHEIM'));
  assert.equal(auftraege[0].geheimnis.toString(), '{"synapse_api_token":"GEHEIM"}');
  assert.equal(auftraege[0].nachricht.api_basis_ersetzen, true);
  assert.equal(KNOTEN_API_PLATZHALTER, '${SYNAPSE_KNOTEN_API_BASIS}');
});

test('KnotenZugriff: Beobachtung aus dem Heartbeat ohne Auftrag', async () => {
  const cfg = { containerName: 'synapse-runtime-claude', image: 'synapse-agent-runtime:t1' };
  const mit = (s) => new KnotenZugriff('knoten-1', 'claude', { stand: async () => s, auftrag: async () => { throw new Error('kein Auftrag erwartet'); } });
  const lauf = { vorhanden: true, name: 'synapse-runtime-claude', running: true };
  assert.equal((await mit(null).beobachteAusHeartbeat(cfg)).container, 'fehler');
  assert.equal((await mit({ frisch: false, faehig: true, container: null }).beobachteAusHeartbeat(cfg)).container, 'fehler');
  assert.equal((await mit({ frisch: true, faehig: true, container: { vorhanden: false } }).beobachteAusHeartbeat(cfg)).container, 'fehlt');
  assert.equal((await mit({ frisch: true, faehig: true, container: lauf }).beobachteAusHeartbeat(cfg)).container, 'laeuft');
  assert.equal((await mit({ frisch: true, faehig: true, container: { ...lauf, running: false } }).beobachteAusHeartbeat(cfg)).container, 'gestoppt');
  assert.equal((await mit({ frisch: true, faehig: true, container: { ...lauf, name: 'anderer' } }).beobachteAusHeartbeat(cfg)).container, 'fremd');
  assert.equal((await mit({ frisch: true, faehig: true, container: lauf }).beobachteAusHeartbeat(cfg)).prozess, 'unbekannt');
});

test('OrtZugriff: Lesefehler -> lokal, knoten+Schalter AUS -> klare Ablehnung, knoten+AN -> Knoten-Zugriff (gepuffert)', async () => {
  const lokal = new LokalDockerZugriff({ ping: async () => {}, getContainer: () => ({}) });
  const a = new OrtZugriff('claude', lokal, { leseOrt: async () => { throw new Error('Spalte fehlt'); } });
  assert.equal(await a.aufloesen(), 'lokal');
  const b = new OrtZugriff('claude', lokal, { leseOrt: async () => ({ ort: 'knoten', knoten_id: 'k1' }), schalter: async () => false });
  assert.equal(await b.aufloesen(), 'knoten');
  await assert.rejects(b.ping(), (e) => e.code === 'runtime_knoten_aus');
  assert.equal(b.lokalerDocker(), null);
  const erzeugt = [];
  const c = new OrtZugriff('codex', lokal, { leseOrt: async () => ({ ort: 'knoten', knoten_id: 'k2' }), schalter: async () => true,
    knoten: (id, r) => { erzeugt.push(id + ':' + r); return new GesperrtZugriff(r, 'test'); } });
  assert.equal(await c.aufloesen(), 'knoten');
  await c.aufloesen();
  assert.deepEqual(erzeugt, ['k2:codex']);
});

test('Vermittler: nur der Ziel-Knoten mit Faehigkeit und Schalter AN bekommt den Auftrag', async () => {
  const node = { node_id: 'k1', capabilities: [{ id: 'agent_runtime', parameters: {} }], cpu_cores: 8, system_memory_mb: 16000 };
  const job = { kind: 'runtime_auftrag', capability: 'agent_runtime', scope: 'knoten:k1' };
  assert.ok(await autorisiereRuntimeJob(node, job, null, async () => true));
  assert.equal(await autorisiereRuntimeJob(node, job, null, async () => false), null);
  assert.equal(await autorisiereRuntimeJob(node, { ...job, scope: 'knoten:k2' }, null, async () => true), null);
  assert.equal(await autorisiereRuntimeJob({ ...node, capabilities: [] }, job, null, async () => true), null);
  assert.equal(await autorisiereRuntimeJob(node, { ...job, kind: 'pruefjob' }, null, async () => true), null);
});

test('Geheimnis: nur einmal abrufbar', () => {
  legeRuntimeGeheimnisAb('job-1', Buffer.from('x'));
  assert.equal(holeRuntimeGeheimnis('job-1').toString(), 'x');
  assert.equal(holeRuntimeGeheimnis('job-1'), null);
  assert.equal(holeRuntimeGeheimnis('job-unbekannt'), null);
});

test('P35-T33 (#48378): runtime_knoten nur ausdrücklich, Knoten-Standard ohne RAM-Limit und mit 4 Kernen', () => {
  assert.ok(core.NUR_AUSDRUECKLICH.includes('runtime_knoten'));
  assert.equal(core.RUNTIME_UEBERWACHUNG_EINSTELLUNGEN.knoten_container_memory_mb.standard, 0);
  assert.equal(core.RUNTIME_UEBERWACHUNG_EINSTELLUNGEN.knoten_container_cpu_kerne.standard, 4);
});

test('Testdatenbank: Schema 184 idempotent, Ort nur mit Schalter/Faehigkeit, Auftrag bei Schalter AUS abgelehnt', { skip: !mitDb && 'keine Testdatenbank' }, async () => {
  const pool = core.getPool();
  try {
    await pool.query(core.RUNTIME_KNOTEN_SCHEMA_SQL);
    await pool.query(core.RUNTIME_KNOTEN_SCHEMA_SQL);
    const sp = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='agent_runtime_instances' AND column_name IN ('ort','knoten_id') ORDER BY 1");
    assert.deepEqual(sp.rows.map((z) => z.column_name), ['knoten_id', 'ort']);
    await assert.rejects(setzeRuntimeOrt('claude', 'knoten', 'k1', { schalter: async () => false }), (e) => e.code === 'runtime_knoten_aus');
    await assert.rejects(setzeRuntimeOrt('claude', 'knoten', 'k1', { schalter: async () => true, stand: async () => ({ frisch: true, faehig: false, container: null }) }), /agent_runtime/);
    await assert.rejects(runtimeAuftrag({ nodeId: 'k1', runtime: 'claude', nachricht: { op: 'ping' } }), (e) => e.code === 'runtime_knoten_aus');
  } finally {
    await pool.end().catch(() => {});
  }
});
