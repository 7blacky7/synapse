// P30-T13: Versandstatus und Reaper mit echten PG-Abfragen auf synapse_test:5433.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const url = new URL(process.env.DATABASE_URL || 'http://invalid');
assert.equal(url.port, '5433');
assert.equal(url.pathname, '/synapse_test');
const admin = new pg.Pool({connectionString:url.href});
const schema = 'p30_cc_' + randomUUID().replaceAll('-', '');
let db;

try {
  await admin.query('CREATE SCHEMA ' + schema);
  url.searchParams.set('options', '-c search_path=' + schema);
  delete process.env.SYNAPSE_DATABASE_URL;
  process.env.DATABASE_URL = url.href;
  process.env.SYNAPSE_SKIP_EMBEDDINGS = '1';
  const core = await import('../dist/index.js');
  const { leseVersandZustellungen, findeVerwaisteSpezialistenJobs, completeSpecialistJob, waitForSpecialistJob } = core;
  db = core.getPool();
  await db.query(`
    CREATE TABLE specialist_jobs (
      id uuid PRIMARY KEY, project text DEFAULT 'test', action text DEFAULT 'zustellen', args jsonb DEFAULT '{}',
      status text NOT NULL, result jsonb, error text, message text, claimed_by text, target_identity_id text,
      claimed_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), completed_at timestamptz
    );
    CREATE TABLE daemon_heartbeats(project text, hostname text, daemon_pid integer, last_seen timestamptz);
    CREATE TABLE daemon_host_heartbeats (LIKE daemon_heartbeats);
    CREATE TABLE agent_identitaeten (id text PRIMARY KEY, agent_id text, startrezept jsonb, status text,
      project text DEFAULT 'p', account_id uuid, start_ort text, start_ziel text);
    CREATE TABLE chat_messages (id bigint PRIMARY KEY, project text, content text, recipient_id text, recipient_identity_id text, sender_identity_id text);
    CREATE TABLE specialist_channels (id int PRIMARY KEY, project text);
    CREATE TABLE specialist_channel_messages (id bigint PRIMARY KEY, channel_id int, content text, sender_identity_id text, created_at timestamptz);
    CREATE TABLE agent_identitaet_channel_mitglieder (channel_id int, identity_id text, joined_at timestamptz);
    CREATE TABLE agent_zustellungen (identity_id text, weg text, message_id bigint, status text, letzter_grund text, job_id text,
      zustellung jsonb NOT NULL DEFAULT '{}', zugestellt_am timestamptz);
  `);

  for (const migration of ['209_desktop_cli_start.sql','211_desktop_konto.sql']) {
    await db.query(await readFile(new URL('../src/db/schema-sql/'+migration,import.meta.url),'utf8'));
  }
  await db.query(`
    INSERT INTO agent_identitaeten VALUES ('a','agent-a',jsonb_build_object('cc_send',jsonb_build_object('am',now())), 'aktiv'),
      ('b','agent-a-extra','{}','aktiv'), ('c','agent.c','{}','aktiv');
    INSERT INTO chat_messages VALUES (1,'test','Nachricht','agent-a','a','absender'),
      (5,'test','Broadcast',NULL,NULL,'absender'),(6,'test','Legacy','alt',NULL,NULL);
    INSERT INTO specialist_channels VALUES (4,'test');
    INSERT INTO specialist_channel_messages VALUES (1,4,'@agent-a, auch @agent.c.','absender',now()),
      (2,4,'@agent-a-extra','absender',now()),(3,4,'Status ohne Weckruf','absender',now());
    INSERT INTO agent_identitaet_channel_mitglieder VALUES (4,'a',now()-interval '1 hour'),
      (4,'b',now()-interval '1 hour'),(4,'c',now()-interval '1 hour');
  `);
  assert.deepEqual(await leseVersandZustellungen('test','chat',1),[
    {empfaenger:'agent-a',zugestellt:false,weg:'cc_send',grund:'ausstehend'},
  ]);
  assert.deepEqual(await leseVersandZustellungen('test','chat',1,'anderer'),[]);
  assert.deepEqual(await leseVersandZustellungen('anderes','chat',1),[]);
  assert.deepEqual(await leseVersandZustellungen('test','chat',5),[]);
  assert.deepEqual(await leseVersandZustellungen('test','chat',6),[
    {empfaenger:'alt',zugestellt:false,weg:'inbox',grund:'ausstehend'},
  ]);
  const channel = await leseVersandZustellungen('test','channel',1,'absender');
  assert.deepEqual(channel.map(z=>z.empfaenger).sort(),['agent-a','agent.c']);
  assert.deepEqual(await leseVersandZustellungen('test','channel',2),[
    {empfaenger:'agent-a-extra',zugestellt:false,weg:'inbox',grund:'ausstehend'},
  ]);
  assert.deepEqual(await leseVersandZustellungen('test','channel',3),[]);

  const fehl = randomUUID(), mod = randomUUID(), ok = randomUUID();
  await db.query(`INSERT INTO specialist_jobs(id,status,result) VALUES
    ($1,'done','{"zugestellt":false,"weg":"cc_send","grund":"socket_fehlt","message":"interner Socketpfad"}'),
    ($2,'done','{"zugestellt":true,"weg":"mod"}'),
    ($3,'done','{"zugestellt":true,"weg":"cc_send","zustell_beleg":"pty"}')`,[fehl,mod,ok]);
  await db.query(`INSERT INTO agent_zustellungen VALUES ('a','chat',1,'pending','socket_fehlt',$1),
    ('a','channel',1,'zugestellt','cc_send',$3),('c','channel',1,'zugestellt',NULL,$2)`,[fehl,mod,ok]);
  assert.deepEqual(await leseVersandZustellungen('test','chat',1,'absender'),[
    {empfaenger:'agent-a',zugestellt:false,weg:'cc_send',grund:'socket_fehlt'},
  ]);
  assert.deepEqual((await leseVersandZustellungen('test','channel',1)).map(z=>[z.empfaenger,z.zugestellt,z.weg]),
    [['agent-a',true,'cc_send'],['agent.c',true,'mod']]);
  await db.query("UPDATE agent_zustellungen SET status='zugestellt',letzter_grund='daemon_nicht_mehr_aktiv: unklar' WHERE weg='chat'");
  assert.equal((await leseVersandZustellungen('test','chat',1))[0].zugestellt,false);

  await db.query("UPDATE agent_zustellungen SET job_id='alter-job', status='pending', letzter_grund=NULL WHERE weg='chat'");
  assert.deepEqual(await leseVersandZustellungen('test','chat',1,'absender'),[
    {empfaenger:'agent-a',zugestellt:false,weg:'cc_send',grund:'ausstehend'},
  ]);

  const verwaist = randomUUID(), lebend = randomUUID(), jung = randomUUID(), alt = randomUUID(), ohne = randomUUID(), ohnePid = randomUUID();
  await db.query(`INSERT INTO daemon_host_heartbeats VALUES ('anderes','cachyos-x64',22,now()),
    ('test','cachyos-x64',21,now()-interval '5 minutes'), ('anderes','alter-host',NULL,now())`);
  await db.query(`INSERT INTO specialist_jobs(id,status,claimed_by,claimed_at) VALUES
    ($1,'running','daemon-cachyos-x64-21',now()-interval '2 days'),
    ($2,'running','daemon-cachyos-x64-22',now()-interval '2 hours'),
    ($3,'running','daemon-cachyos-x64-99',now()),
    ($4,'running','opaker-altworker',now()-interval '2 days'),
    ($5,'running',NULL,now()-interval '2 days'),
    ($6,'running','daemon-alter-host-17',now()-interval '2 days')`,[verwaist,lebend,jung,alt,ohne,ohnePid]);

  const warten = waitForSpecialistJob(verwaist,1000);
  assert.equal(await findeVerwaisteSpezialistenJobs(),2);
  assert.equal((await warten).error,'daemon_nicht_mehr_aktiv');
  assert.equal(await completeSpecialistJob(verwaist,{status:'done'},'daemon-cachyos-x64-21'),false);
  assert.equal(await completeSpecialistJob(lebend,{status:'done'},'daemon-cachyos-x64-21'),false);
  assert.equal(await completeSpecialistJob(lebend,{status:'done'},'daemon-cachyos-x64-22'),true);
  assert.equal(await findeVerwaisteSpezialistenJobs(),0);
  const stati = new Map((await db.query('SELECT id,status FROM specialist_jobs')).rows.map(r=>[r.id,r.status]));
  assert.deepEqual([verwaist,lebend,jung,alt,ohne,ohnePid].map(id=>stati.get(id)),['failed','done','running','running','failed','running']);

  await db.query(`
    CREATE TABLE agent_identitaet_laeufe (id text PRIMARY KEY, identity_id text, status text);
    CREATE TABLE agent_zustell_wasserstaende (identity_id text, weg text, bis_id bigint, PRIMARY KEY(identity_id,weg));
  `);
  const migration = new URL('../src/db/schema-sql/207_cli_sitzungen.sql', import.meta.url);
  await db.query(await readFile(migration, 'utf8'));
  const { bindeCliSitzung, bindeCliSitzungBeiAnmeldung, leseGebundeneCliSitzungen, meldeCliSitzungen } =
    await import('../dist/services/cli-sitzungsregister.js');
  const accountId = randomUUID();
  const host = {accountId, host:'test-host'};
  const fremd = {accountId:randomUUID(), host:host.host};
  const lauf = randomUUID(), neuerLauf = randomUUID();
  const bindBeleg = randomBytes(32).toString('hex');
  const sitzung = {
    sitzungs_id: randomBytes(32).toString('hex'), pid: 4321, boot: randomUUID(), prozess_start: '12345',
    bind_hash: createHash('sha256').update(bindBeleg).digest('hex'),
  };
  await db.query("UPDATE agent_identitaeten SET account_id=$1 WHERE id='a'",[accountId]);
  await db.query("INSERT INTO agent_identitaet_laeufe VALUES ($1,'a','aktiv'),($2,'a','abgeloest')",[lauf,neuerLauf]);
  assert.equal(await meldeCliSitzungen(host,[sitzung]),1);
  assert.deepEqual(await leseGebundeneCliSitzungen('a'),[]);
  assert.equal(await meldeCliSitzungen(fremd,[sitzung]),0);
  assert.equal(await meldeCliSitzungen(host,[{...sitzung,pid:4322}]),0);
  await db.query("CREATE TABLE projects(name text,hostname text,path text,enabled boolean)");
  await db.query("INSERT INTO projects VALUES ('p',$1,'/test/cli',true)",[host.host]);
  assert.equal(await bindeCliSitzung(fremd,'a',lauf,sitzung.sitzungs_id,bindBeleg),false);
  assert.equal(await bindeCliSitzung({...host,host:'fremder-host'},'a',lauf,sitzung.sitzungs_id,bindBeleg),false);
  assert.equal(await bindeCliSitzung(host,'a',lauf,sitzung.sitzungs_id,'0'.repeat(64)),false);
  assert.equal(await bindeCliSitzung(host,'a',lauf,sitzung.sitzungs_id,bindBeleg),true);
  assert.equal(await bindeCliSitzung(host,'a',lauf,sitzung.sitzungs_id,bindBeleg),true);
  assert.equal(await bindeCliSitzungBeiAnmeldung(fremd.accountId,'p','a',lauf,sitzung.sitzungs_id,bindBeleg),false);
  assert.equal(await bindeCliSitzungBeiAnmeldung(accountId,'p-fremd','a',lauf,sitzung.sitzungs_id,bindBeleg),false);
  assert.equal(await bindeCliSitzungBeiAnmeldung(accountId,'p','a',lauf,sitzung.sitzungs_id,'0'.repeat(64)),false);
  assert.equal(await bindeCliSitzungBeiAnmeldung(accountId,'p','a',lauf,sitzung.sitzungs_id,bindBeleg),true);
  const [gebunden] = await leseGebundeneCliSitzungen('a');
  const { bind_hash, ...generation } = sitzung;
  assert.deepEqual(gebunden,{...generation,identity_id:'a',host:host.host,aktiv:true,lauf_id:lauf,antwort_hinweis_gesendet:false});
  await db.query("UPDATE cli_sitzungen SET gueltig_bis=NOW()-interval '1 second'");
  assert.equal((await leseGebundeneCliSitzungen('a'))[0].aktiv,false);
  assert.equal(await bindeCliSitzung(host,'a',lauf,sitzung.sitzungs_id,bindBeleg),false);
  await meldeCliSitzungen(host,[sitzung]);
  await db.query("UPDATE agent_identitaet_laeufe SET status=CASE WHEN id=$1 THEN 'aktiv' ELSE 'abgeloest' END",[neuerLauf]);
  assert.deepEqual(await leseGebundeneCliSitzungen('a'),[]);
  assert.equal(await bindeCliSitzung(host,'a',neuerLauf,sitzung.sitzungs_id,bindBeleg),false);
  console.log('P30-T13: Versandstatus, Reaper, Konto-/Hostbindung, Prozessgeneration und Register-TTL bestanden.');
} finally {
  await db?.end();
  await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  await admin.end();
}
