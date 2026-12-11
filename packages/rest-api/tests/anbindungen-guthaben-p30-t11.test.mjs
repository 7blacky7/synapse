/**
 * P30-T11 (User 11.12.2026): Anbieter-Guthaben - Warnung unter der Schwelle, einmal je Anbieter und Tag, Schwelle nur mit Geldrecht.
 *   pnpm -C packages/core build && node packages/rest-api/tests/anbindungen-guthaben-p30-t11.test.mjs   (DATABASE_URL = synapse_test:5433)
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
const schema='p30_t11_'+process.pid+'_'+randomUUID().slice(0,8);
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
 url.searchParams.set('options','-c search_path='+schema+',public');process.env.DATABASE_URL=url.href;
 const C=await load('packages/core/dist/index.js');pool=C.getPool();
 for(const file of ['agent-identitaet-schema','agent-bezug-schema','agent-profil-schema','anbindung-freigaben-schema','anbindung-budget-schema','agent-meldungen-schema']){
  const module=await load('packages/core/dist/db/'+file+'.js');
  await pool.query(Object.values(module).find(v=>typeof v==='string'));
 }
 const USER={art:'user'};
 const L=[{anbieter:'openrouter-api',guthaben_usd:2.5},{anbieter:'deepseek-api',guthaben_usd:50},{anbieter:'anthropic-api',guthaben_usd:null}];

 await section('A reine Auswahl',async()=>{
  check(C.guthabenUnterSchwelle(L,5).map(z=>z.anbieter).join()==='openrouter-api','A nur abgerufene Werte unter der Schwelle');
  check(C.guthabenUnterSchwelle(L,0).length===0,'A Schwelle 0 = keine Warnung');
  check(C.guthabenUnterSchwelle(L,100).length===2&&!C.guthabenUnterSchwelle(L,100).some(z=>z.guthaben_usd===null),'A ohne abgerufenes Guthaben keine Aussage');
 });

 await section('B Schwelle und Rechte',async()=>{
  check(await C.leseGuthabenSchwelle()===C.GUTHABEN_SCHWELLE_STANDARD_USD,'B Standardschwelle');
  check(await err(()=>C.setzeGuthabenSchwelle({art:'identity',identity_id:'x'},10))==='recht_fehlt','B Agent darf nicht');
  check(await err(()=>C.setzeGuthabenSchwelle(USER,-1))==='schwelle_ungueltig'&&await err(()=>C.setzeGuthabenSchwelle(USER,1.5))==='schwelle_ungueltig','B ungueltige Werte');
  check(await C.setzeGuthabenSchwelle(USER,5)===5&&await C.leseGuthabenSchwelle()===5,'B setzen und lesen');
 });

 await section('C Meldung einmal je Anbieter und Tag',async()=>{
  const log=[];const melde=async t=>{log.push(t);};
  check((await C.meldeGuthaben(L,melde)).length===0&&log.length===0,'C Schalter AUS = keine Meldung');
  await C.setzeProfilProduktSchalter({ebene:'global',funktion:'anbindungen_budget',aktiv:true,grund:'Test P30-T11 budget'},{system:'user'});
  const tag=new Date('2026-12-11T10:00:00Z');
  check((await C.meldeGuthaben(L,melde,tag)).join()==='openrouter-api'&&log.length===1&&/2\.5/.test(log[0]),'C eine Meldung',log);
  check((await C.meldeGuthaben(L,melde,tag)).length===0&&log.length===1,'C am selben Tag nicht noch einmal');
  check((await C.meldeGuthaben(L,melde,new Date('2026-12-12T10:00:00Z'))).length===1&&log.length===2,'C am naechsten Tag wieder');
 });
}catch(e){failures.push('Aufbau');console.error(e.stack);}
finally{
 await pool?.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});await admin.end();
}
console.log(`P30-T11: ${checks-failures.length}/${checks}`+(failures.length?' | FEHLER: '+failures.join('; '):''));
process.exit(failures.length?1:0);
