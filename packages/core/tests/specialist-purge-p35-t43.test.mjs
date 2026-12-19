import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as warte } from 'node:timers/promises';
import pg from 'pg';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.port, '5433');
assert.equal(url.pathname, '/synapse_test');
delete process.env.SYNAPSE_DATABASE_URL;
process.env.SYNAPSE_AGENT_BEZUG_MODUS = 'beide';
process.env.SYNAPSE_INTERN_TOOL = '0';

const admin = new pg.Pool({ connectionString:url.href });
const schema = 'p35_t43_' + randomUUID().replaceAll('-', '');
const project = 'p35-t43';
const name = 'purge-fixture';
const identity = randomUUID();
const ordner = await mkdtemp(join(process.cwd(), '.p35-t43-'));
const projektPfad = join(ordner, project);
const share = join(projektPfad, '.synapse', 'agents', name);
let C;
try {
  await mkdir(share, { recursive:true });
  await writeFile(join(share, 'rules.md'), 'Testregel aus dem Projekt-Share');
  await admin.query('CREATE SCHEMA ' + schema);
  for (const { tablename } of (await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows) {
    const t = '"' + tablename.replaceAll('"', '""') + '"';
    await admin.query('CREATE TABLE ' + schema + '.' + t + ' (LIKE public.' + t + ' INCLUDING ALL)');
  }
  for (const [i, { table_name, column_name }] of (await admin.query(
    "SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=$1 AND column_default LIKE 'nextval(%'", [schema])).rows.entries()) {
    const q = s => '"' + s.replaceAll('"', '""') + '"';
    const seq = schema + '.private_serial_' + i;
    await admin.query('CREATE SEQUENCE ' + seq);
    await admin.query('ALTER TABLE ' + schema + '.' + q(table_name) + ' ALTER COLUMN ' + q(column_name) + " SET DEFAULT nextval('" + seq + "'::regclass)");
  }
  await admin.query('BEGIN; SET LOCAL search_path TO ' + schema + ';\n' +
    await readFile(new URL('../src/db/schema-sql/208_agenten_start.sql', import.meta.url), 'utf8') + '\nCOMMIT;');
  url.searchParams.set('options', '-c search_path=' + schema + ',public');
  process.env.DATABASE_URL = url.href;
  C = await import('../dist/index.js');
  const db = C.getPool();
  await db.query('INSERT INTO projects(name,path,hostname,enabled) VALUES($1,$2,$3,true)', [project, projektPfad, "p35-t43-fixture"]);
  await db.query("INSERT INTO agent_identitaeten(id,project,name,agent_id,rolle,erstellt_von) VALUES($1,$2,$3,$3,'subagent','fixture')",
    [identity,project,name]);
  const ziel = { art:'identity', project, agent_id:name, identity_id:identity };
  await C.upsertWrapperStatus({ project, agentName:name, status:'stopped' }, ziel);
  await db.query("INSERT INTO specialist_jobs(project,action,status,args,target_identity_id) VALUES($1,'spawn','done',$2::jsonb,$3)",
    [project,JSON.stringify({name,target_runtime:'claude'}),identity]);
  const kontext = { akteur:{art:'user'}, userSitzung:'p35-t43-fixture-session' };
  const confirm = { action:'bestaetigen', project, grund:'Bestätigte Löschung im isolierten Test' };
  const anfrage = await C.fuehreAgentenStartAus({action:'purge',project,name,grund:confirm.grund},kontext);
  assert.equal(anfrage.stufe,'rueckfrage',JSON.stringify(anfrage));
  assert.equal(anfrage.success,false);
  assert.match(anfrage.hinweis,/Purge nur mit Erlaubnis des Users/);
  assert.equal(anfrage.agenten[0].identity_id,identity);
  assert.equal((await C.fuehreAgentenStartAus({...confirm,id:anfrage.bestaetigung_id,grund:''},kontext)).error,'grund_ungueltig');
  assert.equal((await C.fuehreAgentenStartAus({...confirm,id:anfrage.bestaetigung_id},{...kontext,userSitzung:'fremd'})).error,'bestaetigung_unbekannt_oder_abgelaufen');
  assert.equal((await C.fuehreAgentenStartAus({...confirm,id:anfrage.bestaetigung_id},{...kontext,purgeName:'anderer-agent'})).error,'bestaetigung_unbekannt_oder_abgelaufen');
  assert.match(await readFile(join(share,'rules.md'),'utf8'),/Testregel/);
  assert.equal((await db.query("SELECT id FROM specialist_jobs WHERE action='purge'")).rowCount,0);
  assert.equal((await db.query("SELECT id FROM specialist_inbox WHERE to_agent='user'")).rowCount,0);

  const fakeDaemon = async () => {
    for (let versuch=0; versuch<120; versuch++) {
      const job = (await db.query("SELECT id,args,target_identity_id FROM specialist_jobs WHERE project=$1 AND action='purge' AND status='pending'", [project])).rows[0];
      if (!job) { await warte(50); continue; }
      assert.equal(job.target_identity_id,identity);
      assert.equal(job.args.target_runtime,'claude');
      assert.equal(job.args.project_path,'/projects/' + project);
      const pfad = await C.loescheProjektAgentenShare(projektPfad,job.args.name);
      await C.markiereWrapperPurge(ziel,project);
      await db.query("UPDATE specialist_jobs SET status='done',result=$2::jsonb WHERE id=$1",
        [job.id,JSON.stringify({success:true,steps:{fs_purged:'ok',fs_pfade:[pfad]}})]);
      await db.query('SELECT pg_notify($1,$2)', ['specialist_job_done_' + job.id.replaceAll('-','_'),'done']);
      return;
    }
  };

  const [fertig] = await Promise.all([
    C.fuehreAgentenStartAus({...confirm,id:anfrage.bestaetigung_id},kontext), fakeDaemon(),
  ]);
  assert.equal(fertig.success,true,JSON.stringify(fertig));
  assert.equal(fertig.steps.fs_purged,'ok');
  await assert.rejects(readdir(share),{code:'ENOENT'});
  assert.equal(await C.getWrapperStatus(ziel,project),null);
  const inbox = (await db.query("SELECT content FROM specialist_inbox WHERE project=$1 AND to_agent='user'",[project])).rows;
  assert.equal(inbox.length,1);
  assert.ok(inbox[0].content.includes(confirm.grund) && inbox[0].content.includes(name));
  const audit = (await db.query("SELECT grund,wer,wann,neu FROM agent_identitaet_audit WHERE identity_id=$1 AND aktion='specialist_purge_bestaetigt'",[identity])).rows;
  assert.equal(audit.length,1);
  assert.equal(audit[0].grund,confirm.grund);
  assert.equal(audit[0].wer,'user');
  assert.ok(audit[0].wann instanceof Date && audit[0].neu.agenten.includes(name));
  assert.equal((await C.fuehreAgentenStartAus({...confirm,id:anfrage.bestaetigung_id},kontext)).error,'bestaetigung_unbekannt_oder_abgelaufen');
} finally {
  await C?.closePool();
  await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  await admin.end();
  await rm(ordner,{recursive:true,force:true});
}
