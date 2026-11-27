// P24-T19 Korrektur (User 26.11.2026): Typpruefung ueber den Pruefknoten mit Wiederverwendung nach Inhalts-Hash.
// Aufruf (synapse_test): node --test packages/rest-api/tests/pruefknoten-fristen-p24-t19.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as core from '@synapse/core';
import { typenSchluessel, restFrist, vermittleTypPruefung, pruefknotenZustand, PRUEFJOB_KIND, PRUEFJOB_CAPABILITY } from '../dist/services/pruefknoten-vermittler.js';

const nachrichtMit = (budget, inhalt) => ({ typen: { engine: 'ts', auftrag: { project: 'p', diff: inhalt, budget_ms: budget } } });

test('Schluessel = Inhalt, budget_ms zaehlt nicht', () => {
  assert.equal(typenSchluessel(nachrichtMit(5000, 'a')), typenSchluessel(nachrichtMit(300000, 'a')));
  assert.notEqual(typenSchluessel(nachrichtMit(5000, 'a')), typenSchluessel(nachrichtMit(5000, 'b')));
  assert.match(typenSchluessel(nachrichtMit(1, 'a')), /^pruefjob:typen:[0-9a-f]{64}$/);
});

test('Restfrist nach Vorarbeit', () => {
  assert.equal(restFrist(1000, 5000, 3000), 3000);
});

const testDb = /synapse_test/.test(process.env.DATABASE_URL ?? '');
test('synapse_test: zweiter Aufruf gleichen Inhalts legt keinen neuen Auftrag an und bekommt das fertige Ergebnis', { skip: !testDb && 'keine Testdatenbank' }, async () => {
  const pool = core.getPool();
  const { WORK_JOBS_SCHEMA_SQL } = await import('../../core/dist/db/work-jobs-schema.js');
  await pool.query(WORK_JOBS_SCHEMA_SQL); // nur synapse_test, CREATE ... IF NOT EXISTS
  const inhalt = 'p24-t19-' + randomUUID();
  const n = nachrichtMit(5000, inhalt);
  const key = typenSchluessel(n);
  // Vorhandener, fertiger Auftrag zu diesem Inhalt (wie nach einem ersten Lauf, der am Budget endete und am Knoten fertig wurde).
  const svc = core.createWorkJobService();
  const ein = await core.speichereNutzlast({ typ: 'pruefcontainer_nachricht', nachricht: n, zeitlimit_ms: 1000 }, { richtung: 'eingabe' });
  const job = await svc.enqueue({ kind: PRUEFJOB_KIND, capability: PRUEFJOB_CAPABILITY, project: 'pruefknoten', scope: 'typen', inputRef: ein,
    resourceNeed: { cpu: 1, ram: 2048, vram: 0, gpu: false }, priority: 'interaktiv', idempotencyKey: key,
    deadline: new Date(Date.now() + 600000).toISOString() });
  const erwartet = { status: 'ok', diagnosen: [], marker: inhalt };
  const aus = await core.speichereNutzlast({ antwort: { typen: erwartet } }, { richtung: 'ausgabe', jobId: job.id }).catch(() => core.speichereNutzlast({ antwort: { typen: erwartet } }, { richtung: 'ausgabe' }));
  try {
    await pool.query("UPDATE work_jobs SET state='completed', output_ref=$2::jsonb, owner_node='test-knoten', updated_at=clock_timestamp() WHERE id=$1", [job.id, JSON.stringify(aus)]);
    const vorher = Number((await pool.query('SELECT count(*) FROM work_jobs WHERE idempotency_key LIKE $1', [key + '%'])).rows[0].count);
    const vorZaehler = pruefknotenZustand().typen_wiederverwendet ?? 0;
    const r = await vermittleTypPruefung(5000, async (rest) => nachrichtMit(rest, inhalt), null, (status, hinweis) => ({ status, hinweis }));
    const nachher = Number((await pool.query('SELECT count(*) FROM work_jobs WHERE idempotency_key LIKE $1', [key + '%'])).rows[0].count);
    assert.equal(nachher, vorher, 'kein neuer Auftrag');
    assert.equal(r.marker, inhalt, 'fertiges Ergebnis des vorhandenen Auftrags: ' + JSON.stringify(r).slice(0, 300));
    assert.equal(r.status, 'ok');
    assert.equal(pruefknotenZustand().typen_wiederverwendet, vorZaehler + 1);
  } finally {
    await pool.query('DELETE FROM work_jobs WHERE id=$1', [job.id]).catch(() => {});
  }
});

test.after(async () => { await core.getPool().end().catch(() => {}); });
