/**
 * P30-T9 (thought e57843ca): Ablehnung und Stillstand - Impuls, Aufgabe blockieren, je Anlass einmal, kein Modellsprung.
 *   pnpm -C packages/core build && pnpm -C packages/agents build && node packages/rest-api/tests/agent-meldungen-p30-t9.test.mjs   (DATABASE_URL = synapse_test:5433)
 * Nur synapse_test, eigenes privates Schema, Zustellung durch Attrappen ersetzt.
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const repo=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const load=(...p)=>import(pathToFileURL(join(repo,...p)).href);
const require=createRequire(join(repo,'packages/core/package.json'));
const url=new URL(process.env.SYNAPSE_DATABASE_URL||process.env.DATABASE_URL||'http://invalid');
assert.equal(url.port,'5433');assert.equal(url.pathname,'/synapse_test');
for(const k of ['SYNAPSE_DATABASE_URL','SYNAPSE_AGENT_TOKEN','SYNAPSE_HAUPTAGENT','SYNAPSE_HAUPTAGENT_API','SYNAPSE_ANTHROPIC_API_KEY','ANTHROPIC_API_KEY'])delete process.env[k];
Object.assign(process.env,{SYNAPSE_SHELL_JOB:'1',SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1',SYNAPSE_INTERN_TOOL:'0',SYNAPSE_AGENT_BEZUG_MODUS:'beide',SYNAPSE_W1B_GATE_TTL_MS:'0',
 QDRANT_URL:'http://127.0.0.1:1',OLLAMA_URL:'http://127.0.0.1:1',EMBEDDING_BASE_URL:'http://127.0.0.1:1'});
const {Pool}=require('pg'),admin=new Pool({connectionString:url.href});
const schema='p30_t9_'+process.pid+'_'+randomUUID().slice(0,8);
const P='p30-t9-projekt';
const failures=[];let pool,checks=0;
function check(ok,label,info){checks++;if(ok)return;failures.push(label);console.error('FAIL '+label+(info!==undefined?' | DEBUG tatsaechlich: '+JSON.stringify(info).slice(0,600):''));}
async function section(name,fn){try{await fn();console.log('ABSCHNITT '+name+' durchlaufen');}catch(e){failures.push(name);console.error('FAIL Abschnitt '+name+': '+e.stack);}}
const err=async f=>{try{await f();return 'kein_fehler';}catch(e){return e.code??e.message;}};

try{
 await admin.query('CREATE SCHEMA '+schema);
 for(const {tablename}of(await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows){
  const q='"'+tablename.replaceAll('"','""')+'"';
  await admin.query('CREATE TABLE '+schema+'.'+q+' (LIKE public.'+q+' INCLUDING ALL)');
 }
 const serials=await admin.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=$1 AND column_default LIKE 'nextval(%' ORDER BY 1,2",[schema]);
 for(const [i,r]of serials.rows.entries()){
  const quote=s=>'"'+s.replaceAll('"','""')+'"',sequence=schema+'.private_serial_'+i;
  await admin.query('CREATE SEQUENCE '+sequence);
  await admin.query('ALTER TABLE '+schema+'.'+quote(r.table_name)+' ALTER COLUMN '+quote(r.column_name)+" SET DEFAULT nextval('"+sequence+"'::regclass)");
 }
 url.searchParams.set('options','-c search_path='+schema+',public');process.env.DATABASE_URL=url.href;
 const C=await load('packages/core/dist/index.js');pool=C.getPool();
 for(const file of ['agent-identitaet-schema','agent-bezug-schema','agent-profil-schema','agent-ausweis-schema','agent-ausweis-nr-schema','agent-runtime-auftraege-schema','agent-meldungen-schema']){
  const module=await load('packages/core/dist/db/'+file+'.js');
  await pool.query(Object.values(module).find(v=>typeof v==='string'));
 }
 await pool.query('CREATE SEQUENCE IF NOT EXISTS agent_ausweis_nr');
 const USER={art:'user'};
 const schalter=(funktion,aktiv)=>C.setzeProfilProduktSchalter({ebene:'global',funktion,aktiv,grund:'Test P30-T9 '+funktion},{system:'user'});
 await schalter('alle',true);
 const anlegen=(name,rolle)=>C.W12_DIENSTE.ausweis.agentVorbereiten({project:P,name,rolle,grund:'Test P30-T9'},USER);
 const A=await anlegen('p30-t9-arbeit','subagent'),K=await anlegen('p30-t9-koordinator','koordinator');

 const log=[];let aufgabe={task_id:'P30-T99',status:'in_progress'},blockierbar=true,laeuft=true,stau=[];
 const d={
  direkt:async(p,an,t)=>{log.push(['direkt',an,t]);},channel:async(p,t)=>{log.push(['channel',p,t]);},user:async(p,t)=>{log.push(['user',p,t]);},
  aufgabe:async()=>aufgabe,blockiere:async(p,t)=>{if(!blockierbar)throw new Error('gesperrt');log.push(['blockiere',t]);return true;},
  laeuft:async()=>laeuft,stau:()=>stau,
 };
 const an=(art)=>log.filter(l=>l[0]===art);
 const offen=async()=>(await pool.query('SELECT art,task_blockiert,erledigt_am FROM agent_meldungen WHERE erledigt_am IS NULL ORDER BY id')).rows;

 await section('A Schalter AUS',async()=>{
  check(await C.meldeAblehnung({identity_id:A.identity_id,grund:'refusal',quelle:'test'},d)===null,'A AUS: keine Meldung');
  check((await C.waechterTakt(d)).length===0&&log.length===0,'A AUS: kein Takt, keine Nachricht');
 });

 await section('B Ablehnung',async()=>{
  await schalter('anbindungen_waechter',true);
  const m=await C.meldeAblehnung({identity_id:A.identity_id,grund:'Modell hat abgelehnt (refusal)',anfrage:'Bitte X tun',quelle:'wrapper'},d);
  check(m?.task_id==='P30-T99'&&m.task_blockiert===true,'B Aufgabe blockiert',m);
  check(an('blockiere').length===1,'B blockiere einmal');
  const koord=an('direkt').filter(l=>l[1]===K.agent_id||l[1]==='p30-t9-koordinator');
  check(koord.length===1&&/ABLEHNUNG/.test(koord[0][2])&&/P30-T99/.test(koord[0][2]),'B Impuls an den Koordinator',an('direkt'));
  check(an('channel').length===1&&an('user').length===1,'B Channel und User');
  const agent=an('direkt').filter(l=>l[1]===A.agent_id||l[1]==='p30-t9-arbeit');
  check(agent.length===1&&/naechste Aufgabe/.test(agent[0][2]),'B Agent soll weitermachen',agent);
  check((await offen()).length===1,'B eine offene Meldung');
  const n=log.length;
  check(await C.meldeAblehnung({identity_id:A.identity_id,grund:'Modell hat abgelehnt (refusal)',anfrage:'Bitte X tun',quelle:'wrapper'},d)===null&&log.length===n,'B dieselbe Ablehnung nur einmal je Stunde');
 });

 await section('C Blockieren scheitert, nichts bleibt stehen',async()=>{
  blockierbar=false;log.length=0;
  const m=await C.meldeAblehnung({identity_id:A.identity_id,grund:'andere Ablehnung',quelle:'wrapper'},d);
  check(m&&m.task_blockiert===false&&an('direkt').length>=2,'C Meldung trotzdem zugestellt',m);
  aufgabe=null;log.length=0;
  const o=await C.meldeAblehnung({identity_id:A.identity_id,grund:'ohne Aufgabe',quelle:'wrapper'},d);
  check(o&&o.task_id===null&&an('blockiere').length===0,'C ohne Aufgabe nichts blockiert',o);
  blockierbar=true;aufgabe={task_id:'P30-T99',status:'in_progress'};
 });

 await section('D Stillstand und Stau',async()=>{
  log.length=0;
  await pool.query("INSERT INTO tool_calls (identity_id, agent_id, project, tool, action, ts) VALUES ($1,$2,$3,'x','y',NOW()-INTERVAL '2 hours')",[A.identity_id,A.agent_id,P]).catch(async()=>{
   await pool.query("INSERT INTO tool_calls (identity_id, agent_id, tool_name, ts) VALUES ($1,$2,'x',NOW()-INTERVAL '2 hours')",[A.identity_id,A.agent_id]);
  });
  const neu=await C.waechterTakt(d);
  check(neu.some(s=>s.startsWith('stillstand:'))&&an('direkt').some(l=>/STILLSTAND/.test(l[2])),'D Stillstand gemeldet',neu);
  log.length=0;
  check((await C.waechterTakt(d)).every(s=>!s.startsWith('stillstand:'))&&log.length===0,'D je Anlass einmal');
  check(await err(()=>C.setzeStillstandMinuten(USER,2))==='minuten_ungueltig','D Schwelle geprueft');
  await C.setzeStillstandMinuten(USER,300);
  const ep='ep-'+randomUUID();
  stau=[{name:'embedding_queue',projekt:P,episode:ep,seit_min:400,grund:'haengt',bewertung:'stau',folge_von:null}];
  const s=await C.waechterTakt(d);
  check(s.includes('stau:'+ep),'D Stau ab Schwelle',s);
  stau=[];laeuft=false;
  await C.setzeStillstandMinuten(USER,30);log.length=0;
  await pool.query('DELETE FROM agent_meldungen WHERE art=$1',['stillstand']);
  check((await C.waechterTakt(d)).every(s=>!s.startsWith('stillstand:')),'D ruhender Agent: kein Stillstand');
 });

 await section('E Lesen und Erledigen',async()=>{
  const l=await C.leseMeldungen(USER,{identity_id:A.identity_id});
  check(l.meldungen.length>=2&&l.schalter.aktiv===true,'E Meldungen des Agenten',l.meldungen.length);
  const id=l.meldungen[0].id;
  await C.erledigeMeldung(USER,id);
  check((await C.leseMeldungen(USER,{identity_id:A.identity_id})).meldungen.every(m=>m.id!==id),'E erledigt verschwindet');
  check(await err(()=>C.erledigeMeldung(USER,'x'))==='meldung_unbekannt','E ungueltige Id');
 });

 await section('F Codex-Sperrmeldung',async()=>{
  const R=await load('packages/agents/dist/codex-runtime.js');
  check(R.codexAblehnungAus('This request has been flagged for potentially high-risk cyber activity')!==null,'F Sperrmeldung erkannt');
  check(R.codexAblehnungAus("You've hit your usage limit. Try again in 2 days")===null,'F Kontingent bleibt Kontingent');
  check(R.codexAblehnungAus('ECONNRESET')===null,'F Netzfehler ist keine Ablehnung');
 });
}catch(e){failures.push('Aufbau');console.error(e.stack);}
finally{
 await pool?.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});await admin.end();
}
console.log(`P30-T9: ${checks-failures.length}/${checks}`+(failures.length?' | FEHLER: '+failures.join('; '):''));
process.exit(failures.length?1:0);
