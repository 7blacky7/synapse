// P24-T18 (User 26.11.2026): Schalter runtime_server_aus - Agenten-Runtimes auf dem Synapse-Server nicht anlegen/starten.
// Aufruf (nur Testdatenbank synapse_test, DATABASE_URL aus der Synapse-Shell):
//   node --test packages/rest-api/tests/runtime-server-aus-p24-t18.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '@synapse/core';
import { pruefeRuntimeServerFreigabe, RuntimeServerAusError, runtimeServerZustand } from '../dist/services/agent-runtime/runtime-container-spez.js';

test('Katalog: runtime_server_aus bekannt und nur ausdruecklich', () => {
  assert.ok(core.NUR_AUSDRUECKLICH.includes('runtime_server_aus'));
});

test('Schalter AUS: Freigabe ohne Fehler (Bestand)', async () => {
  await pruefeRuntimeServerFreigabe('claude', async () => false);
  assert.equal(runtimeServerZustand().letzter.gesperrt, false);
});

test('Schalter AN: Start/Anlage wird mit klarer Meldung abgelehnt', async () => {
  const vorher = runtimeServerZustand().gesperrt;
  await assert.rejects(pruefeRuntimeServerFreigabe('codex', async () => true), (e) => {
    assert.ok(e instanceof RuntimeServerAusError);
    assert.equal(e.code, 'runtime_server_aus');
    assert.match(e.message, /codex/);
    return true;
  });
  assert.equal(runtimeServerZustand().gesperrt, vorher + 1);
});

test('Testdatenbank: Schalter global AN/AUS ueber den echten Lesepfad', { skip: !/synapse_test/.test(process.env.DATABASE_URL ?? '') && 'keine Testdatenbank' }, async () => {
  const pool = core.getPool();
  try {
    // Standard AUS (keine Zeile in der Testdatenbank) -> Bestand, Server-Runtimes erlaubt.
    assert.equal(await core.knotenAuftragSchalter('runtime_server_aus'), false);
  } finally {
    await pool.end().catch(() => {});
  }
});
