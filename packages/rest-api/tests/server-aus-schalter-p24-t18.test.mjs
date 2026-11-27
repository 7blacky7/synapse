// P24-T18 Folge (User 26.11.2026 21:00): Schalter workspace_server_aus (global+projekt) und reverse_server_aus (global).
// Aufruf (nur Testdatenbank synapse_test): node --test packages/rest-api/tests/server-aus-schalter-p24-t18.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '@synapse/core';
import { pruefeWorkspaceServerFreigabe, pruefeReverseServerFreigabe, ServerAusError, serverAusZustand } from '../dist/services/server-aus-schalter.js';

const aus = { aus: false, ebene: null };

test('Katalog: beide Schalter bekannt und nur ausdruecklich', () => {
  for (const f of ['workspace_server_aus', 'reverse_server_aus']) assert.ok(core.NUR_AUSDRUECKLICH.includes(f), f);
});

test('workspace: AUS = Bestand, global AN sperrt, projekt AN sperrt nur dieses Projekt', async () => {
  await pruefeWorkspaceServerFreigabe('p1', async () => aus);
  await assert.rejects(pruefeWorkspaceServerFreigabe('p1', async () => ({ aus: true, ebene: 'global' })),
    (e) => e instanceof ServerAusError && e.code === 'workspace_server_aus' && e.ebene === 'global');
  const nurP2 = async (_f, p) => (p === 'p2' ? { aus: true, ebene: 'projekt' } : aus);
  await pruefeWorkspaceServerFreigabe('p1', nurP2);
  await assert.rejects(pruefeWorkspaceServerFreigabe('p2', nurP2), (e) => e.ebene === 'projekt');
  assert.equal(serverAusZustand().workspace_server_aus.gesperrt, 2);
});

test('reverse: nur global, AN sperrt', async () => {
  await pruefeReverseServerFreigabe(async (_f, p) => { assert.equal(p, null); return aus; });
  await assert.rejects(pruefeReverseServerFreigabe(async () => ({ aus: true, ebene: 'global' })), (e) => e.code === 'reverse_server_aus');
});

test('Testdatenbank: echter Lesepfad, Standard AUS', { skip: !/synapse_test/.test(process.env.DATABASE_URL ?? '') && 'keine Testdatenbank' }, async () => {
  try {
    assert.deepEqual(await core.serverAusSchalter('workspace_server_aus', 'synapse'), { aus: false, ebene: null });
    assert.deepEqual(await core.serverAusSchalter('reverse_server_aus'), { aus: false, ebene: null });
  } finally {
    await core.getPool().end().catch(() => {});
  }
});
