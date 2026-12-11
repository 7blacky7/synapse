/**
 * P29-T2 (A3, Channel 44419/44421): falsche root_path-Zeile korrigieren, ohne den laufenden Runtime-Container zu entfernen.
 *   pnpm -C packages/core build && pnpm -C packages/rest-api build
 *   node packages/rest-api/tests/runtime-uebernahme-p29-t2.test.mjs   (DATABASE_URL = synapse_test:5433)
 * Nur synapse_test, eigenes privates Schema, KEIN Docker (Ersatzzugriff).
 *   A claude-/codex-driver.ts configure + container-uebernahme.ts: passender Container -> uebernommen, Image = sein Tag.
 *   B routes/agent-runtimes.ts PUT /api/agent-runtimes/:runtime/config mit Ausweis: nur Koordinator von synapse, nur rootPath.
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const repo=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const load=(...p)=>import(pathToFileURL(join(repo,...p)).href);
const require=createRequire(join(repo,'packages/core/package.json'));
const requireApi=createRequire(join(repo,'packages/rest-api/package.json'));
const url=new URL(process.env.SYNAPSE_DATABASE_URL||process.env.DATABASE_URL||'http://invalid');
assert.equal(url.port,'5433');assert.equal(url.pathname,'/synapse_test');
for(const k of ['SYNAPSE_DATABASE_URL','SYNAPSE_AGENT_TOKEN','SYNAPSE_W1B_DURCHSETZUNG','SYNAPSE_MAIN_SYNAPSE','SYNAPSE_HAUPTAGENT','SYNAPSE_AGENTEN_AUSWEIS',
 'AGENT_RUNTIME_ALLOWED_ROOTS','AGENT_RUNTIME_ALLOWED_IMAGES'])delete process.env[k];
Object.assign(process.env,{SYNAPSE_SHELL_JOB:'1',SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1',SYNAPSE_INTERN_TOOL:'0',SYNAPSE_AGENT_BEZUG_MODUS:'beide',
 SYNAPSE_W1B_GATE_TTL_MS:'0',SYNAPSE_AUTH_DISABLED:'1',DOCKER_SOCKET:'/nicht/vorhanden/docker.sock',
 QDRANT_URL:'http://127.0.0.1:1',OLLAMA_URL:'http://127.0.0.1:1',EMBEDDING_BASE_URL:'http://127.0.0.1:1'});
const {Pool}=require('pg'),admin=new Pool({connectionString:url.href});
const schema='p29_t2c_'+process.pid+'_'+randomUUID().slice(0,8);
let pool,app,checks=0;
const ok=(x,label,info)=>{checks++;assert.ok(x,'P29-T2 '+label+(info!==undefined?' | tatsaechlich: '+JSON.stringify(info).replace(/sai_[a-z0-9]+/g,'[AUSWEIS]').slice(0,500):''));};

const ALT='/mnt/user/synapse-agent-runtime',NEU='/mnt/z/dockdata/synapse-agent-runtime',TAG='synapse-agent-runtime:t248-test';
const binds=r=>[r+'/home:/root',r+'/projects:/projects',r+'/state:/state',r+'/attachments:/attachments'];
const container=(runtime,root)=>({Config:{Image:TAG,Labels:{'synapse.agent-runtime':'true','synapse.runtime':runtime,'synapse.agent-role':'main',
 'synapse.runtime-root':root,'synapse.runtime-image':'agent-runtime'}},HostConfig:{Binds:binds(root)}});

async function fall(Driver,runtime,{info,input,vorherRoot=ALT+'/'+runtime}){
 const aktionen=[],gespeichert=[];
 const repository={
  get:async()=>({runtime,rootPath:vorherRoot,image:'node:22-bookworm-slim',containerName:'synapse-runtime-'+runtime,model:'sonnet'}),
  configure:async(_r,rootPath,image)=>{gespeichert.push({rootPath,image});},
  clearContainer:async()=>{},
 };
 const zugriff={art:'lokal',inspiziere:async()=>{if(!info)throw new Error('no such container');return info;},entferne:async n=>{aktionen.push('entferne:'+n);}};
 const d=new Driver(repository,undefined,zugriff);d.status=async()=>({ok:true});
 let fehler=null;try{await d.configure(input);}catch(e){fehler=e.code??e.message;}
 return {aktionen,gespeichert,fehler};
}

try{
 const {ClaudeRuntimeDriver}=await load('packages/rest-api/dist/services/agent-runtime/claude-driver.js');
 const {CodexRuntimeDriver}=await load('packages/rest-api/dist/services/agent-runtime/codex-driver.js');
 for(const [Driver,runtime] of [[ClaudeRuntimeDriver,'claude'],[CodexRuntimeDriver,'codex']]){
  const root=NEU+'/'+runtime;
  for(const nurUebernahme of [false,true]){
   const r=await fall(Driver,runtime,{info:container(runtime,root),input:{rootPath:root,nurUebernahme}});
   ok(!r.fehler&&r.aktionen.length===0,'A '+runtime+' passender Container wird nicht entfernt',r);
   ok(r.gespeichert[0]?.rootPath===root&&r.gespeichert[0]?.image===TAG,'A '+runtime+' neuer Root und Image-Tag des Containers gespeichert',r);
  }
  const fremd=container(runtime,NEU+'/woanders');
  const k=await fall(Driver,runtime,{info:fremd,input:{rootPath:root,nurUebernahme:true}});
  ok(k.fehler==='runtime_config_nur_uebernahme'&&k.aktionen.length===0&&k.gespeichert.length===0,'A '+runtime+' nur Uebernahme: nicht passend -> nichts geaendert',k);
  const leer=await fall(Driver,runtime,{info:null,input:{rootPath:root,nurUebernahme:true}});
  ok(leer.fehler==='runtime_config_nur_uebernahme'&&leer.gespeichert.length===0,'A '+runtime+' nur Uebernahme ohne Container -> nichts geaendert',leer);
  const u=await fall(Driver,runtime,{info:null,input:{rootPath:root}});
  ok(!u.fehler&&u.gespeichert[0]?.rootPath===root,'A '+runtime+' User ohne Container: Konfiguration wie bisher',u);
 }
 // User will ausdruecklich ein anderes Image: keine Uebernahme (Bestand: der passende ALTE Container wird entfernt).
 const w=await fall(ClaudeRuntimeDriver,'claude',{info:container('claude',ALT+'/claude'),input:{rootPath:ALT+'/claude',image:'node:22-bookworm-slim'},vorherRoot:NEU+'/claude'});
 ok(!w.gespeichert.some(g=>g.image===TAG),'A ausdruecklich anderes Image wird nicht durch das Container-Tag ersetzt',w);

 await admin.query('CREATE SCHEMA '+schema);
 for(const {tablename} of (await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1")).rows){
  const q='"'+tablename.replaceAll('"','""')+'"';
  await admin.query('CREATE TABLE '+schema+'.'+q+' (LIKE public.'+q+' INCLUDING ALL)');
 }
 const serials=await admin.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=$1 AND column_default LIKE 'nextval(%' ORDER BY 1,2",[schema]);
 for(const [i,r] of serials.rows.entries()){
  await admin.query('CREATE SEQUENCE '+schema+'.private_serial_'+i);
  await admin.query('ALTER TABLE '+schema+'."'+r.table_name+'" ALTER COLUMN "'+r.column_name+"\" SET DEFAULT nextval('"+schema+'.private_serial_'+i+"'::regclass)");
 }
 url.searchParams.set('options','-c search_path='+schema+',public');process.env.DATABASE_URL=url.href;
 const C=await load('packages/core/dist/index.js');pool=C.getPool();
 for(const file of ['agent-identitaet-schema','agent-bezug-schema','agent-profil-schema','agent-ausweis-schema','agent-ausweis-nr-schema','agent-runtime-auftraege-schema']){
  const module=await load('packages/core/dist/db/'+file+'.js');
  await pool.query(Object.values(module).find(v=>typeof v==='string'));
 }
 await pool.query('CREATE SEQUENCE IF NOT EXISTS agent_ausweis_nr');
 const USER={art:'user'};
 await C.setzeProfilProduktSchalter({ebene:'global',funktion:'agenten_ausweis',aktiv:true,grund:'Test P29 Ausweis'},{system:'user'});
 for(const project of ['synapse','p29-fremd'])await C.setzeProfilProduktSchalter({ebene:'projekt',project,funktion:'api_agenten',aktiv:true,grund:'Test P29 api_agenten'},{system:'user'});
 const ausweis=async(project,name,rolle)=>{
  const a=await C.W12_DIENSTE.ausweis.agentVorbereiten({project,name,rolle,grund:'Test P29 '+name},USER);
  return (await C.ausweisFuerStart(project,a.identity_id,{art:'daemon'})).token;
 };
 const KO=await ausweis('synapse','p29-koord','koordinator'),SUB=await ausweis('synapse','p29-arbeit','subagent'),FREMD=await ausweis('p29-fremd','p29-koord-fremd','koordinator');

 const {agentRuntimeRoutes}=await load('packages/rest-api/dist/routes/agent-runtimes.js');
 app=requireApi('fastify')({logger:false});await app.register(agentRuntimeRoutes);
 const put=(token,payload)=>app.inject({method:'PUT',url:'/api/agent-runtimes/claude/config',headers:{'x-synapse-agent-token':token},payload});
 for(const [name,token] of [['Subagent',SUB],['Koordinator fremdes Projekt',FREMD]]){
  const r=await put(token,{rootPath:NEU+'/claude'});
  ok(r.statusCode===403&&r.body.includes('recht_fehlt'),'B '+name+' -> 403',{status:r.statusCode,body:r.body});
 }
 const mitImage=await put(KO,{rootPath:NEU+'/claude',image:'node:22-bookworm-slim'});
 ok(mitImage.statusCode===403,'B Koordinator darf kein Image waehlen',{status:mitImage.statusCode,body:mitImage.body});
 const erlaubt=await put(KO,{rootPath:NEU+'/claude'});
 // Ohne Docker und ohne passenden Container endet der erlaubte Weg fachlich (400), nicht an den Rechten.
 ok(erlaubt.statusCode===400&&!erlaubt.body.includes('recht_fehlt'),'B Koordinator synapse kommt durch die Rechtepruefung',{status:erlaubt.statusCode,body:erlaubt.body});
 console.log('OK runtime-uebernahme-p29-t2 '+checks+' Pruefungen');
}finally{
 if(app)await app.close().catch(()=>{});
 if(pool)await pool.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});
 await admin.end();
}
process.exit(0);
