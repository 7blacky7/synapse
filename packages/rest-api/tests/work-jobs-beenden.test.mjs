// work_jobs_beenden (User 26.11.2026 21:30/21:45): zweistufig, nur haengend seit X Min, Rechte, nie DELETE, Audit. Nur synapse_test.
// Aufruf: node --test packages/rest-api/tests/work-jobs-beenden.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as core from '@synapse/core';
import { fuehreWorkJobsAus } from '../../core/dist/services/intern-work-jobs.js';

const testDb = /synapse_test/.test(process.env.DATABASE_URL ?? '');
const KIND = 'testjob_' + randomUUID().slice(0, 8);
const LEASE = "owner_node='test-knoten', boot_generation=gen_random_uuid(), owner_auth_hash='x', claim_token=gen_random_uuid(), resource_domain='test'";

test('work_jobs_beenden: Vorschau+bestaetigung, nur haengend >= X Min, gueltige Lease nie, Rechte, expired statt DELETE, Audit', { skip: !testDb && 'keine Testdatenbank' }, async () => {
  const pool = core.getPool();
  const { WORK_JOBS_SCHEMA_SQL } = await import('../../core/dist/db/work-jobs-schema.js');
  await pool.query(WORK_JOBS_SCHEMA_SQL);
  const svc = core.createWorkJobService();
  const ein = await core.speichereNutzlast({ x: 1 }, { richtung: 'eingabe' });
  const neu = async () => (await svc.enqueue({ kind: KIND, capability: 'testcap', project: 'testprojekt', scope: 's', inputRef: ein,
    resourceNeed: { cpu: 1, ram: 1, vram: 0, gpu: false }, priority: 'hintergrund', idempotencyKey: 'test:' + randomUUID(),
    deadline: new Date(Date.now() + 600000).toISOString() })).id;
  const [haengt, pendingAlt, frischAbgelaufen, gueltig, frisch] = [await neu(), await neu(), await neu(), await neu(), await neu()];
  try {
    await pool.query(`UPDATE work_jobs SET state='leased', ${LEASE}, lease_until=now()-interval '1 hour', updated_at=now()-interval '1 hour' WHERE id=$1`, [haengt]);
    await pool.query("UPDATE work_jobs SET deadline=now()-interval '1 hour', updated_at=now()-interval '1 hour' WHERE id=$1", [pendingAlt]);
    // Lease abgelaufen, aber Fortschritt vor 2 Minuten -> noch NICHT haengend (Schwelle 10 Min)
    await pool.query(`UPDATE work_jobs SET state='leased', ${LEASE}, lease_until=now()-interval '1 minute', updated_at=now()-interval '2 minutes' WHERE id=$1`, [frischAbgelaufen]);
    // gueltige Lease, Frist abgelaufen und alt -> nie Kandidat
    await pool.query(`UPDATE work_jobs SET state='leased', ${LEASE}, lease_until=now()+interval '1 hour', deadline=now()-interval '1 hour', updated_at=now()-interval '1 hour' WHERE id=$1`, [gueltig]);
    const v = await fuehreWorkJobsAus('work_jobs_beenden', { work_kind: KIND }, 'claude-test');
    assert.equal(v.success, true, JSON.stringify(v));
    assert.deepEqual(v.jobs.map((j) => j.id).sort(), [haengt, pendingAlt].sort());
    assert.match(v.bestaetigung, /^[0-9a-f]{24}$/);
    // Rechte: Subagent/Spezialist ohne Freigabe abgewiesen
    for (const wer of ['claude-test', 'spezialist-x']) {
      const r = await fuehreWorkJobsAus('work_jobs_beenden', { work_kind: KIND, ausfuehren: true, bestaetigung: v.bestaetigung }, wer);
      assert.equal(r.error, 'nicht_erlaubt', wer);
    }
    // ohne bzw. mit falscher bestaetigung: nichts
    assert.equal((await fuehreWorkJobsAus('work_jobs_beenden', { work_kind: KIND, ausfuehren: true }, 'koordinator')).error, 'bestaetigung_fehlt');
    assert.equal((await fuehreWorkJobsAus('work_jobs_beenden', { work_kind: KIND, minuten: 1, ausfuehren: true, bestaetigung: v.bestaetigung }, 'koordinator')).error, 'bestaetigung_veraltet');
    const a = await fuehreWorkJobsAus('work_jobs_beenden', { work_kind: KIND, ausfuehren: true, bestaetigung: v.bestaetigung, grund: 'Test' }, 'koordinator');
    assert.equal(a.beendet, 2, JSON.stringify(a));
    const st = Object.fromEntries((await pool.query('SELECT id::text, state, error_code FROM work_jobs WHERE kind=$1', [KIND])).rows.map((r) => [r.id, r]));
    assert.equal(Object.keys(st).length, 5, 'nichts geloescht');
    assert.equal(st[haengt].state, 'expired'); assert.equal(st[haengt].error_code, 'lease_abgelaufen');
    assert.equal(st[pendingAlt].state, 'expired');
    assert.equal(st[frischAbgelaufen].state, 'leased', 'Fortschritt juenger als 10 Min bleibt');
    assert.equal(st[gueltig].state, 'leased', 'gueltige Lease bleibt');
    assert.equal(st[frisch].state, 'pending');
    const au = (await pool.query("SELECT detail FROM work_job_audit WHERE event='manuell_beendet' AND job_id = ANY($1::uuid[])", [[haengt, pendingAlt]])).rows;
    assert.equal(au.length, 2);
    assert.equal(au[0].detail.wer, 'koordinator'); assert.equal(au[0].detail.grund, 'Test');
    // P24-T21 Einstellwert: Subagent darf nicht setzen; Koordinator setzt 1 Min -> frischAbgelaufen (2 Min alt) wird Kandidat
    assert.equal((await fuehreWorkJobsAus('work_jobs_beenden', { einstellen: true, minuten: 1, grund: 'Testeinstellung P24-T21' }, 'claude-test')).error, 'nicht_erlaubt');
    const e = await fuehreWorkJobsAus('work_jobs_beenden', { einstellen: true, minuten: 1, grund: 'Testeinstellung P24-T21' }, 'koordinator');
    assert.equal(e.einstellung.quelle, 'einstellung', JSON.stringify(e));
    const v2 = await fuehreWorkJobsAus('work_jobs_beenden', { work_kind: KIND }, 'claude-test');
    assert.equal(v2.minuten_quelle, 'einstellung');
    assert.deepEqual(v2.jobs.map((j) => j.id), [frischAbgelaufen]);
    // P24-T21 Freigabe je Kennung (Profil-Schalter-Ziel identitaet): Subagent MIT Freigabe darf, abgelaufene Freigabe nicht.
    await pool.query("DELETE FROM warteschlangen_altbestand_einstellungen WHERE name='work_jobs_haengt_minuten'");
    const P = 'wjtest_' + randomUUID().slice(0, 6), ID = 'id-wj-' + randomUUID().slice(0, 6);
    const BEZUG = { modus: 'beide', standard: 'alt', quelle: 'standard', bis: null, letzter_fehler: null };
    const principal = { art: 'identity', project: P, agent_id: 'sub-wj', identity_id: ID, rolle: 'subagent', modell: null, context_epoch: 0, lauf_id: null };
    const alsSub = (fn) => core.mitAgentAufrufKontext({ bezug: BEZUG, principal }, fn);
    const offen = await neu();
    await pool.query(`UPDATE work_jobs SET state='leased', ${LEASE}, lease_until=now()-interval '1 hour', updated_at=now()-interval '1 hour' WHERE id=$1`, [offen]);
    const vor = await alsSub(() => fuehreWorkJobsAus('work_jobs_beenden', { work_kind: KIND }, 'sub-wj'));
    assert.deepEqual(vor.jobs.map((j) => j.id), [offen]);
    assert.equal((await alsSub(() => fuehreWorkJobsAus('work_jobs_beenden', { work_kind: KIND, ausfuehren: true, bestaetigung: vor.bestaetigung }, 'sub-wj'))).error, 'nicht_erlaubt', 'ohne Freigabe');
    await pool.query(`INSERT INTO agent_profil_schalter_ziel (ebene,project,ziel,funktion,aktiv,grund,gesetzt_von,gesetzt_am)
      VALUES ('identitaet',$1,$2,'work_jobs_beenden',true,'Test abgelaufen','koordinator', now()-interval '25 hours')`, [P, ID]);
    const alt = await alsSub(() => fuehreWorkJobsAus('work_jobs_beenden', { work_kind: KIND, ausfuehren: true, bestaetigung: vor.bestaetigung }, 'sub-wj'));
    assert.equal(alt.error, 'nicht_erlaubt'); assert.match(alt.message, /aelter als 24 h/);
    await pool.query("UPDATE agent_profil_schalter_ziel SET gesetzt_am=now(), grund='Test gueltig' WHERE project=$1 AND ziel=$2", [P, ID]);
    const ok = await alsSub(() => fuehreWorkJobsAus('work_jobs_beenden', { work_kind: KIND, ausfuehren: true, bestaetigung: vor.bestaetigung, grund: 'Freigabetest' }, 'sub-wj'));
    assert.equal(ok.beendet, 1, JSON.stringify(ok));
    const d = (await pool.query("SELECT detail FROM work_job_audit WHERE event='manuell_beendet' AND job_id=$1", [offen])).rows[0].detail;
    assert.equal(d.identity_id, ID); assert.match(d.freigabe, /koordinator/);
    await pool.query('DELETE FROM agent_profil_schalter_ziel WHERE project=$1', [P]);
  } finally {
    await pool.query("DELETE FROM warteschlangen_altbestand_einstellungen WHERE name='work_jobs_haengt_minuten'").catch(() => {});
    await pool.query('DELETE FROM work_job_audit WHERE job_id IN (SELECT id FROM work_jobs WHERE kind=$1)', [KIND]).catch(() => {});
    await pool.query('DELETE FROM work_jobs WHERE kind=$1', [KIND]).catch(() => {});
    await pool.end().catch(() => {});
  }
});
