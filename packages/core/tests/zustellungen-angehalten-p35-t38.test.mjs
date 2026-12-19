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
    CREATE TEMP TABLE agent_identitaet_wrapper_status (
      identity_id text PRIMARY KEY, status text, project text DEFAULT 'fixture',
      last_activity timestamptz DEFAULT now(), wrapper_pid int DEFAULT 42,
      beendet_erkannt_am timestamptz, beendet_details jsonb
    );
    CREATE TEMP TABLE agent_identitaeten (
      id text PRIMARY KEY, status text, project text DEFAULT 'fixture', start_ort text, start_ziel text
    );
    CREATE TEMP TABLE agent_identitaet_laeufe (identity_id text, status text, erstellt_am timestamptz);
    CREATE TEMP TABLE specialist_jobs (
      id int PRIMARY KEY, project text, target_identity_id text, action text, status text,
      args jsonb, result jsonb, created_at timestamptz, completed_at timestamptz
    );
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
  const faellig = { offen: 2, faellig: 2, zurueck: 0, angehalten: 0, empfaenger: 0 };
  const angehalten = { offen: 2, faellig: 0, zurueck: 2, angehalten: 2, empfaenger: 1 };
  assert.deepEqual(await werte(), faellig);

  await t.test('P35-T44 (#48273): crashed mit belegtem Ende des Container-Wrappers', async () => {
    await db.query(`
      UPDATE agent_identitaeten SET start_ort = 'container', start_ziel = 'claude';
      UPDATE agent_identitaet_wrapper_status SET status = 'crashed', last_activity = now() - interval '1 minute';
    `);
    assert.deepEqual(await werte(), faellig, 'Crashed ohne Endbeleg genügt nicht');
    await db.query(`
      UPDATE agent_identitaet_wrapper_status
        SET beendet_erkannt_am = now() - interval '20 seconds', beendet_details = '{"wrapper_pid":41}';
    `);
    assert.deepEqual(await werte(), faellig, 'Endbeleg einer anderen PID genügt nicht');
    await db.query("UPDATE agent_identitaet_wrapper_status SET beendet_details = '{\"wrapper_pid\":42}'");
    assert.deepEqual(await werte(), angehalten, 'Belegtes Ende bei weiterhin aktiver Identität hält Zustellungen an');
    await db.query("INSERT INTO agent_identitaet_laeufe VALUES ('agent', 'aktiv', now())");
    assert.deepEqual(await werte(), faellig, 'Ein späterer Lauf ist wieder fällig');
    await db.query(`
      DELETE FROM agent_identitaet_laeufe;
      UPDATE agent_identitaet_wrapper_status SET status = 'idle', last_activity = now();
    `);
    assert.deepEqual(await werte(), faellig, 'Ein wieder laufender Wrapper ist wieder fällig');
    await db.query("UPDATE agent_identitaet_wrapper_status SET status = 'crashed'");
    assert.deepEqual(await werte(), faellig, 'Ein alter Endbeleg zählt nach neuem Lebenszeichen nicht');
    await db.query("UPDATE agent_identitaet_wrapper_status SET status = 'idle', beendet_erkannt_am = NULL, beendet_details = NULL");
  });

  await t.test('P35-T44 (#48133): Container-Stop mit aktiver Identität und veralteter Wrapperzeile', async () => {
    await db.query(`
      UPDATE agent_identitaeten SET start_ort = 'container', start_ziel = 'claude';
      UPDATE agent_identitaet_wrapper_status SET last_activity = now() - interval '1 minute';
      INSERT INTO specialist_jobs VALUES
        (1, 'fixture', 'agent', 'stop', 'done', '{"target_runtime":"claude"}',
         '{"success":false,"steps":{"prozess_beendet":"ungeprueft"}}', now() - interval '20 seconds', now() - interval '10 seconds');
    `);
    assert.deepEqual(await werte(), faellig, 'Ein unbelegter Stop hält nichts an');
    const ergebnis = { success: true, wrapper_pid: 42, steps: { prozess_beendet: true } };
    const mcpErgebnis = { content: [{ type: 'text', text: JSON.stringify(ergebnis) }] };
    await db.query('UPDATE specialist_jobs SET result = $1 WHERE id = 1', [mcpErgebnis]);
    assert.deepEqual(await werte(), angehalten, 'Beendeter Wrapper zählt trotz aktiver Identität als angehalten');
    await db.query("UPDATE agent_identitaet_wrapper_status SET wrapper_pid = 43, last_activity = now()");
    assert.deepEqual(await werte(), faellig, 'Nach dem Wiederanlauf sind beide Nachrichten wieder fällig');
    await db.query('DELETE FROM agent_identitaet_wrapper_status');
    assert.deepEqual(await werte(), angehalten, 'Stop-Beleg gilt auch ohne Wrapper-Zeile');
    await db.query("INSERT INTO agent_identitaet_laeufe VALUES ('agent', 'aktiv', now())");
    assert.deepEqual(await werte(), faellig, 'Eine neue Anmeldung hebt den alten Stop-Beleg auf');
  });
});
