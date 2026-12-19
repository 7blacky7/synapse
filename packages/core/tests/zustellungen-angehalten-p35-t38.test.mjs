import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { bewerteTestDbUrl } from '../../../scripts/lib/test-db-schutz.mjs';
import { STAU_KOHORTEN } from '../dist/services/warteschlangen-adapter.js';

test('P35-T38: Stop und neue Nachricht bleiben sichtbar, aber lösen keinen Stau aus', async (t) => {
  const verbindung = process.env.DATABASE_URL;
  const sicherheit = bewerteTestDbUrl(verbindung);
  if (!sicherheit.ok) return t.skip(sicherheit.grund);
  const db = new pg.Client({ connectionString: verbindung });
  await db.connect();
  t.after(() => db.end());
  await db.query(`
    CREATE TEMP TABLE agent_identitaet_wrapper_status (identity_id text PRIMARY KEY, status text);
    CREATE TEMP TABLE agent_identitaeten (id text PRIMARY KEY, status text);
    CREATE TEMP TABLE agent_entfernungen (identity_id text, wiederhergestellt_am timestamptz);
    CREATE TEMP TABLE agent_zustellungen (
      identity_id text, status text, versuche int, naechster_versuch timestamptz
    );
    INSERT INTO agent_identitaeten VALUES ('agent', 'aktiv');
    INSERT INTO agent_identitaet_wrapper_status VALUES ('agent', 'idle');
    INSERT INTO agent_zustellungen VALUES ('agent', 'pending', 4, now());
    UPDATE agent_identitaet_wrapper_status SET status = 'stopped' WHERE identity_id = 'agent';
    INSERT INTO agent_zustellungen VALUES ('agent', 'pending', 0, now());
  `);
  const def = STAU_KOHORTEN.find((d) => d.name === 'zustellungen');
  assert.ok(def);
  const werte = async () => (await db.query(`
    SELECT count(*)::int AS offen, count(*) FILTER (WHERE ${def.faellig})::int AS faellig,
           count(*) FILTER (WHERE ${def.zurueck})::int AS zurueck,
           count(*) FILTER (WHERE ${def.empfaengerAngehalten})::int AS angehalten,
           count(DISTINCT ${def.empfaengerId}) FILTER (WHERE ${def.empfaengerAngehalten})::int AS empfaenger
      FROM agent_zustellungen t WHERE ${def.offen}
  `)).rows[0];
  assert.deepEqual(await werte(), { offen: 2, faellig: 0, zurueck: 2, angehalten: 2, empfaenger: 1 });
  await db.query("UPDATE agent_identitaet_wrapper_status SET status = 'idle' WHERE identity_id = 'agent'");
  assert.deepEqual(await werte(), { offen: 2, faellig: 2, zurueck: 0, angehalten: 0, empfaenger: 0 });
});
