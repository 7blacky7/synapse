import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import pg from 'pg';

const url = new URL(process.env.DATABASE_URL || 'http://invalid');
assert.equal(url.port,'5433');
assert.equal(url.pathname,'/synapse_test');
const admin = new pg.Pool({connectionString:url.href});
const project = 'p30_desktop_' + randomUUID().replaceAll('-','');
const host='p30-fixture-pc', otherHost='p30-fremd-pc', daemonId='daemon-'+host+'-1234';
const token='p30-fixture-daemon-token', otherToken='p30-fremder-daemon-token';
const konto='00000000-0000-4000-8000-000000000001', fremd=randomUUID();
const alsKonto={accountId:konto,rolle:'instanz_admin'};
const identity_id=randomUUID(), koordId=randomUUID();
let db, weckerSchliessen;
try {
  await admin.query('CREATE SCHEMA '+project);
  for (const t of ['projects','auth_accounts','auth_tokens','daemon_restore_host_bindings','specialist_jobs','agent_identitaeten','model_registry',
    'agent_profil_schalter','agent_profil_schalter_ziel','agent_profil_schalter_ziel_verlauf','agent_sessions','api_agent_laeufe','agent_identitaet_laeufe','agent_zustell_wasserstaende',
    'chat_messages','specialist_channel_messages','agent_identitaet_channel_mitglieder']) {
    await admin.query('CREATE TABLE '+project+'.'+t+' (LIKE public.'+t+' INCLUDING ALL)');
  }
  url.searchParams.set('options','-c search_path='+project+',public');
  delete process.env.SYNAPSE_DATABASE_URL;
  delete process.env.SYNAPSE_ACCOUNTS_ENABLED;
  Object.assign(process.env,{DATABASE_URL:url.href,SYNAPSE_AGENT_BEZUG_MODUS:'beide',SYNAPSE_W1B_GATE_TTL_MS:'0'});
  const C=await import('../dist/index.js');
  const Q=await import('../dist/services/specialist-queue.js');
  db=C.getPool();
  weckerSchliessen=C.schliesseDaemonJobWecker;
  for (const migration of ['207_cli_sitzungen.sql','208_agenten_start.sql','209_desktop_cli_start.sql','211_desktop_konto.sql']) {
    await db.query(await readFile(new URL('../src/db/schema-sql/'+migration,import.meta.url),'utf8'));
  }
  await db.query("INSERT INTO auth_accounts(id,name,rolle) VALUES($1,'Bestand','instanz_admin'),($2,'Fremd','account_nutzer')",[konto,fremd]);
  await db.query("INSERT INTO auth_tokens(token_hash,kind,scope,account_id) VALUES($1,'service','daemon',$2),($3,'service','daemon',$4)",
    [token,konto,otherToken,fremd]);
  await db.query("INSERT INTO daemon_restore_host_bindings(token_hash,hostname) VALUES($1,$2),($3,$4)",[token,host,otherToken,otherHost]);
  await db.query("INSERT INTO projects(name,hostname,path,enabled) VALUES($1,'anderer-projekthost','/virtual/fixture',true)",[project]);
  for (const [id,name,rolle] of [[identity_id,'codex-test','subagent'],[koordId,'koord','koordinator']]) {
    await db.query("INSERT INTO agent_identitaeten(id,project,name,agent_id,rolle,status,erstellt_von,account_id) VALUES($1,$2,$3,$3,$4,'aktiv','test',$5)",
      [id,project,name,rolle,konto]);
  }
  const akteur={art:'identitaet',principal:{identity_id:koordId,project,agent_id:'koord',rolle:'koordinator',lauf_id:randomUUID()}};
  const user={akteur:{art:'user'},userSitzung:'p30-test-user'};
  const freigabe = () => C.fuehreW1bAdminAus('codex_desktop_modell_aktivieren',{project,grund:'P30-T26 Fixture'}, {akteur});
  assert.equal((await C.mitAccountZugang({accountId:fremd,rolle:'account_nutzer'},freigabe)).success,false);
  const modell = await C.mitAccountZugang(alsKonto,freigabe);
  assert.equal(modell.success,true,JSON.stringify(modell));
  assert.equal((await C.getModel('gpt-6.2-sol-codex')).provider,'openai');
  assert.equal((await C.getModel('gpt-6.2-sol-codex')).fullId,'gpt-6.2-sol');
  assert.equal(await C.meldeDesktopKontoAbruf(konto,host,otherToken),false);
  assert.equal(await C.meldeDesktopKontoAbruf(konto,host,token),true);
  assert.equal(await C.meldeDesktopKontoAbruf(fremd,otherHost,otherToken),true);
  assert.deepEqual((await C.mitAccountZugang(alsKonto,()=>C.listeDesktopKontoDaemons())).map(pc=>pc.hostname),[host]);
  const abruf = () => C.holeSpecialistJobsFuerDaemon({daemonId,host,projekte:[],warteMs:0,istGeschlossen:()=>false,desktop:{accountId:konto,tokenHash:token}});
  const job = async () => {
    for(let i=0;i<80;i++){
      const [j]=await abruf();
      if(j)return j;
      await pause(25);
    }
    throw new Error('kein Konto-Job');
  };
  const exec = args => C.mitAccountZugang(alsKonto,()=>C.fuehreAgentenStartAus({project,...args},user));
  const daten = {startart:'desktop_cli',hostname:host,name:'codex-test',model:'gpt-6.2-sol-codex',expertise:'Integration',task:'Fixture ohne Projektdateien'};
  const fremdesZiel=await exec({action:'spawn',agents:[{...daten,hostname:otherHost}]});
  assert.equal(fremdesZiel.error,'projekt_nicht_auf_diesem_host');
  assert.equal((await exec({action:'spawn',agents:[{...daten,cwd:'unzulässig'}]})).error,'desktop_start_cwd_ohne_projekt');
  const vorschau=exec({action:'spawn',agents:[daten]});
  const pruef=await job();
  assert.equal(pruef.action,'desktop_cli_pruefen');
  assert.equal(pruef.lokaler_projektpfad,null);
  assert.equal(pruef.args.project_path,undefined);
  assert.equal(pruef.desktop_claim_token,undefined);
  assert.equal(await Q.claimDesktopKontoJob(fremd,host,daemonId,otherToken),null);
  const fehlend={success:true,vorhanden:false,shim:false,grund:'cli_fehlt',installation_anbietbar:true,desktop_aktion_erlaubt:true};
  assert.equal(await Q.completeSpecialistJob(pruef.id,{status:'done',result:fehlend},daemonId,otherToken),false);
  assert.equal(await Q.completeSpecialistJob(pruef.id,{status:'done',result:fehlend},daemonId,token),true);
  const v=await vorschau;
  assert.equal(v.success,true,JSON.stringify(v));
  assert.equal(v.agents[0].desktop_ohne_projekt,true);
  const [angebot]=await C.leseDesktopCliAngebote({accountId:konto,host,daemonId});
  assert.equal(angebot.desktop_ohne_projekt,true);
  assert.equal((await C.leseDesktopCliAngebote({accountId:fremd,host,daemonId})).length,0);
  assert.equal((await C.entscheideDesktopCliAngebot({accountId:konto,host,daemonId},angebot.angebot_id,'lokal',false,'Fixture')).success,true);
  const installation=await job();
  assert.equal(installation.action,'desktop_cli_installieren');
  assert.equal(installation.args.project_path,undefined);
  assert.equal(await Q.completeSpecialistJob(installation.id,{status:'done',result:{success:true}},daemonId,token),true);
  const start=exec({action:'bestaetigen',id:v.bestaetigung_id,grund:'Ausdrückliche Fixture-Bestätigung'});
  const erneut=await job();
  assert.equal(erneut.action,'desktop_cli_pruefen');
  const bereit={success:true,vorhanden:true,version:'1.2.3',shim:true,desktop_aktion_erlaubt:true};
  assert.equal(await Q.completeSpecialistJob(erneut.id,{status:'done',result:bereit},daemonId,token),true);
  const spawn=await job();
  assert.equal(spawn.target_identity_id,identity_id);
  assert.equal(spawn.args.desktop_ohne_projekt,true);
  assert.equal(spawn.args.desktop_model,'gpt-6.2-sol');
  assert.equal(spawn.args.project_path,undefined);
  assert.equal(spawn.lokaler_projektpfad,null);
  assert.equal(await Q.completeSpecialistJob(spawn.id,{status:'done',result:{success:true,pid:42}},daemonId,token),true);
  const fertig=await start;
  assert.equal(fertig.success,true,JSON.stringify(fertig));
  assert.equal(fertig.results[0].kontext_gesichert,false);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM projects WHERE hostname=$1',[host])).rows[0].n,0);
  const lauf=randomUUID(), sitzungs_id='1'.repeat(64), beleg='2'.repeat(64);
  await db.query("INSERT INTO agent_identitaet_laeufe(id,identity_id,context_epoch,status) VALUES($1,$2,1,'aktiv')",[lauf,identity_id]);
  await C.meldeCliSitzungen({accountId:konto,host},[{sitzungs_id,pid:42,boot:randomUUID(),
    prozess_start:'bezeugte-fixture',bind_hash:createHash('sha256').update(beleg).digest('hex')}]);
  assert.equal(await C.bindeCliSitzungBeiAnmeldung(konto,project,identity_id,lauf,sitzungs_id,beleg),true);
  const pn=await Q.enqueueDesktopKontoZustellung(project,identity_id,sitzungs_id,{name:'codex-test',cc_send_sitzung:{sitzungs_id}});
  const z=await job();
  assert.equal(z.id,pn.id);
  assert.equal(z.action,'zustellen');
  assert.equal(z.lokaler_projektpfad,null);
  assert.equal(await Q.completeSpecialistJob(z.id,{status:'done',result:{zugestellt:true,weg:'cc_send',zustell_beleg:'pty'}},daemonId,token),true);
  console.log('P30-T26 Konto-PC: Modellfreigabe, Kontotrennung, Tray-Angebot aus Web-Start, frische Prüfung, Installation nur nach Wahl, Start ohne Projektpfad.');
} finally {
  await weckerSchliessen?.();
  await db?.end();
  await admin.query('DROP SCHEMA IF EXISTS '+project+' CASCADE');
  await admin.end();
}
