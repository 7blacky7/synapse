/**
 * P30-T8 (thoughts 42dd66f2, e57843ca): Auto-Router - Regeln, Rechte, Takt, Protokoll. Kein echter Modellwechsel (Dienste injiziert).
 *   pnpm -C packages/core build && node packages/rest-api/tests/anbindungen-router-p30-t8.test.mjs   (DATABASE_URL = synapse_test:5433)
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
const schema='p30_t8_'+process.pid+'_'+randomUUID().slice(0,8);
const P='p30-t8-projekt';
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
 for(const file of ['agent-identitaet-schema','agent-bezug-schema','agent-profil-schema','agent-ausweis-schema','agent-ausweis-nr-schema','agent-runtime-auftraege-schema',
  'agent-verbrauch-schema','agent-api-budget-schema','api-agent-freigaben-schema','anbindung-freigaben-schema','anbindung-budget-schema','anbindung-router-schema','api-agent-lauf-schema']){
  const module=await load('packages/core/dist/db/'+file+'.js');
  await pool.query(Object.values(module).find(v=>typeof v==='string'));
 }
 await pool.query('CREATE SEQUENCE IF NOT EXISTS agent_ausweis_nr');
 await pool.query(`INSERT INTO model_registry (alias, full_id, provider, context_window, env_required, runtime_binary, runtime_path, corridor_min, corridor_max,
   pricing_input_usd_per_mtok, pricing_output_usd_per_mtok, output_limit) VALUES
  ('api-haiku','claude-haiku','anthropic-api',200000,ARRAY[]::TEXT[],'node','x',73,88,1,5,1000)
  ON CONFLICT (alias) DO UPDATE SET pricing_input_usd_per_mtok=1, pricing_output_usd_per_mtok=5`);
 const USER={art:'user'};
 const schalter=(funktion,aktiv,ebene='global',project)=>C.setzeProfilProduktSchalter({ebene,...(project?{project}:{}),funktion,aktiv,grund:'Test P30-T8 '+funktion},{system:'user'});
 await schalter('alle',true);
 await C.setzeApiBudget(USER,{grenze_usd:100,zeitraum:'tag',erlaubte_modelle:['api-haiku'],grund:'Test P30-T8 Budget'});
 const anlegen=(name,rolle)=>C.W12_DIENSTE.ausweis.agentVorbereiten({project:P,name,rolle,grund:'Test P30-T8'},USER);
 const A=await anlegen('p30-t8-arbeit','subagent'),K=await anlegen('p30-t8-koordinator','koordinator');
 const KOORD={art:'identity',identity_id:K.identity_id};
 const modell=m=>pool.query('UPDATE agent_identitaeten SET modell_bestaetigt=$2 WHERE id=$1',[A.identity_id,m]);
 const CLI=[{anbieter:'claude',modell:'claude-a'},{anbieter:'codex',modell:'codex/gpt-b'}];
 const setze=(akteur,kette,aktiv=true,regeln)=>C.setzeRouter(akteur,{identity_id:A.identity_id,aktiv,kette,regeln});
 const wechsel=[];let laeuft=true,wirft=null;
 const dienste={laeuft:async()=>laeuft,wechsle:async w=>{if(wirft)throw Object.assign(new Error(wirft),{code:wirft});wechsel.push(w);await modell(w.nach.modell.replace(/^codex\//,''));}};
 const takt=async()=>(await C.routerTakt(dienste))[0]?.ergebnis;
 const altern=()=>pool.query("UPDATE anbindung_router_protokoll SET erstellt_am=erstellt_am-INTERVAL '1 hour'");
 const kontingent=(rt,an)=>an?pool.query("INSERT INTO runtime_ueberwachung_stand (runtime,kontingent_bis) VALUES ($1,NOW()+INTERVAL '1 hour') ON CONFLICT (runtime) DO UPDATE SET kontingent_bis=EXCLUDED.kontingent_bis",[rt])
  :pool.query('UPDATE runtime_ueberwachung_stand SET kontingent_bis=NULL WHERE runtime=$1',[rt]);

 await section('A reine Regeln',async()=>{
  const k=[{anbieter:'claude',modell:'x',basis_ein:null,basis_aus:null},{anbieter:'anthropic-api',modell:'api-haiku',basis_ein:1,basis_aus:5}];
  const lage=(o={})=>({frei:()=>true,kontingent:new Set(),budget:new Map(),preise:new Map([['api-haiku',{ein:1,aus:5}]]),...o});
  const R=C.ROUTER_STANDARD_REGELN;
  check(C.waehleRouterStufe(k,0,lage(),R,false).ziel===null,'A ohne Anlass kein Wechsel');
  check(C.waehleRouterStufe(k,0,lage({kontingent:new Set(['claude'])}),R,false).ziel===1,'A Kontingent -> naechste Stufe');
  check(C.waehleRouterStufe(k,0,lage({kontingent:new Set(['claude'])}),{...R,kontingent:false},false).ziel===null,'A Regel aus -> kein Wechsel');
  check(C.waehleRouterStufe(k,-1,lage({kontingent:new Set(['claude'])}),R,false).grund==='modell_nicht_in_reihenfolge','A fremdes Modell bleibt');
  check(C.waehleRouterStufe(k,1,lage(),R,false).ziel===null&&C.waehleRouterStufe(k,1,lage(),R,true).anlass==='zurueck','A zurueck nur nach Router-Wechsel');
  check(C.waehleRouterStufe(k,0,lage({kontingent:new Set(['claude']),budget:new Map([['anthropic-api',95]])}),R,false).grund==='keine_freie_stufe','A Ziel mit vollem Budget scheidet aus');
  const teurer=lage({preise:new Map([['api-haiku',{ein:1.3,aus:5}]])});
  check(C.routerSperrgrund(k[1],teurer,{...R,preis:true,preis_prozent:20})==='preis'&&C.routerSperrgrund(k[1],teurer,{...R,preis:true,preis_prozent:50})===null,'A Preisschwelle');
  check(C.routerSperrgrund(k[1],lage({preise:new Map()}),R)==='preis_unbekannt','A API ohne Preis scheidet aus');
 });

 await section('B Schalter AUS',async()=>{
  check(await err(()=>setze(USER,CLI))==='funktion_aus','B kein Speichern');
  check((await C.routerTakt(dienste)).length===0,'B kein Takt');
 });

 await section('C Rechte und Pruefungen',async()=>{
  await schalter('anbindungen_router',true);await schalter('anbindungen_freigaben',true);
  check(await err(()=>setze({art:'identity',identity_id:A.identity_id},CLI))!=='kein_fehler','C Arbeitsagent darf nicht');
  check(await err(()=>setze(KOORD,CLI))==='kein_fehler','C Projekt-Koordinator: Abo-Stufen');
  check(await err(()=>setze(KOORD,[CLI[0],{anbieter:'anthropic-api',modell:'api-haiku'}]))==='recht_fehlt','C API-Stufe braucht Geldrecht');
  check(await err(()=>setze(USER,[CLI[0]]))==='kette_zu_kurz','C mindestens zwei Stufen');
  check(await err(()=>setze(USER,[CLI[0],CLI[0]]))==='kette_ungueltig','C keine doppelte Stufe');
  await C.setzeAnbindungFreigabe(USER,{anbieter:'codex',modell:'codex/gesperrt',frei:false,grund:'Test P30-T8 Sperre'});
  check(await err(()=>setze(USER,[CLI[0],{anbieter:'codex',modell:'codex/gesperrt'}]))==='modell_nicht_erlaubt','C nur freigeschaltete Modelle');
  check(await err(()=>setze(USER,CLI,true,{preis_prozent:0}))==='preis_prozent_ungueltig','C Schwelle geprueft');
 });

 await section('D Takt, Protokoll, Rueckkehr',async()=>{
  await setze(USER,CLI);await modell('claude-a');
  check(await takt()==='alles_in_ordnung','D ohne Anlass nichts');
  await kontingent('claude',true);laeuft=false;
  check(await takt()==='agent_ruht'&&wechsel.length===0,'D ruhender Agent wird nicht gestartet');
  laeuft=true;
  check(await takt()==='gewechselt'&&wechsel[0]?.nach.modell==='codex/gpt-b','D Kontingent -> codex',wechsel);
  check(await takt()==='ruhezeit','D Ruhezeit');
  await altern();
  check(await takt()==='alles_in_ordnung','D bleibt, solange Kontingent fehlt');
  await kontingent('claude',false);
  check(await takt()==='gewechselt'&&wechsel[1]?.nach.modell==='claude-a','D zurueck zur ersten Stufe',wechsel);
  const s=await C.leseRouter(USER,A.identity_id);
  check(s.protokoll.length===2&&s.protokoll.every(p=>p.erfolg)&&s.kette[0].aktuell===true,'D Protokoll und aktive Stufe',s.protokoll);
  await altern();await modell('claude-von-hand');await kontingent('claude',true);
  check(await takt()==='modell_nicht_in_reihenfolge'&&wechsel.length===2,'D Handwahl bleibt');
  await modell('claude-a');wirft='kein_startrezept';
  check(String(await takt()).startsWith('fehlgeschlagen'),'D Ablehnung wird gemeldet');
  const f=(await C.leseRouter(USER,A.identity_id)).protokoll[0];
  check(f.erfolg===false&&f.fehler==='kein_startrezept','D Fehlschlag im Protokoll',f);
  check(await takt()==='ruhezeit','D keine Fehlerschleife');
  wirft=null;await kontingent('claude',false);
  await setze(USER,CLI,false);await altern();
  check((await C.routerTakt(dienste)).length===0,'D Router aus = kein Takt');
 });
 await section('E P29-T7 Budget hält die Router-Stufe',async()=>{
  await setze(USER,[{anbieter:'anthropic-api',modell:'api-haiku'},CLI[0]]);
  await C.legeApiLaufAn({identity_id:A.identity_id,project:P,agent_id:A.agent_id,rolle:'subagent',modell:'api-haiku',anbieter:'anthropic-api',gestartet_von:'test'});
  await pool.query("UPDATE api_agent_laeufe SET status='pausiert',letzter_fehler='anbieter_budget_erschoepft' WHERE identity_id=$1",[A.identity_id]);
  const vorher=wechsel.length;
  check(await takt()==='anbieter_budget_erschoepft'&&wechsel.length===vorher,'E Budgetpause blockiert einen automatischen Router-Wechsel');
  const s=await C.leseRouter(USER,A.identity_id);
  check(s.budget_sperre?.code==='anbieter_budget_erschoepft'&&s.budget_sperre?.loesung.includes('fortsetzen'),'E Router-Stand zeigt Grund und Abhilfe',s.budget_sperre);
  const preis=C.routerSperrgrund({anbieter:'ollama-api',modell:'ep-test',basis_ein:0,basis_aus:0},
    {frei:()=>true,kontingent:new Set(),budget:new Map(),preise:new Map([['ep-test',{ein:0,aus:0}]])},C.ROUTER_STANDARD_REGELN);
  check(preis===null,'E geprüfter Ollama-Nulltarif ist im Router ein gültiger Preis');
 });
}catch(e){failures.push('Aufbau');console.error(e.stack);}
finally{
 await pool?.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});await admin.end();
}
console.log(`P30-T8: ${checks-failures.length}/${checks}`+(failures.length?' | FEHLER: '+failures.join('; '):''));
process.exit(failures.length?1:0);
