/**
 * P30-T4 (thought 35efe99c): taeglicher Abgleich Modelle/Preise/Guthaben.
 *   pnpm -C packages/core build && pnpm -C packages/rest-api build
 *   node packages/rest-api/tests/anbindungen-abgleich-p30-t4.test.mjs   (DATABASE_URL = synapse_test:5433)
 * Nur synapse_test, eigenes privates Schema, Fake-fetch (Netz 0), erfundene Schluessel.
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
for(const k of ['SYNAPSE_DATABASE_URL','SYNAPSE_AGENT_TOKEN','SYNAPSE_ANTHROPIC_API_KEY','ANTHROPIC_API_KEY','ANTHROPIC_BASE_URL','JEV_OPENROUTER_API_KEY','DEEPSEEK_API_KEY',
 'SYNAPSE_OPENROUTER_BASE_URL','SYNAPSE_DEEPSEEK_BASE_URL','SYNAPSE_OPENROUTER_KATALOG_URL'])delete process.env[k];
const KEY_OR='sk-or-test-GEHEIM-p30t4',KEY_DS='sk-ds-test-GEHEIM-p30t4';
Object.assign(process.env,{SYNAPSE_SHELL_JOB:'1',SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1',SYNAPSE_INTERN_TOOL:'0',SYNAPSE_W1B_GATE_TTL_MS:'0',
 SYNAPSE_OPENROUTER_API_KEY:KEY_OR,SYNAPSE_DEEPSEEK_API_KEY:KEY_DS,QDRANT_URL:'http://127.0.0.1:1',OLLAMA_URL:'http://127.0.0.1:1',EMBEDDING_BASE_URL:'http://127.0.0.1:1'});
const {Pool}=require('pg'),admin=new Pool({connectionString:url.href});
const schema='p30_t4_'+process.pid+'_'+randomUUID().slice(0,8);
const failures=[];let pool,checks=0;
function check(ok,label,info){checks++;if(ok)return;failures.push(label);console.error('FAIL '+label+(info!==undefined?' | DEBUG tatsaechlich: '+JSON.stringify(info).slice(0,600):''));}
async function section(name,fn){try{await fn();console.log('ABSCHNITT '+name+' durchlaufen');}catch(e){failures.push(name);console.error('FAIL Abschnitt '+name+': '+e.stack);}}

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
 for(const file of ['agent-profil-schema','agent-api-budget-schema','api-agent-schluessel-schema','api-agent-lauf-schema','anbindung-abgleich-schema']){
  const module=await load('packages/core/dist/db/'+file+'.js');
  await pool.query(Object.values(module).find(v=>typeof v==='string')).catch(e=>console.error('Schema '+file+': '+e.message));
 }
 await pool.query('DELETE FROM model_registry');
 await pool.query(`INSERT INTO model_registry (alias, full_id, provider, context_window, env_required, runtime_binary, runtime_path, corridor_min, corridor_max,
   pricing_input_usd_per_mtok, pricing_output_usd_per_mtok) VALUES
  ('or-a','acme/a','openrouter-api',1000,ARRAY[]::TEXT[],'node','x',73,88,1,2),
  ('ds-x','deepseek-x','deepseek-api',1000,ARRAY[]::TEXT[],'node','x',73,88,1,2),
  ('ds-weg','deepseek-weg','deepseek-api',1000,ARRAY[]::TEXT[],'node','x',73,88,1,2)`);

 let preis=1,anfragen=[];
 const antwort=d=>new Response(JSON.stringify(d),{status:200,headers:{'content-type':'application/json'}});
 const holen=async(ziel,opt)=>{const u=String(ziel);anfragen.push({u,auth:opt?.headers?.Authorization??null});
  if(u.endsWith('/credits'))return antwort({data:{total_credits:20,total_usage:4.5}});
  if(u.endsWith('/user/balance'))return antwort({balance_infos:[{currency:'USD',total_balance:'7.25'}]});
  if(u.includes('deepseek'))return antwort({data:[{id:'deepseek-x'},{id:'deepseek-neu'}]});
  if(u.includes('openrouter'))return antwort({data:[{id:'acme/a',context_length:1000,pricing:{prompt:String(preis/1e6),completion:String(2/1e6)}}]});
  return new Response('x',{status:404});};
 const {abgleichQuellen}=await load('packages/rest-api/dist/services/anbindung-abgleich-quellen.js');
 const quellen=abgleichQuellen({holen});

 await section('A rein: faellig und Preisaenderung',async()=>{
  const jetzt=Date.parse('2026-12-11T12:00:00Z');
  check(C.abgleichFaellig(null,jetzt)&&C.abgleichFaellig('2026-12-10T11:59:00Z',jetzt)&&!C.abgleichFaellig('2026-12-11T00:00:00Z',jetzt),'A 24 Stunden Abstand');
  const p=(e,a)=>({anbieter:'x',modell:'m',eingabe:e,ausgabe:a,context_window:null});
  const d=C.preisAenderungen([p(1,10)],[p(1.2,9)]);
  check(d.length===1&&d[0].prozent===20&&C.preisAenderungen([p(1,1)],[p(1,1)]).length===0,'A groessere Aenderung mit Vorzeichen, gleiche Preise nicht',d);
 });

 await section('B Schalter AUS = kein Netzaufruf',async()=>{
  check(await C.abgleichTakt(quellen)==='aus'&&anfragen.length===0,'B Takt bei AUS',anfragen);
 });

 await section('C Abgleich, Guthaben, Preisverlauf',async()=>{
  await C.setzeProfilProduktSchalter({ebene:'global',funktion:'anbindungen_abgleich',aktiv:true,grund:'Test P30-T4 Abgleich'},{system:'user'});
  check(await C.abgleichTakt(quellen)==='gelaufen','C erster Takt laeuft');
  check(await C.abgleichTakt(quellen)==='nicht_faellig','C zweiter Takt innerhalb 24 h nicht');
  let s=await C.leseAbgleichStand();
  const je=a=>s.anbieter.find(x=>x.anbieter===a);
  check(je('openrouter-api').guthaben_usd===15.5&&je('deepseek-api').guthaben_usd===7.25,'C Guthaben je Anbieter',s.anbieter);
  check(je('deepseek-api').fehlen.join()==='deepseek-weg'&&je('deepseek-api').neu.join()==='deepseek-neu','C neue und fehlende Modelle',je('deepseek-api'));
  check(je('anthropic-api').status==='ohne_zugang','C ohne Schluessel kein Aufruf',je('anthropic-api'));
  check(s.aenderungen.length===0&&!!s.naechster_ab,'C erster Lauf ohne Vergleich',s);
  preis=1.5;
  await C.fuehreAbgleichAus(quellen,'user');
  s=await C.leseAbgleichStand();
  check(s.aenderungen.length===1&&s.aenderungen[0].modell==='or-a'&&s.aenderungen[0].prozent===50&&s.ausloeser==='user','C Preisaenderung seit letztem Abgleich',s.aenderungen);
  check(!JSON.stringify(s).includes('GEHEIM'),'C keine Schluessel im gespeicherten Stand');
  check(anfragen.filter(a=>a.u.includes('openrouter.ai/api/v1/models')).every(a=>a.auth===null),'C Katalogabruf ohne Schluessel');
 });
}finally{
 if(pool)await pool.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});
 await admin.end();
}
console.log('P30-T4: '+(checks-failures.length)+'/'+checks+' Pruefungen bestanden');
process.exit(failures.length?1:0);
