/**
 * P29-T2 (User 11.12.2026, Memory regel-koordinator-darf-api-freigaben-und-schalter-setzen): Koordinator aendert die Modellliste
 * des API-Budgets, nicht die Hoehe. Nur synapse_test:5433, eigenes privates Schema, kein Anbieteraufruf.
 *   pnpm -C packages/core build && node packages/core/tests/api-budget-koordinator-p29-t2.test.mjs
 * core services/api-agent-dienst.ts setzeApiBudget + services/api-budget-koordinator.ts.
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const repo=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const require=createRequire(join(repo,'packages/core/package.json'));
const url=new URL(process.env.SYNAPSE_DATABASE_URL||process.env.DATABASE_URL||'http://invalid');
assert.equal(url.port,'5433');assert.equal(url.pathname,'/synapse_test');
delete process.env.SYNAPSE_DATABASE_URL;
Object.assign(process.env,{SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1',SYNAPSE_INTERN_TOOL:'0',
 QDRANT_URL:'http://127.0.0.1:1',OLLAMA_URL:'http://127.0.0.1:1'});
const {Pool}=require('pg'),admin=new Pool({connectionString:url.href});
const schema='p29_t2b_'+process.pid+'_'+randomUUID().slice(0,8);
let core,pool;
const err=async f=>{try{await f();return 'kein_fehler';}catch(e){return e.code??e.message;}};
try{
 await admin.query('CREATE SCHEMA '+schema);
 for(const {tablename} of (await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows){
  const q='"'+tablename.replaceAll('"','""')+'"';
  await admin.query('CREATE TABLE '+schema+'.'+q+' (LIKE public.'+q+' INCLUDING ALL)');
 }
 const serials=await admin.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=$1 AND column_default LIKE 'nextval(%'",[schema]);
 for(const [i,r] of serials.rows.entries()){
  await admin.query('CREATE SEQUENCE '+schema+'.s'+i);
  await admin.query('ALTER TABLE '+schema+'."'+r.table_name+'" ALTER COLUMN "'+r.column_name+"\" SET DEFAULT nextval('"+schema+'.s'+i+"'::regclass)");
 }
 url.searchParams.set('options','-c search_path='+schema+',public');process.env.DATABASE_URL=url.href;
 core=await import(pathToFileURL(join(repo,'packages/core/dist/index.js')).href);pool=core.getPool();
 // Zwei API-Modelle mit Preis aus der echten Registry-Struktur.
 await admin.query('INSERT INTO '+schema+".model_registry SELECT * FROM public.model_registry WHERE alias IN ('api-haiku','api-sonnet')");
 assert.equal((await pool.query('SELECT count(*)::int n FROM model_registry')).rows[0].n,2,'Testdaten: api-haiku und api-sonnet in public.model_registry');

 const akteur=async(id,project,rolle,status='aktiv')=>{
  await pool.query("INSERT INTO agent_identitaeten(id,project,name,agent_id,rolle,status,erstellt_von) VALUES($1,$2,$1,$1,$3,$4,'test')",[id,project,rolle,status]);
  return {art:'identitaet',principal:{identity_id:id,agent_id:id,project,rolle}};
 };
 const KO=await akteur('ko-synapse','synapse','koordinator');
 const FREMD=await akteur('ko-fremd','anderes-projekt','koordinator');
 const SUB=await akteur('agent-synapse','synapse','subagent');
 const ALT=await akteur('ko-inaktiv','synapse','koordinator','deaktiviert');
 const USER={art:'user'};
 const neu={erlaubte_modelle:['api-haiku','api-sonnet'],grund:'Test P29-T2 Modellliste'};

 assert.equal(await err(()=>core.setzeApiBudget(KO,{...neu,grenze_usd:1})),'recht_fehlt','erstes Budget setzt nur der User');
 await core.setzeApiBudget(USER,{grenze_usd:11.36,zeitraum:'tag',reset_tag:1,erlaubte_modelle:['api-haiku'],grund:'Test P29-T2 Start'});

 for(const [name,a] of [['Subagent',SUB],['Koordinator fremdes Projekt',FREMD],['inaktiver Koordinator',ALT],
  ['Legacy-Koordinator',{art:'legacy_koordinator',agent_id:'koordinator'}],['ohne Akteur',null]]){
  assert.equal(await err(()=>core.setzeApiBudget(a,neu)),'recht_fehlt',name+' -> recht_fehlt');
 }
 for(const abweichung of [{grenze_usd:100},{zeitraum:'monat'},{reset_tag:5}]){
  assert.equal(await err(()=>core.setzeApiBudget(KO,{...neu,...abweichung})),'recht_fehlt','Koordinator darf nicht aendern: '+Object.keys(abweichung)[0]);
 }
 assert.deepEqual((await core.leseApiBudget()).erlaubte_modelle,['api-haiku'],'nach allen Ablehnungen unveraendert');

 await core.setzeApiBudget(KO,neu);
 const z=(await pool.query('SELECT grenze_usd,zeitraum,reset_tag,erlaubte_modelle,gesetzt_von,setter_identity_id FROM api_agent_budget WHERE id=1')).rows[0];
 assert.deepEqual(z.erlaubte_modelle,['api-haiku','api-sonnet'],'Koordinator setzt die Modellliste');
 assert.equal(Number(z.grenze_usd),11.36,'Betrag unveraendert');assert.equal(z.zeitraum,'tag','Zeitraum unveraendert');
 assert.equal(z.gesetzt_von,'koordinator:ko-synapse','protokolliert wer');assert.equal(z.setter_identity_id,'ko-synapse');
 const audit=(await pool.query("SELECT alt,neu FROM agent_identitaet_audit WHERE identity_id='ko-synapse' AND aktion='api_budget_modelle'")).rows;
 assert.equal(audit.length,1,'ein Audit-Eintrag');assert.deepEqual(audit[0].alt.erlaubte_modelle,['api-haiku']);
 // Unveraenderte Hoehe darf mitgeschickt werden (admin api_budget setzen mit vollem Stand).
 await core.setzeApiBudget(KO,{...neu,grenze_usd:11.36,zeitraum:'tag',reset_tag:1});
 assert.equal(await err(()=>core.entferneApiBudget(KO,{grund:'Test P29-T2'})),'recht_fehlt','Entfernen bleibt beim User');
 assert.equal(await err(()=>core.setzeApiBudget(KO,{erlaubte_modelle:['gibt-es-nicht'],grund:'Test P29-T2'})),'modell_unbekannt','Modellpruefung gilt auch fuer den Koordinator');
 // Derselbe Weg wie das MCP-Tool admin(action:'api_budget', modus:'setzen') ohne grenze_usd.
 const ad=await core.fuehreApiAgentAdminAus('api_budget',{modus:'setzen',erlaubte_modelle:['api-sonnet'],grund:'Test P29-T2 admin'},KO);
 assert.equal(ad.success,true,'admin api_budget setzen als Koordinator: '+JSON.stringify(ad));
 assert.deepEqual((await core.leseApiBudget()).erlaubte_modelle,['api-sonnet']);
 const st=await core.fuehreApiAgentAdminAus('api_budget',{modus:'status'},KO);
 assert.equal(st.success,true,'admin api_budget status als Koordinator: '+JSON.stringify(st));
 const nein=await core.fuehreApiAgentAdminAus('api_budget',{modus:'setzen',erlaubte_modelle:['api-haiku'],grund:'Test P29-T2 admin'},SUB);
 assert.equal(nein.error,'recht_fehlt','admin api_budget setzen als Subagent: '+JSON.stringify(nein));
 console.log('OK api-budget-koordinator-p29-t2');
}finally{
 await pool?.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});
 await admin.end();
}
