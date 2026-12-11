/**
 * P29-T8 Stufe 6b (User 44492): Uebergabe des laufenden Agenten vor dem Wechsel (agent-uebergabe-anforderung.ts).
 * Nur synapse_test:5433, eigenes privates Schema.
 *   pnpm -C packages/core build && node packages/core/tests/agent-uebergabe-anforderung-p29-t8.test.mjs
 * Schalter wechsel_uebergabe_agent AUS -> schalter_aus; EIN -> Anforderung zugestellt, thought mit Tag uebergabe von der Identitaet
 * nach der Anforderung -> geschrieben; alter thought zaehlt nicht; Frist -> frist_abgelaufen; Env SYNAPSE_WECHSEL_UEBERGABE=0 -> schalter_aus;
 * Identitaet ohne API-Lauf und ohne Zusteller -> kein_zustellweg.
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
delete process.env.SYNAPSE_WECHSEL_UEBERGABE;
const {Pool}=require('pg'),admin=new Pool({connectionString:url.href});
const schema='p29_t8_'+process.pid+'_'+randomUUID().slice(0,8);
const P='p29-t8-projekt';
let core,pool;
try{
 await admin.query('CREATE SCHEMA '+schema);
 for(const t of ['agent_identitaeten','agent_identitaet_audit','agent_profil_schalter','thoughts','api_agent_laeufe']){
  await admin.query('CREATE TABLE '+schema+'.'+t+' (LIKE public.'+t+' INCLUDING ALL)');
 }
 const serials=await admin.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=$1 AND column_default LIKE 'nextval(%'",[schema]);
 for(const [i,r] of serials.rows.entries()){
  await admin.query('CREATE SEQUENCE '+schema+'.s'+i);
  await admin.query('ALTER TABLE '+schema+'.'+r.table_name+' ALTER COLUMN '+r.column_name+" SET DEFAULT nextval('"+schema+'.s'+i+"'::regclass)");
 }
 url.searchParams.set('options','-c search_path='+schema+',public');process.env.DATABASE_URL=url.href;
 core=await import(pathToFileURL(join(repo,'packages/core/dist/index.js')).href);pool=core.getPool();

 const ID='id-agent';
 await pool.query("INSERT INTO agent_identitaeten(id,project,name,agent_id,erstellt_von,startrezept) VALUES($1,$2,$1,$1,'test','{}'::jsonb)",[ID,P]);
 const thought=async(tags,vor_ms=0)=>{
  const t=await core.addThought(P,'hauptagent','Uebergabe Test',tags);
  await pool.query('UPDATE thoughts SET source_identity_id=$2, timestamp=NOW()-make_interval(secs=>$3) WHERE id=$1',[t.id,ID,vor_ms/1000]);
  return t.id;
 };

 // A: Schalter AUS (Standard)
 let zugestellt=[];
 const zustellen=async t=>{zugestellt.push(t);};
 let r=await core.fordereAgentUebergabeAn(ID,{frist_ms:1500,poll_ms:200,zustellen});
 assert.equal(r.status,'schalter_aus','A: Schalter AUS');assert.equal(zugestellt.length,0,'A: nichts zugestellt');

 await pool.query("INSERT INTO agent_profil_schalter(ebene,project,funktion,aktiv,grund,gesetzt_von) VALUES('projekt',$1,'wechsel_uebergabe_agent',true,'Test P29-T8','user')",[P]);
 assert.equal((await core.leseWechselUebergabeSchalter(P)).aktiv,true,'Schalter EIN lesbar');

 // B: alter thought (vor der Anforderung) zaehlt nicht -> Frist
 await thought(['uebergabe'],3_600_000);
 zugestellt=[];
 r=await core.fordereAgentUebergabeAn(ID,{frist_ms:1500,poll_ms:200,zustellen});
 assert.equal(r.status,'frist_abgelaufen','B: alter thought zaehlt nicht');assert.equal(r.thought_id,null);
 assert.equal(zugestellt.length,1,'B: Anforderung zugestellt');
 assert.ok(zugestellt[0].includes(core.WECHSEL_UEBERGABE_MARKE)&&zugestellt[0].includes('uebergabe'),'B: Text nennt Marke und Tag');
 assert.ok(r.hinweis&&r.gewartet_ms>=1400,'B: Hinweis und Wartezeit im Debug');

 // C: Agent schreibt waehrend der Frist -> geschrieben
 let neu=null;
 r=await core.fordereAgentUebergabeAn(ID,{frist_ms:5000,poll_ms:200,zustellen:async()=>{setTimeout(async()=>{neu=await thought(['uebergabe','x']);},400);}});
 assert.equal(r.status,'geschrieben','C: geschrieben');assert.equal(r.thought_id,neu,'C: thought_id des neuen thoughts');
 assert.ok(r.gewartet_ms<4000,'C: kein Warten bis zur Frist');

 // D: thought ohne Tag uebergabe zaehlt nicht (vorher die 1-s-Toleranz der Anforderung verstreichen lassen, sonst zaehlt der thought aus C)
 await new Promise(r=>setTimeout(r,1300));
 r=await core.fordereAgentUebergabeAn(ID,{frist_ms:1200,poll_ms:200,zustellen:async()=>{setTimeout(()=>thought(['sonst']),200);}});
 assert.equal(r.status,'frist_abgelaufen','D: ohne Tag uebergabe');

 // E: Notbremse per Env
 process.env.SYNAPSE_WECHSEL_UEBERGABE='0';
 r=await core.fordereAgentUebergabeAn(ID,{frist_ms:1200,poll_ms:200,zustellen});
 assert.equal(r.status,'schalter_aus','E: Env-Notbremse');
 delete process.env.SYNAPSE_WECHSEL_UEBERGABE;

 // F: ohne API-Lauf und ohne Zusteller
 r=await core.fordereAgentUebergabeAn(ID,{frist_ms:1200,poll_ms:200});
 assert.equal(r.status,'kein_zustellweg','F: kein Zustellweg');
 r=await core.fordereAgentUebergabeAn('id-unbekannt',{frist_ms:1200,zustellen});
 assert.equal(r.status,'fehler','F: unbekannte Identitaet');assert.equal(r.grund,'identitaet_unbekannt');

 // G: Schalter ist nur ausdruecklich schaltbar
 const m=await import(pathToFileURL(join(repo,'packages/core/dist/services/agent-profil-schalter.js')).href);
 assert.ok(m.NUR_AUSDRUECKLICH.includes('wechsel_uebergabe_agent'),'G: NUR_AUSDRUECKLICH');
 assert.ok(m.PROFIL_PRODUKT_FUNKTIONEN.includes('wechsel_uebergabe_agent'),'G: PROFIL_PRODUKT_FUNKTIONEN');
 console.log('OK agent-uebergabe-anforderung-p29-t8 (A-G)');
}finally{
 await pool?.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});
 await admin.end();
}
