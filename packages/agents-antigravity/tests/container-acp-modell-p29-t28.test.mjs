/**
 * P29-T28 C4 (Plan 39076): verbindeAgy setzt nach session/new das Modell per ACP session/set_model (volle agy-ID, Effort im Namen).
 * Nur simulierte Streams, kein Login, kein Netz. Muster: container-acp-p29-t3.test.mjs. Nach Build: node --test packages/agents-antigravity/tests/container-acp-modell-p29-t28.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { verbindeAgy, starteContainerAgy } from '../dist/container-acp.js';

const zugang = { mcpUrl: 'http://synapse.invalid/mcp/messages', apiBasis: 'http://synapse.invalid', kopf: { 'X-Synapse-Agent': 'probe' } };
function attrappe(setModelFehler = false) {
  const prozess = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), killAufrufe: 0,
    kill() { this.killAufrufe++; this.beendet = true; this.stdout.end(); return true; } });
  const gesehen = [];
  const antworte = (m) => prozess.beendet || prozess.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  prozess.stdin.on('data', (d) => { for (const z of String(d).split('\n').filter(Boolean)) {
    const m = JSON.parse(z); gesehen.push(m); if (!m.method) continue;
    queueMicrotask(() => {
      if (m.method === 'initialize') antworte({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } });
      else if (m.method === 'session/new') antworte({ id: m.id, result: { sessionId: 's1', models: {
        currentModelId: 'gemini-4-neon-high',
        availableModels: [
          { modelId: 'gemini-4-neon-high' }, { modelId: 'gemini-4-neon-medium' },
          { modelId: 'gemini-4-carbon-medium' }, { modelId: 'gemini-pro-orchestrator' },
        ],
      } } });
      else if (m.method === 'session/set_model') {
        if (setModelFehler) antworte({ id: m.id, error: { code: -32602, message: 'unbekannt' } });
        else { antworte({ id: m.id, result: {} }); antworte({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'config_option_update' } } }); }
      }
    });
  } });
  return { prozess, gesehen };
}

test('P29-T28 A mit Modell: set_model mit voller ID nach session/new', async () => {
  const { prozess, gesehen } = attrappe();
  const s = await verbindeAgy(prozess, '/tmp', zugang, 'gemini-4-neon-low');
  const sm = gesehen.find((m) => m.method === 'session/set_model');
  assert.deepEqual(sm?.params, { sessionId: 's1', modelId: 'gemini-4-neon-low' });
  assert.ok(gesehen.findIndex((m) => m.method === 'session/new') < gesehen.findIndex((m) => m.method === 'session/set_model'));
  s.beenden();
});

test('P29-T28 B ohne Modell: kein set_model (agy-Standard)', async () => {
  const { prozess, gesehen } = attrappe();
  const s = await verbindeAgy(prozess, '/tmp', zugang);
  assert.equal(gesehen.some((m) => m.method === 'session/set_model'), false);
  s.beenden();
});

// ahorn-Wunsch (1): nach abgelehntem set_model ist der Prozess beendet (kill aufgerufen, kein Restprozess).
test('P29-T28 C set_model abgelehnt: Start scheitert, Prozess beendet, kein stiller Rueckfall', async () => {
  const { prozess } = attrappe(true);
  await assert.rejects(() => verbindeAgy(prozess, '/tmp', zugang, 'kaputt-modell'));
  assert.ok(prozess.killAufrufe >= 1, 'kill nach abgelehntem set_model aufgerufen');
  assert.equal(prozess.beendet, true);
});

test('P35-T29: medium bleibt in der aktuellen oder gewählten Modellfamilie', async () => {
  for (const [auswahl, erwartet] of [[null, 'gemini-4-neon-medium'], ['gemini-4-carbon-high', 'gemini-4-carbon-medium']]) {
    const { prozess, gesehen } = attrappe();
    const s = await verbindeAgy(prozess, '/tmp', zugang, auswahl, { stufe: 'medium', gesperrteModelle: [] });
    assert.equal(s.modellId, erwartet);
    assert.deepEqual(gesehen.find(m => m.method === 'session/set_model').params, {sessionId: 's1', modelId: erwartet});
    s.beenden();
  }
});

test('P35-T29: nicht verfügbare oder gesperrte Variante startet keine Sitzung zum Arbeiten', async () => {
  for (const [modell, gesperrteModelle, erwartet] of [
    ['gemini-pro-orchestrator', [], 'agy_effort_nicht_verfuegbar'],
    [null, ['gemini-4-neon-medium'], 'agy_effort_modell_gesperrt'],
  ]) {
    const { prozess, gesehen } = attrappe();
    await assert.rejects(() => verbindeAgy(prozess, '/tmp', zugang, modell, { stufe: 'medium', gesperrteModelle }), { message: erwartet });
    assert.equal(gesehen.some(m => m.method === 'session/set_model'), false);
    assert.equal(prozess.beendet, true);
  }
});

test('P29-T28 D ungueltige Modell-ID wird vor dem Start abgewiesen', async () => {
  await assert.rejects(() => starteContainerAgy('/tmp', 'Agy/Bad Id'), /agy_modell_ungueltig/);
});
