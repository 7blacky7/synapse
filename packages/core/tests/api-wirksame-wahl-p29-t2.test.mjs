/**
 * P29-T2 (User 11.12.2026 "ueberall geblockt", Befund thought 3a64ef47 A1): gescheiterte API-Laufwahl des Hauptagenten.
 * Nur synapse_test:5433, eigenes privates Schema.
 *   pnpm -C packages/core build && node packages/core/tests/api-wirksame-wahl-p29-t2.test.mjs
 * core services/api-agent-auswahl.ts leseWirksameApiLaufWahl:
 *   Schalter api_laufwahl_robust AUS -> Bestand (Wahl bleibt); EIN -> phase 'fehler' wird entfernt (mit Audit);
 *   phase 'aktiv' und 'wechsel' bleiben immer unveraendert.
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
const schema='p29_t2_'+process.pid+'_'+randomUUID().slice(0,8);
const P='p29-t2-projekt';
let core,pool;
try{
 await admin.query('CREATE SCHEMA '+schema);
 for(const t of ['agent_identitaeten','agent_identitaet_audit','agent_profil_schalter']){
  await admin.query('CREATE TABLE '+schema+'.'+t+' (LIKE public.'+t+' INCLUDING ALL)');
 }
 // Eigene Sequenzen, damit der Test keine public-Sequenz verbraucht.
 const serials=await admin.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=$1 AND column_default LIKE 'nextval(%'",[schema]);
 for(const [i,r] of serials.rows.entries()){
  await admin.query('CREATE SEQUENCE '+schema+'.s'+i);
  await admin.query('ALTER TABLE '+schema+'.'+r.table_name+' ALTER COLUMN '+r.column_name+" SET DEFAULT nextval('"+schema+'.s'+i+"'::regclass)");
 }
 url.searchParams.set('options','-c search_path='+schema+',public');process.env.DATABASE_URL=url.href;
 core=await import(pathToFileURL(join(repo,'packages/core/dist/index.js')).href);pool=core.getPool();

 const anlegen=async(id,phase)=>pool.query(
  "INSERT INTO agent_identitaeten(id,project,name,agent_id,erstellt_von,startrezept) VALUES($1,$2,$1,$1,'test',$3::jsonb)",
  [id,P,JSON.stringify({api_lauf_wahl:{laufart:'api',modell:'ds-flash',anbieter:'deepseek-api',phase,fehler:'stop_fehlgeschlagen'}})]);
 for(const phase of ['fehler','aktiv','wechsel']) await anlegen('id-'+phase,phase);

 assert.equal((await core.leseWirksameApiLaufWahl('id-fehler'))?.phase,'fehler','P29-T2 Schalter AUS: Bestand, Wahl bleibt');

 await pool.query("INSERT INTO agent_profil_schalter(ebene,project,funktion,aktiv,grund,gesetzt_von) VALUES('projekt',$1,'api_laufwahl_robust',true,'Test P29-T2','user')",[P]);
 assert.equal(await core.leseWirksameApiLaufWahl('id-fehler'),null,'P29-T2 Schalter EIN: gescheiterte Wahl zaehlt nicht');
 assert.equal(await core.leseApiLaufWahl('id-fehler'),null,'P29-T2 Schalter EIN: Wahl ist aus startrezept entfernt');
 const audit=await pool.query("SELECT aktion FROM agent_identitaet_audit WHERE identity_id='id-fehler'");
 assert.equal(audit.rows[0]?.aktion,'api_laufwahl_fehler_aufgeloest','P29-T2 Audit der Aufloesung');
 assert.equal((await core.leseWirksameApiLaufWahl('id-aktiv'))?.phase,'aktiv','P29-T2: aktive Wahl bleibt');
 assert.equal((await core.leseWirksameApiLaufWahl('id-wechsel'))?.phase,'wechsel','P29-T2: laufender Wechsel bleibt');
 assert.equal(await core.leseWirksameApiLaufWahl('id-unbekannt'),null,'P29-T2: unbekannte Identitaet -> null');
 console.log('OK api-wirksame-wahl-p29-t2');
}finally{
 await pool?.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});
 await admin.end();
}
