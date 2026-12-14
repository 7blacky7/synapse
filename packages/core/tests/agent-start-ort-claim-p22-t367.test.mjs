/**
 * P22-T367 (a): Ein Claim und ein rotate duerfen den Startort eines Container-Agenten nicht auf daemon setzen.
 *   C1 rotate (Auftrag) ohne target_runtime -> container/claude bleibt.
 *   C2 Claim (PC-Daemon, Host) auf rotate/wake/zustellen-artige Jobs -> container/claude bleibt.
 *   C3 spawn (Auftrag) mit target_hostname ist der AUSDRUECKLICHE Weg: daemon/pc-1; ein anschliessender Claim traegt den Host nach.
 *   C4 Claim bei unbekanntem Ort (start_ort leer) setzt daemon (erste Kenntnis), Container-Spawn setzt container.
 *   C5 Befund-Nachstellung: container/claude -> rotate-Claim vom PC -> weiterhin container.
 * Nur synapse_test:5433, eigenes privates Schema, kein Netz. Herkunft: agent-start-ort-p22-t113.test.mjs.
 *   node packages/core/tests/agent-start-ort-claim-p22-t367.test.mjs   (nach Core-Build)
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const repo=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const load=(...p)=>import(pathToFileURL(join(repo,...p)).href);
const require=createRequire(join(repo,'packages/core/package.json'));
const url=new URL(process.env.DATABASE_URL||'http://invalid');
assert.equal(url.port,'5433');assert.equal(url.pathname,'/synapse_test');
for(const k of ['SYNAPSE_DATABASE_URL','SYNAPSE_AGENT_TOKEN','SYNAPSE_AGENT_IDENTITY_ID','SYNAPSE_AUTH_DISABLED','SYNAPSE_MAIN_SYNAPSE','SYNAPSE_HAUPTAGENT','SYNAPSE_AGENTEN_AUSWEIS'])delete process.env[k];
Object.assign(process.env,{SYNAPSE_SHELL_JOB:'1',SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1',SYNAPSE_INTERN_TOOL:'0',
 SYNAPSE_AGENT_BEZUG_MODUS:'beide',SYNAPSE_W1B_GATE_TTL_MS:'0',
 QDRANT_URL:'http://127.0.0.1:1',OLLAMA_URL:'http://127.0.0.1:1',EMBEDDING_BASE_URL:'http://127.0.0.1:1'});
globalThis.fetch=async()=>{throw Error('Testnetz gesperrt');};
const {Pool}=require('pg'),admin=new Pool({connectionString:url.href});
const schema='p22_t367_'+process.pid+'_'+randomUUID().slice(0,8);
const failures=[];let pool,checks=0;
function check(ok,label,detail){checks++;if(!ok){failures.push(label);console.error('FAIL '+label+(detail===undefined?'':' '+JSON.stringify(detail)));}}

try{
 await admin.query('CREATE SCHEMA '+schema);
 for(const {tablename}of(await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows){
  const q='"'+tablename.replaceAll('"','""')+'"';
  await admin.query('CREATE TABLE '+schema+'.'+q+' (LIKE public.'+q+' INCLUDING ALL)');
 }
 url.searchParams.set('options','-c search_path='+schema+',public');process.env.DATABASE_URL=url.href;
 const C=await load('packages/core/dist/index.js');pool=C.getPool();
 for(const file of ['agent-identitaet-schema','agent-bezug-schema','agent-profil-schema','agent-start-ort-schema']){
  const module=await load('packages/core/dist/db/'+file+'.js');
  const sql=Object.values(module).find(v=>typeof v==='string');await pool.query(sql);await pool.query(sql);
 }
 const P='p367-'+randomUUID().slice(0,6),A=randomUUID(),B=randomUUID(),N=randomUUID();
 const ident=(id,agent,rolle)=>pool.query("INSERT INTO agent_identitaeten(id,project,agent_id,name,rolle,status,erstellt_von) VALUES($1,$2,$3,$3,$4,'aktiv','test-t367')",[id,P,agent,rolle]);
 await ident(A,'astra-artig','subagent');await ident(B,'spez-pc','subagent');await ident(N,'neu-unbekannt','subagent');
 const ort=async id=>(await pool.query('SELECT start_ort,start_ziel,start_ort_quelle FROM agent_identitaeten WHERE id=$1',[id])).rows[0];
 await C.setzeProfilProduktSchalter({ebene:'projekt',project:P,funktion:'agent_start_ort',aktiv:true,grund:'Test T367 EIN'},{system:'user'});

 // C1 + C5: Container-Agent, danach rotate ohne Ziel (Auftrag) und Claim des PC-Daemons
 await C.merkeStartOrtAusJob({project:P,action:'spawn',args:{identity_id:A,target_runtime:'claude'},quelle:'specialist_jobs:auftrag'});
 let o=await ort(A);check(o.start_ort==='container'&&o.start_ziel==='claude','Ausgang container/claude',o);
 await C.merkeStartOrtAusJob({project:P,action:'rotate',args:{identity_id:A,name:'astra-artig',target_hostname:'cachyos-x64'},quelle:'specialist_jobs:auftrag'});
 o=await ort(A);check(o.start_ort==='container'&&o.start_ziel==='claude','C1 rotate (Auftrag) ueberschreibt Container nicht',o);
 await C.merkeStartOrtAusJob({project:P,action:'rotate',args:{identity_id:A,name:'astra-artig'},hostname:'cachyos-x64',quelle:'specialist_jobs:claim'});
 o=await ort(A);check(o.start_ort==='container'&&o.start_ziel==='claude','C5 rotate-Claim vom PC ueberschreibt Container nicht (Befund 45c236de)',o);
 for(const action of ['wake','spawn']){
  await C.merkeStartOrtAusJob({project:P,action,args:{identity_id:A,name:'astra-artig'},hostname:'cachyos-x64',quelle:'specialist_jobs:claim'});
  o=await ort(A);check(o.start_ort==='container'&&o.start_ziel==='claude','C2 Claim '+action+' ueberschreibt Container nicht',o);
 }

 // C3: spawn per Auftrag mit Hostziel ist der ausdrueckliche Weg
 await C.merkeStartOrtAusJob({project:P,action:'spawn',args:{identity_id:B,name:'spez-pc',target_hostname:'pc-1'},quelle:'specialist_jobs:auftrag'});
 o=await ort(B);check(o.start_ort==='daemon','C3 spawn (Auftrag) ohne Runtime -> daemon',o);
 await C.merkeStartOrtAusJob({project:P,action:'spawn',args:{identity_id:B,name:'spez-pc'},hostname:'pc-2',quelle:'specialist_jobs:claim'});
 o=await ort(B);check(o.start_ort==='daemon'&&o.start_ziel==='pc-2'&&o.start_ort_quelle==='specialist_jobs:claim','C3 Claim traegt den Host nach',o);

 // C4: unbekannter Ort -> Claim setzt daemon (erste Kenntnis)
 await C.merkeStartOrtAusJob({project:P,action:'spawn',args:{identity_id:N,name:'neu-unbekannt'},hostname:'pc-3',quelle:'specialist_jobs:claim'});
 o=await ort(N);check(o.start_ort==='daemon'&&o.start_ziel==='pc-3','C4 Claim bei unbekanntem Ort -> daemon',o);
 // A1 (ahorn): ein ausdruecklicher spawn setzt den Ort schon beim Einreihen (Wechsel container -> PC); der Claim bestaetigt nur.
 // Belegt im Code: reiheSpecialistJobEin ruft nach dem INSERT merkeStartOrtAusJobSicher(..., 'specialist_jobs:auftrag'), dort ist nur_ergaenzen fuer spawn false.
 const W=randomUUID();await ident(W,'wechsler','subagent');
 await C.merkeStartOrtAusJob({project:P,action:'spawn',args:{identity_id:W,target_runtime:'codex'},quelle:'specialist_jobs:auftrag'});
 o=await ort(W);check(o.start_ort==='container'&&o.start_ziel==='codex','A1 Ausgang container/codex',o);
 await C.merkeStartOrtAusJob({project:P,action:'spawn',args:{identity_id:W,name:'wechsler',target_hostname:'pc-1'},quelle:'specialist_jobs:auftrag'});
 o=await ort(W);check(o.start_ort==='daemon'&&o.start_ziel==='pc-1'&&o.start_ort_quelle==='specialist_jobs:auftrag','A1 spawn (Auftrag) setzt beim Einreihen container -> daemon/pc-1',o);
 await C.merkeStartOrtAusJob({project:P,action:'spawn',args:{identity_id:W,name:'wechsler'},hostname:'pc-1',quelle:'specialist_jobs:claim'});
 o=await ort(W);check(o.start_ort==='daemon'&&o.start_ziel==='pc-1'&&o.start_ort_quelle==='specialist_jobs:claim','A1 Claim bestaetigt nur den gleichen Ort',o);
 await C.merkeStartOrtAusJob({project:P,action:'spawn',args:{identity_id:W,target_runtime:'codex'},quelle:'specialist_jobs:auftrag'});
 o=await ort(W);check(o.start_ort==='container'&&o.start_ziel==='codex','A1 Container-Spawn (Auftrag) setzt container zurueck',o);

 // A3 (ahorn): rotate/wake OHNE Ziel fuer eine Container-Identitaet werden beim Einreihen auf die Container-Runtime gelenkt (echter enqueue).
 const jobArgs=async id=>(await pool.query('SELECT args FROM specialist_jobs WHERE id=$1',[id])).rows[0]?.args??{};
 for(const action of ['rotate','wake']){
  try{
   const j=await C.enqueueSpecialistJob({project:P,action,args:{identity_id:A,name:'astra-artig'}});
   const a=await jobArgs(j.id);
   check(a.target_runtime==='claude'&&a.target_hostname===undefined,'A3 '+action+' ohne Ziel -> target_runtime claude',a);
  }catch(e){check(false,'A3 '+action+' enqueue',String(e?.message??e));}
 }
 o=await ort(A);check(o.start_ort==='container'&&o.start_ziel==='claude','A3 Startort bleibt container',o);
 try{
  const j=await C.enqueueSpecialistJob({project:P,action:'wake',args:{identity_id:A,name:'astra-artig',target_hostname:'pc-9'}});
  const a=await jobArgs(j.id);
  check(a.target_runtime===undefined,'A3 ausdrueckliches Hostziel wird nicht ueberlenkt',a);
 }catch(e){check(!/target_runtime/.test(String(e?.message??e)),'A3 ausdrueckliches Hostziel: keine Runtime-Lenkung',String(e?.message??e));}
 try{
  const j=await C.enqueueSpecialistJob({project:P,action:'wake',args:{identity_id:B,name:'spez-pc'}});
  const a=await jobArgs(j.id);
  check(a.target_runtime===undefined,'A3 PC-Identitaet bleibt am PC',a);
 }catch(e){check(!/target_runtime/.test(String(e?.message??e)),'A3 PC-Identitaet: keine Runtime-Lenkung',String(e?.message??e));}
}catch(e){failures.push('Ausnahme '+(e?.stack||e));console.error(e);}
finally{
 try{await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');}catch(e){console.error('Aufraeumen (Schema) fehlgeschlagen:',e?.message);}
 try{await pool?.end();}catch(e){console.error('Aufraeumen (Pool) fehlgeschlagen:',e?.message);}
 await admin.end();
}
if(failures.length){console.error('FEHLER ('+failures.length+'/'+checks+'): '+failures.join('; '));process.exit(1);}
console.log('agent-start-ort-claim-p22-t367: '+checks+' Pruefungen gruen.');
