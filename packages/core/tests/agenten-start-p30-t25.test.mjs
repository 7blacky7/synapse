import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import pg from 'pg';

const url = new URL(process.env.DATABASE_URL || 'http://invalid');
assert.equal(url.port, '5433');
assert.equal(url.pathname, '/synapse_test');
const admin = new pg.Pool({ connectionString: url.href });
const project = 'p30_start_' + randomUUID().replaceAll('-', '');
let db;
let worker;
let fertig = false;

try {
  await admin.query('CREATE SCHEMA ' + project);
  const tables = await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
  const ident = s => '"' + s.replaceAll('"', '""') + '"';
  for (const { tablename } of tables.rows) {
    await admin.query('CREATE TABLE ' + project + '.' + ident(tablename) + ' (LIKE public.' + ident(tablename) + ' INCLUDING ALL)');
  }
  const serials = await admin.query(`SELECT table_name,column_name FROM information_schema.columns
    WHERE table_schema=$1 AND column_default LIKE 'nextval(%'`, [project]);
  for (const [i, s] of serials.rows.entries()) {
    const seq = project + '.t25_serial_' + i;
    await admin.query('CREATE SEQUENCE ' + seq);
    await admin.query('ALTER TABLE ' + project + '.' + ident(s.table_name) + ' ALTER COLUMN ' + ident(s.column_name)
      + " SET DEFAULT nextval('" + seq + "'::regclass)");
  }
  url.searchParams.set('options', '-c search_path=' + project + ',public');
  delete process.env.SYNAPSE_DATABASE_URL;
  delete process.env.SYNAPSE_ACCOUNTS_ENABLED;
  Object.assign(process.env, { DATABASE_URL:url.href, SYNAPSE_AGENT_BEZUG_MODUS:'beide',
    SYNAPSE_W1B_GATE_TTL_MS:'0', SYNAPSE_SKIP_EMBEDDINGS:'1' });
  const C = await import('../dist/index.js');
  db = C.getPool();
  for (const migration of ['208_agenten_start.sql','209_desktop_cli_start.sql','211_desktop_konto.sql']) {
    await db.query(await readFile(new URL('../src/db/schema-sql/' + migration,import.meta.url),'utf8'));
  }
  const host = 'p30-t25-host';
  await db.query("INSERT INTO projects(name,hostname,path,enabled) VALUES($1,$2,'/test/start',true)", [project,host]);
  await C.upsertDaemonHeartbeat(project,host,1234);
  await db.query(`INSERT INTO model_registry(alias,full_id,provider,runtime_binary,context_window,output_limit,corridor_min,corridor_max,enabled)
    VALUES('t25-cli','claude-t25','anthropic','claude',10000,1000,100,9000,true),
          ('t25-api','openrouter/t25','openrouter-api','node',10000,1000,100,9000,true)`);
  for (const name of ['desktop','container','api']) {
    await db.query("INSERT INTO agent_identitaeten(id,project,name,agent_id,rolle,status,erstellt_von) VALUES($1,$2,$3,$3,'subagent','aktiv','test')",
      [randomUUID(),project,name]);
  }
  for (const funktion of ['spezialisten_container','api_agenten_lauf_intern','persona']) {
    await C.setzeProfilProduktSchalter({ ebene:'projekt',project,funktion,aktiv:true,grund:'P30-T25 Integration' },{system:'user'});
  }
  const kontingent = await C.fuehreContainerAdminAus('container_kontingent',
    {project,kontingent_modus:'setzen',container_agenten_max:3,grund:'Integration P30-T25'},{art:'user'});
  assert.equal(kontingent.success,true);
  await db.query(`INSERT INTO agent_runtime_instances(runtime,driver,role,root_path,image,container_name,assigned_to_main)
    VALUES('claude','claude','main','/test/runtime','test-image','synapse-runtime-claude',true)`);
  const hash = createHash('sha256').update(project).digest('hex');
  await db.query("INSERT INTO auth_tokens(token_hash,kind,scope,last_used_at) VALUES($1,'service','runtime-daemon:claude',NOW())",[hash]);
  await db.query("INSERT INTO daemon_restore_host_bindings(token_hash,hostname) VALUES($1,'synapse-runtime-claude')",[hash]);
  const user = { akteur:{art:'user'}, userSitzung:'test-sitzung' };
  const andereSitzung = { ...user, userSitzung:'fremd' };
  const persona = 'Persona für P30-T25';
  await C.legePersonaVorlageAn({ scope:'projekt',project,name:persona,inhalt:{stil:'Test-Persona-Kennung'} },user.akteur,'Fixture');
  let generierungen = 0;
  C.registrierePersonaGenerator(async () => { generierungen++; throw Error('Vorschau darf den Modellanbieter nicht aufrufen'); });
  const auftrag = { expertise:'Tests', task:'Testauftrag' };
  const agents = [
    { ...auftrag,name:'desktop',model:'t25-cli',startart:'desktop_cli',hostname:host },
    { ...auftrag,name:'container',model:'t25-cli',startart:'container_cli' },
    { ...auftrag,name:'api',model:'t25-api',startart:'api_agent',persona_name:persona },
  ];
  const start = args => C.fuehreAgentenStartAus({ action:'spawn',project,...args }, user);
  const bestaetige = (id, felder = {}, ctx = user) =>
    C.fuehreAgentenStartAus({ action:'bestaetigen',id,grund:'Die drei Testagenten ausdrücklich starten.',...felder }, ctx);
  const jobzahl = async () => (await db.query("SELECT count(*)::int AS n FROM specialist_jobs WHERE project=$1 AND action='spawn'",[project])).rows[0].n;
  const gesehen = [];
  let vorhanden = true;
  let nichtStoeren = false;
  let installationen = 0;
  worker = (async () => {
    while (!fertig) {
      const jobs = await db.query("SELECT id,args,action FROM specialist_jobs WHERE project=$1 AND status='pending' ORDER BY created_at",[project]);
      for (const j of jobs.rows) {
        let result = { success:true };
        if (j.action === 'desktop_cli_pruefen') {
          result = {success:true,vorhanden,version:vorhanden?'1.2.3':null,pfad:vorhanden?'/test/cli':null,shim:vorhanden,
            desktop_aktion_erlaubt:!nichtStoeren,desktop_grund:nichtStoeren?'desktop_nicht_stoeren':null,
            installation_anbietbar:!nichtStoeren&&!vorhanden,methode:'Fixture'};
        } else if (j.action === 'desktop_cli_installieren') {
          installationen++;
          assert.equal(j.args.cli,'claude');
          assert.equal(j.args.target_hostname,host);
          assert.match(j.args.angebot_id,/^[0-9a-f-]{36}$/);
          vorhanden = true;
        } else {
          gesehen.push(j.args);
        }
        const claim = j.args.target_runtime ? 'daemon-synapse-runtime-claude-1' : 'daemon-' + host + '-1234';
        await db.query("UPDATE specialist_jobs SET status='running',claimed_by=$2 WHERE id=$1",[j.id,claim]);
        assert.equal(await C.completeSpecialistJob(j.id,{status:'done',result},claim),true);
      }
      await pause(25);
    }
  })();

  assert.equal((await start({ ...agents[0],startart:undefined })).error,'startart_erforderlich');
  assert.equal((await start({ ...agents[0],hostname:undefined })).error,'hostname_fehlt');
  assert.equal((await start({ ...agents[1],hostname:host })).error,'startart_ziel_widerspruch');
  assert.equal((await start({ ...agents[2],model:'t25-cli' })).error,'api_modell_erforderlich');
  assert.equal((await start({ ...agents[0],model:'t25-api' })).error,'cli_modell_erforderlich');
  assert.equal((await start({ agents:[agents[0],agents[0]] })).error,'agent_name_doppelt');
  assert.equal((await bestaetige(randomUUID())).error,'bestaetigung_unbekannt_oder_abgelaufen');

  assert.equal((await start({ ...agents[0],desktop_entscheidung:'lokal' })).error,'desktop_nur_im_tray_einrichten');
  assert.equal((await C.leseDesktopCliAngebote({ host, daemonId:'daemon-p30-t25-host-1234' })).length,0);
  await db.query("INSERT INTO desktop_cli_praeferenzen(konto,projekt,hostname,entscheidung) VALUES('legacy',$1,$2,'lokal')",[project,host]);
  const generierung = await start({ ...agents[0], persona:{beschreibung:'Eine optionale Testpersona'} });
  assert.equal(generierung.agents[0].persona,'generieren');
  assert.match(generierung.hinweise.at(-1),/Modellaufruf/);
  assert.equal(generierungen,0);
  const veraltet = await start({ agents });
  assert.equal(veraltet.success,true,JSON.stringify(veraltet));
  await db.query("UPDATE agenten_start_bestaetigungen SET gueltig_bis=NOW()-interval '1 second' WHERE id=$1",[veraltet.bestaetigung_id]);
  assert.equal((await bestaetige(veraltet.bestaetigung_id)).error,'bestaetigung_unbekannt_oder_abgelaufen');
  const vorschau = await start({ agents });
  assert.equal(vorschau.stufe,'rueckfrage');
  assert.equal(vorschau.fall_skill,'fall-agent-start-startart');
  assert.deepEqual(vorschau.agents.map(s => [s.startart,s.ort,s.persona]),
    [['desktop_cli',host,null],['container_cli','claude',null],['api_agent','synapse-api',persona]]);
  assert.equal(await jobzahl(),0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM api_agent_laeufe')).rows[0].n,0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM agent_persona_zuweisungen')).rows[0].n,0);
  assert.equal((await bestaetige(vorschau.bestaetigung_id,{hostname:'fremd'})).error,'bestaetigung_enthaelt_startdaten');
  assert.equal((await bestaetige(vorschau.bestaetigung_id,{grund:'kurz'})).error,'grund_ungueltig');
  assert.equal((await bestaetige(vorschau.bestaetigung_id,{},andereSitzung)).error,'bestaetigung_unbekannt_oder_abgelaufen');

  const antworten = await Promise.all([bestaetige(vorschau.bestaetigung_id),bestaetige(vorschau.bestaetigung_id)]);
  const startAntwort = antworten.find(r => r.results);
  assert.equal(startAntwort?.success,true,JSON.stringify(antworten));
  assert.deepEqual(startAntwort.results.map(s => s.startart),agents.map(s => s.startart));
  assert.equal(antworten.filter(r => r.error==='bestaetigung_unbekannt_oder_abgelaufen').length,1);
  assert.deepEqual(gesehen.map(a => [a.startart,a.target_hostname,a.target_runtime]),
    [['desktop_cli',host,undefined],['container_cli',undefined,'claude']]);
  assert.equal(gesehen[0].desktop_launcher,'native-v1');
  assert.equal(gesehen[0].desktop_cli,'claude');
  assert.equal(gesehen[0].desktop_model,'claude-t25');
  assert.equal(gesehen[1].desktop_launcher,undefined);
  assert.equal(await jobzahl(),2);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM api_agent_laeufe WHERE project=$1',[project])).rows[0].n,1);
  const zugewiesen=(await db.query(`SELECT i.agent_id FROM agent_persona_zuweisungen z
    JOIN agent_identitaeten i ON i.id=z.identity_id`)).rows;
  assert.deepEqual(zugewiesen,[{agent_id:'api'}]);
  assert.match((await db.query('SELECT system_prompt FROM api_agent_laeufe WHERE project=$1',[project])).rows[0].system_prompt,
    /Test-Persona-Kennung/);
  assert.equal(generierungen,0);
  const audit=(await db.query('SELECT agents,grund FROM agenten_start_bestaetigungen WHERE id=$1',[vorschau.bestaetigung_id])).rows[0];
  assert.equal(audit.agents,null);
  assert.equal(audit.grund,'Die drei Testagenten ausdrücklich starten.');
  const desk = agents[0];
  const erneut = await start(desk);
  assert.equal(erneut.agents[0].desktop_grund,null);
  assert.equal(installationen,0,'vorhandene CLI wurde nicht installiert');

  nichtStoeren=true;
  const gesperrt=await start(desk);
  assert.equal(gesperrt.agents[0].desktop_grund,'desktop_nicht_stoeren');
  assert.equal((await bestaetige(gesperrt.bestaetigung_id)).results[0].status,'zurueckgestellt');
  assert.equal(await jobzahl(),2);

  nichtStoeren=false;
  vorhanden=false;
  const d = { host, daemonId:'daemon-' + host + '-1234' };
  const geblockt=await start(desk);
  assert.equal(geblockt.agents[0].desktop_grund,'desktop_nur_im_tray_einrichten');
  assert.equal((await C.leseDesktopCliAngebote(d)).length,0,'Web-Vorschau erzeugt kein Angebot');
  const koordId = randomUUID();
  await db.query("INSERT INTO agent_identitaeten(id,project,name,agent_id,rolle,status,erstellt_von) VALUES($1,$2,'test-koord','test-koord','koordinator','aktiv','test')",[koordId,project]);
  const koord = { akteur:{art:'identitaet',principal:{identity_id:koordId,project,rolle:'koordinator',lauf_id:randomUUID()}} };
  const perWerkzeug = args => C.fuehreAgentenStartAus({action:'spawn',project,...args},koord);
  nichtStoeren=true;
  const stoerGeschuetzt = await perWerkzeug(desk);
  assert.equal(stoerGeschuetzt.agents[0].desktop_grund,'desktop_nicht_stoeren');
  assert.deepEqual(await C.leseDesktopCliAngebote(d),[]);
  nichtStoeren=false;
  const angefragt = await perWerkzeug(desk);
  assert.equal(angefragt.agents[0].desktop_grund,'desktop_nur_im_tray_einrichten');
  const [angebot] = await C.leseDesktopCliAngebote(d);
  assert.equal(angebot.cli,'claude');
  assert.equal(angebot.name,'desktop');
  const id = angebot.angebot_id;
  assert.deepEqual(await C.leseDesktopCliAngebote({...d,accountId:randomUUID()}),[]);
  assert.equal((await C.entscheideDesktopCliAngebot({...d,host:'fremd'},id,'lokal',false,'CLI am Testrechner einrichten')).success,false);
  const waehlen = () => C.entscheideDesktopCliAngebot(d,id,'lokal',false,'CLI am Testrechner einrichten');
  const wahlen = await Promise.all([waehlen(),waehlen()]);
  assert.equal(wahlen.filter(w => w.success).length,1);
  assert.ok(wahlen.find(w => w.success).job_id);
  for (let i=0; i<80 && !vorhanden; i++) await pause(25);
  assert.equal(installationen,1);
  const neu=(await bestaetige((await start(desk)).bestaetigung_id)).results[0];
  assert.equal(neu.success,true,JSON.stringify(neu));
  assert.equal(neu.kontext_gesichert,false);
  const idDesktop=neu.identity_id;
  const epoche=new Date(Date.now()-10000).toISOString();
  const eintrag=(ref,zeit)=>({ref,art:'eingabe',inhalt:ref,zeit});
  assert.deepEqual(await C.importiereSitzungsEintraege(idDesktop,[eintrag('vor-nein',epoche)],{herkunft:'cli'}),
    {aufgenommen:0,uebersprungen:1,grund:'desktop_kontext_aus'});
  await db.query("DELETE FROM desktop_cli_praeferenzen WHERE konto='legacy' AND projekt=$1 AND hostname=$2",[project,host]);
  const freigabe = await perWerkzeug(desk);
  assert.equal(freigabe.agents[0].desktop_grund,'desktop_nur_im_tray_einrichten');
  const [freigabeAngebot] = await C.leseDesktopCliAngebote(d);
  assert.equal(freigabeAngebot.grund,'projekt_freigabe_fehlt');
  const freigegeben = await C.entscheideDesktopCliAngebot(d,freigabeAngebot.angebot_id,'lokal',true,'Kontext für diese Testkennung sichern');
  assert.equal(freigegeben.success,true);
  assert.equal(freigegeben.job_id,undefined);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM desktop_cli_kontext')).rows[0].n,1);

  const k=await C.leseDesktopKontext(idDesktop);
  assert.equal(k.aktiv,true);
  const nachher=new Date(Date.parse(k.seit)+1000).toISOString();
  const importiert=await C.importiereSitzungsEintraege(idDesktop,[eintrag('alter-puffer',epoche),eintrag('neuer-kontext',nachher)],{herkunft:'cli'});
  assert.equal(importiert.aufgenommen,1);
  assert.deepEqual((await db.query('SELECT text FROM hauptagent_verlauf WHERE identity_id=$1',[idDesktop])).rows,[{text:'neuer-kontext'}]);

  vorhanden=false;
  await db.query("UPDATE desktop_cli_praeferenzen SET entscheidung='plattform' WHERE konto='legacy' AND projekt=$1 AND hostname=$2",[project,host]);
  const plattformErneut=await start(desk);
  assert.equal(plattformErneut.agents[0].desktop_grund,'desktop_plattform_gewaehlt');
  assert.equal(installationen,1);
  assert.equal(await jobzahl(),3);
  console.log('P30-T25/T26: gemischter Startsatz, CLI-Prüfung, Störschutz, einmalige Wahl, bestätigte Installation und Kontextstichtag geprüft.');
} finally {
  fertig = true;
  await worker;
  await db?.end();
  await admin.query('DROP SCHEMA IF EXISTS ' + project + ' CASCADE');
  await admin.end();
}
