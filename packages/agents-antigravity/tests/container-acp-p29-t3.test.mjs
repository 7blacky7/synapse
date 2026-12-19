/**
 * P29-T3 · container-acp.ts (verbindeAgy/agyUmgebung) für runtime.ts.
 * ACP 1 laut Probe 8bc1ad02, private Kanäle laut ca6a8ce4. Nur simulierte
 * Streams, kein Login, kein Provider, keine DB, kein KI-Browser. Nach Build.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { agyUmgebung, verbindeAgy } from '../dist/container-acp.js';

const ort = 'P29-T3 container-acp.ts verbindeAgy';
const zugang = { mcpUrl: 'http://synapse.invalid/mcp/messages', apiBasis: 'http://synapse.invalid',
  kopf: { 'X-Synapse-Agent': 'probe' } };

function attrappe(id, fall = 'ok') {
  const prozess = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(),
    kill() { this.beendet = true; this.stdout.end(); return true; },
  });
  const gesehen = [];
  const antworte = m => prozess.beendet || prozess.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  prozess.stdin.on('data', daten => {
    const m = JSON.parse(String(daten));
    gesehen.push(m);
    if (!m.method) return;
    queueMicrotask(() => {
      if (m.method === 'initialize') {
        antworte({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: fall !== 'kein-http' } } } });
      } else if (m.method === 'session/new') {
        if (fall === 'auth') return antworte({ id: m.id, error: {
          code: -32000, message: 'Authentication required', data: 'interne Diagnose'
        } });
        if (fall === 'anderer-startfehler') return antworte({ id: m.id, error: {
          code: -32000, message: 'Worker unavailable'
        } });
        antworte({ id: m.id, result: { sessionId: id } });
      } else if (m.method === 'session/prompt') {
        if (fall === 'ende') return prozess.emit('close', 1);
        if (fall === 'rpc') return antworte({ id: m.id, error: { code: -1, message: 'Testdiagnose' } });
        if (fall === 'kaputt') return prozess.stdout.write('ungueltig\n');
        antworte({ id: 101, method: 'session/request_permission', params: { sessionId: id } });
        antworte({ id: 102, method: 'fs/read_text_file', params: { sessionId: id } });
        for (const text of [id, m.params.prompt[0].text]) {
          antworte({ method: 'session/update', params: {
            sessionId: fall === 'fremd' ? 'fremd' : id,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
          } });
        }
        antworte({ id: m.id, result: { stopReason: fall === 'abbruch' ? 'cancelled' : 'end_turn' } });
      }
    });
  });
  return { prozess, gesehen, bereit: verbindeAgy(prozess, '/projekt', zugang) };
}

test(ort + ' · zwei Wrapper mit Folgeturns und eigener Session', async t => {
  const a = attrappe('A'), b = attrappe('B');
  const [eins, zwei] = await Promise.all([a.bereit, b.bereit]);
  t.after(() => { eins.beenden(); zwei.beenden(); });
  for (const frage of ['1', '2']) {
    const antworten = await Promise.all([eins.prompt(frage, () => {}), zwei.prompt(frage, () => {})]);
    assert.deepEqual(antworten, ['A' + frage, 'B' + frage], ort + ' Antwort je Sitzungs-ID, Turn ' + frage);
  }
  for (const [id, probe] of [['A', a], ['B', b]]) {
    const { gesehen } = probe;
    assert.deepEqual(gesehen.filter(m => m.method).map(m => m.method),
      ['initialize', 'session/new', 'session/prompt', 'session/prompt'], ort + ' Reihenfolge ' + id);
    assert.deepEqual(gesehen[1].params, { cwd: '/projekt', mcpServers: [
      { type: 'http', name: 'synapse', url: zugang.mcpUrl, headers: [{ name: 'X-Synapse-Agent', value: 'probe' }] },
    ] }, ort + ' nur Synapse-HTTP ' + id);
    assert.deepEqual(gesehen.filter(m => m.method === 'session/prompt').map(m => m.params.sessionId),
      [id, id], ort + ' Ziel der Folgefrage ' + id);
    // Keine stillschweigende Zustimmung, auch wenn ACP eine Aktion anfordert.
    assert.equal(gesehen.find(m => m.id === 101)?.result.outcome.outcome, 'cancelled', ort + ' Zustimmung ' + id);
    assert.equal(gesehen.find(m => m.id === 102)?.error.code, -32601, ort + ' Dateizugriff ' + id);
  }
});

for (const [fall, erwartet] of Object.entries({
  'kein-http': 'agy_acp_http_fehlt', fremd: 'agy_acp_fremde_sitzung', ende: 'agy_acp_beendet',
  rpc: 'agy_acp_antwortfehler', kaputt: 'agy_acp_protokoll', abbruch: 'agy_acp_turn_unvollstaendig_cancelled',
})) {
  test(ort + ' · ' + fall + ' beendet Kanal ohne Weitergabe von Diagnosen', async () => {
    const a = attrappe('A', fall);
    await assert.rejects(async () => (await a.bereit).prompt('Frage', () => {}),
      { message: erwartet }, ort + ' Sitzung A ' + fall);
    assert.equal(a.prozess.beendet, true, ort + ' Sitzungsende A ' + fall);
  });
}

test('P35-T28 (#48345): nur bestätigtes ACP meldet fehlende Anmeldung', async () => {
  const auth = attrappe('auth', 'auth');
  await assert.rejects(auth.bereit, { message: 'agy_anmeldung_fehlt' });
  assert.equal(auth.prozess.beendet, true);
  const anderer = attrappe('anderer', 'anderer-startfehler');
  await assert.rejects(anderer.bereit, { message: 'agy_acp_antwortfehler' });
  assert.equal(anderer.prozess.beendet, true);
});

test('P29-T3 container-acp.ts agyUmgebung · keine Provider- oder Wrapper-Zugänge im Kind', () => {
  const env = agyUmgebung({ HOME: '/probe', PATH: '/bin', GOOGLE_API_KEY: 'test', GEMINI_API_KEY: 'test',
    SYNAPSE_AGENT_TOKEN: 'test', SYNAPSE_HAUPTAGENT_MCP_BEARER: 'test', SYNAPSE_PLATTFORM_LAUF: 'test' });
  assert.deepEqual(Object.keys(env).filter(k => env[k] !== undefined).sort(), ['HOME', 'PATH'],
    'P29-T3 container-acp.ts agyUmgebung · erlaubte Variablennamen');
});
