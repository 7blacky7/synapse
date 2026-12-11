/**
 * P30-T5 (thought 35efe99c): Budget je Anbieter - Warnung 80/90 %, Sperre bei 100 %, Meldung genau einmal, Preishinweis.
 *   pnpm -C packages/core build && pnpm -C packages/rest-api build
 *   node packages/rest-api/tests/anbindungen-budget-p30-t5.test.mjs   (DATABASE_URL = synapse_test:5433)
 * Nur synapse_test, eigenes privates Schema, kein Anbieteraufruf.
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
const schema='p30_t5_'+process.pid+'_'+randomUUID().slice(0,8);
const P='p30-t5-projekt';
const failures=[];let pool,checks=0;
function check(ok,label,info){checks++;if(ok)return;failures.push(label);console.error('FAIL '+label+(info!==undefined?' | DEBUG tatsaechlich: '+JSON.stringify(info).slice(0,600):''));}
async function section(name,fn){try{await fn();console.log('ABSCHNITT '+name+' durchlaufen');}catch(e){failures.push(name);console.error('FAIL Abschnitt '+name+': '+e.stack);}}
const err=async f=>{try{await f();return 'kein_fehler';}catch(e){return e.code??e.message;}};
const warte=()=>new Promise(r=>setTimeout(r,400));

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
 for(const file of ['agent-identitaet-schema','agent-bezug-schema','agent-profil-schema','agent-ausweis-schema','agent-ausweis-nr-schema','agent-runtime-auftraege-schema',
  'agent-verbrauch-schema','agent-api-budget-schema','api-agent-freigaben-schema','anbindung-freigaben-schema','anbindung-budget-schema']){
  const module=await load('packages/core/dist/db/'+file+'.js');
  await pool.query(Object.values(module).find(v=>typeof v==='string'));
 }
 await pool.query('CREATE SEQUENCE IF NOT EXISTS agent_ausweis_nr');
 await pool.query(`INSERT INTO model_registry (alias, full_id, provider, context_window, env_required, runtime_binary, runtime_path, corridor_min, corridor_max,
   pricing_input_usd_per_mtok, pricing_output_usd_per_mtok, output_limit) VALUES
  ('api-haiku','claude-haiku','anthropic-api',200000,ARRAY[]::TEXT[],'node','x',73,88,1,5,1000)
  ON CONFLICT (alias) DO UPDATE SET pricing_input_usd_per_mtok=1, pricing_output_usd_per_mtok=5`);
 const USER={art:'user'};
 const schalter=(funktion,aktiv,ebene='global',project)=>C.setzeProfilProduktSchalter({ebene,...(project?{project}:{}),funktion,aktiv,grund:'Test P30-T5 '+funktion},{system:'user'});
 await schalter('alle',true);await schalter('api_agenten',true,'projekt',P);
 await C.setzeApiSchalter(USER,{aktiv:true,grund:'Test P30-T5 API'});
 await C.setzeApiBudget(USER,{grenze_usd:100,zeitraum:'tag',erlaubte_modelle:['api-haiku'],grund:'Test P30-T5 gross'});
 const W=await C.W12_DIENSTE.ausweis.agentVorbereiten({project:P,name:'p30-t5-arbeit',rolle:'subagent',grund:'Test P30-T5'},USER);
 await C.setzeApiFreigabe(USER,{identity_id:W.identity_id,modelle:['api-haiku'],grund:'Test P30-T5 Freigabe'});
 const reserviere=()=>C.reserviereApiAufruf({zugang:'agent',identity_id:W.identity_id,project:P,modell:'api-haiku',max_tokens:1000,eingabe_zeichen:300});
 const meldungen=async()=>(await pool.query('SELECT schluessel,text FROM anbindung_warnungen ORDER BY am')).rows;

 await section('A Stufen und Rechte',async()=>{
  check([0,79.9,80,90,100].map(C.budgetStufe).join()==='ok,ok,warnung,kritisch,gesperrt','A Stufen 80/90/100');
  check(await err(()=>C.setzeAnbieterBudget({art:'identity',identity_id:W.identity_id},{anbieter:'anthropic-api',grenze_usd:1,grund:'Test P30-T5 x'}))==='recht_fehlt','A Arbeitsagent darf kein Budget setzen');
  check(await err(()=>C.setzeAnbieterBudget(USER,{anbieter:'codex',grenze_usd:1,grund:'Test P30-T5 x'}))==='anbieter_unbekannt','A Abo-CLI hat kein Geldbudget');
  check(await err(()=>C.setzeAnbieterBudget(USER,{anbieter:'anthropic-api',grenze_usd:0,grund:'Test P30-T5 x'}))==='grenze_ungueltig','A Grenze > 0');
 });

 await section('B Schalter AUS = keine Sperre',async()=>{
  await C.setzeAnbieterBudget(USER,{anbieter:'anthropic-api',grenze_usd:0.01,zeitraum:'tag',grund:'Test P30-T5 klein'});
  check((await reserviere()).reserviert_usd>0&&(await reserviere()).reserviert_usd>0,'B AUS: trotz kleiner Grenze reserviert');
 });

 await section('C Warnung und Sperre',async()=>{
  await pool.query('DELETE FROM api_agent_reservierungen');
  await schalter('anbindungen_budget',true);
  const einzel=(await reserviere()).reserviert_usd;
  await pool.query('DELETE FROM api_agent_reservierungen');
  await C.setzeAnbieterBudget(USER,{anbieter:'anthropic-api',grenze_usd:Math.max(0.01,Math.round(einzel*2.3*10000)/10000),zeitraum:'tag',grund:'Test P30-T5 zwei Aufrufe'});
  await reserviere();await reserviere();await warte();
  check(await err(reserviere)==='anbieter_budget_erschoepft','C dritter Aufruf gesperrt');
  await warte();await err(reserviere);await warte();
  const m=await meldungen();
  check(m.filter(x=>x.schluessel.endsWith(':gesperrt')).length===1,'C Sperre genau einmal gemeldet',m);
  check(m.some(x=>/:(warnung|kritisch)$/.test(x.schluessel)),'C Warnung vor der Sperre',m);
  const inbox=(await pool.query("SELECT count(*)::int n FROM specialist_inbox WHERE to_agent='user'")).rows[0].n;
  check(inbox===m.length,'C jede Meldung liegt in der User-Inbox',{inbox,meldungen:m.length});
  const u=await C.leseAnbieterBudgets();
  check(u.length===1&&u[0].verbraucht_usd>0&&u[0].prozent>=80,'C Uebersicht mit Verbrauch und Prozent',u);
  await C.setzeAnbieterBudget(USER,{anbieter:'anthropic-api',grenze_usd:null,grund:'Test P30-T5 weg'});
  check((await reserviere()).reserviert_usd>0,'C ohne Anbieter-Budget gilt nur das globale');
 });

 await section('D Preishinweis',async()=>{
  const texte=[];const melde=async t=>{texte.push(t);};
  const ae=[{anbieter:'openrouter-api',modell:'or-a',prozent:25},{anbieter:'openrouter-api',modell:'or-b',prozent:3}];
  check(await C.meldePreisAenderungen('42',ae,melde)&&!(await C.meldePreisAenderungen('42',ae,melde)),'D einmal je Abgleich');
  check(texte.length===1&&texte[0].includes('or-a')&&!texte[0].includes('or-b'),'D nur ab 10 Prozent',texte);
 });
}finally{
 if(pool)await pool.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});
 await admin.end();
}
console.log('P30-T5: '+(checks-failures.length)+'/'+checks+' Pruefungen bestanden');
process.exit(failures.length?1:0);
