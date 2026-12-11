/**
 * P29-T10 Nachtrag (Koordinator 44510): Venice-Schluessel in der Web-UI - verschluesselte Ablage, Vorrang vor Env, Schalter, Key testen.
 *   pnpm -C packages/core build && pnpm -C packages/rest-api build && node packages/rest-api/tests/api-venice-key-p29-t10.test.mjs   (DATABASE_URL = synapse_test:5433)
 * Nur synapse_test, eigenes privates Schema, kein echter Anbieteraufruf (fetch ersetzt). Key-Werte erscheinen nie in Ausgaben.
 */
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const repo=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const load=(...p)=>import(pathToFileURL(join(repo,...p)).href);
const require=createRequire(join(repo,'packages/core/package.json'));
const url=new URL(process.env.SYNAPSE_DATABASE_URL||process.env.DATABASE_URL||'http://invalid');
assert.equal(url.port,'5433');assert.equal(url.pathname,'/synapse_test');
for(const k of ['SYNAPSE_DATABASE_URL','SYNAPSE_AGENT_TOKEN','SYNAPSE_ANTHROPIC_API_KEY','ANTHROPIC_API_KEY','SYNAPSE_VENICE_API_KEY','VENICE_API_KEY','SYNAPSE_VENICE_BASE_URL','SYNAPSE_AGENT_TOKEN_SCHLUESSEL'])delete process.env[k];
const TRESOR=randomBytes(32).toString('hex');
const ENV_KEY='env-venice-key-'+randomBytes(8).toString('hex'),WEB_KEY='web-venice-key-'+randomBytes(8).toString('hex'),WEB_KEY2='web2-venice-key-'+randomBytes(8).toString('hex');
Object.assign(process.env,{SYNAPSE_SHELL_JOB:'1',SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1',SYNAPSE_INTERN_TOOL:'0',SYNAPSE_AGENT_BEZUG_MODUS:'beide',SYNAPSE_W1B_GATE_TTL_MS:'0',
 QDRANT_URL:'http://127.0.0.1:1',OLLAMA_URL:'http://127.0.0.1:1',EMBEDDING_BASE_URL:'http://127.0.0.1:1',SYNAPSE_AGENT_TOKEN_SCHLUESSEL:TRESOR});
const {Pool}=require('pg'),admin=new Pool({connectionString:url.href});
const schema='p29_t10k_'+process.pid+'_'+randomUUID().slice(0,8);
const failures=[];let pool,checks=0;
const ohneKey=t=>![ENV_KEY,WEB_KEY,WEB_KEY2].some(k=>String(t).includes(k));
function check(ok,label,info){checks++;if(ok)return;failures.push(label);console.error('FAIL '+label+(info!==undefined?' | DEBUG tatsaechlich: '+(ohneKey(JSON.stringify(info))?JSON.stringify(info).slice(0,500):'<enthaelt Key - unterdrueckt>'):''));}
async function section(name,fn){try{await fn();console.log('ABSCHNITT '+name+' durchlaufen');}catch(e){failures.push(name);console.error('FAIL Abschnitt '+name+': '+String(e.stack).split(WEB_KEY).join('***'));}}
const err=async f=>{try{await f();return 'kein_fehler';}catch(e){return e.code??e.message;}};
const antwort=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

try{
 await admin.query('CREATE SCHEMA '+schema);
 for(const {tablename}of(await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows){
  const q='"'+tablename.replaceAll('"','""')+'"';
  await admin.query('CREATE TABLE '+schema+'.'+q+' (LIKE public.'+q+' INCLUDING ALL)');
 }
 url.searchParams.set('options','-c search_path='+schema+',public');process.env.DATABASE_URL=url.href;
 const C=await load('packages/core/dist/index.js');pool=C.getPool();
 for(const file of ['api-agent-lauf-schema','venice-schema']){
  const module=await load('packages/core/dist/db/'+file+'.js');
  await pool.query(Object.values(module).find(v=>typeof v==='string'));
 }
 const USER={art:'user'};
 const S=async aktiv=>C.setzeApiKeySchalter(USER,{aktiv,grund:'Test P29-T10 Key-Schalter'});

 await section('A Schalter AUS = nur Env',async()=>{
  check(await err(()=>C.setzeVeniceKey(USER,{key:WEB_KEY,grund:'Test P29-T10 aus'}))==='funktion_aus','A Hinterlegen bei AUS abgelehnt');
  check((await C.aktuellerVeniceKey()).key===null,'A ohne Env kein Key');
  process.env.SYNAPSE_VENICE_API_KEY=ENV_KEY;
  const a=await C.aktuellerVeniceKey();
  check(a.key===ENV_KEY&&a.quelle==='env','A Env gilt');
  const st=await C.leseVeniceKeyStand();
  check(st.vorhanden&&st.quelle==='env'&&st.env.name==='SYNAPSE_VENICE_API_KEY'&&st.schalter.aktiv===false&&ohneKey(JSON.stringify(st)),'A Stand ohne Key-Wert',st);
 });

 await section('B Hinterlegen mit Vorrang',async()=>{
  await S(true);
  check(await err(()=>C.setzeVeniceKey({art:'identity',identity_id:'x'},{key:WEB_KEY,grund:'Test P29-T10 agent'}))==='recht_fehlt','B Agent darf nicht');
  check(await err(()=>C.setzeVeniceKey(USER,{key:'zu kurz',grund:'Test P29-T10 form'}))==='api_key_ungueltig','B Form wird geprueft');
  check(await err(()=>C.setzeVeniceKey(USER,{key:WEB_KEY}))==='grund_fehlt','B Grund Pflicht');
  const st=await C.setzeVeniceKey(USER,{key:WEB_KEY,grund:'Test P29-T10 setzen'});
  check(st.quelle==='webui'&&st.webui.gespeichert&&st.letzte4===WEB_KEY.slice(-4)&&ohneKey(JSON.stringify(st)),'B Stand: Web-UI, letzte 4, kein Wert',st);
  check((await C.aktuellerVeniceKey()).key===WEB_KEY,'B Web-UI-Key hat Vorrang vor Env');
  const z=(await pool.query('SELECT chiffre FROM api_venice_schluessel WHERE id=1')).rows[0];
  check(z&&!String(z.chiffre).includes(WEB_KEY),'B in der DB nur die Chiffre');
  await C.setzeVeniceKey(USER,{key:WEB_KEY2,grund:'Test P29-T10 ersetzen'});
  check((await C.aktuellerVeniceKey()).key===WEB_KEY2,'B Ersetzen');
 });

 await section('C Schalter AUS und Entfernen',async()=>{
  await S(false);
  check((await C.aktuellerVeniceKey()).key===ENV_KEY,'C Schalter AUS: gespeicherte Zeile bleibt unbenutzt, Env gilt');
  await S(true);
  check((await C.aktuellerVeniceKey()).key===WEB_KEY2,'C Schalter EIN: Web-UI wieder wirksam');
  check(await err(()=>C.entferneVeniceKey({art:'identity',identity_id:'x'},{grund:'Test P29-T10 agent'}))==='recht_fehlt','C Agent darf nicht entfernen');
  const st=await C.entferneVeniceKey(USER,{grund:'Test P29-T10 entfernen'});
  check(!st.webui.gespeichert&&st.quelle==='env'&&(await C.aktuellerVeniceKey()).key===ENV_KEY,'C Entfernen: Env gilt wieder',st);
 });

 await section('D Key testen',async()=>{
  const T=await load('packages/rest-api/dist/services/venice-key-test.js');
  const katalog=antwort(200,{data:[{id:'a',type:'text',model_spec:{}},{id:'b',type:'text',model_spec:{}},{id:'bild',type:'image'}]});
  const gesehen=[];
  const holen=(rate,modelle=katalog)=>async(u,i)=>{gesehen.push([String(u),i?.headers?.Authorization]);return String(u).includes('/api_keys/rate_limits')?rate():modelle.clone();};
  await C.setzeVeniceKey(USER,{key:WEB_KEY,grund:'Test P29-T10 testen'});
  let t=await T.testeVeniceKey({holen:holen(()=>antwort(200,{data:{}}))});
  check(t.ok&&t.gueltig===true&&t.modelle===2&&t.quelle==='webui','D gueltig: 2 Textmodelle',t);
  check(gesehen.every(g=>g[1]==='Bearer '+WEB_KEY)&&gesehen.some(g=>g[0].endsWith('/models?type=text')),'D Bearer mit dem wirksamen Key, GET /models?type=text',gesehen.map(g=>g[0]));
  t=await T.testeVeniceKey({holen:holen(()=>antwort(401,{error:'x'}))});
  check(!t.ok&&t.fehler==='api_zugang_ungueltig'&&t.http_status===401,'D rate_limits 401 = ungueltig',t);
  t=await T.testeVeniceKey({holen:holen(()=>antwort(404,{}))});
  check(t.ok&&t.gueltig===null,'D rate_limits unbekannt = ok, aber nicht eindeutig',t);
  t=await T.testeVeniceKey({holen:async()=>antwort(500,{})});
  check(!t.ok&&t.fehler==='anbieter_fehler'&&t.http_status===500,'D /models 500 = anbieter_fehler',t);
  t=await T.testeVeniceKey({holen:async()=>{throw new Error('boom '+WEB_KEY);}});
  check(!t.ok&&t.fehler==='anbieter_nicht_erreichbar'&&ohneKey(JSON.stringify(t)),'D Verbindungsfehler ohne Key im Text',t);
  await C.entferneVeniceKey(USER,{grund:'Test P29-T10 aufraeumen'});delete process.env.SYNAPSE_VENICE_API_KEY;
  t=await T.testeVeniceKey({holen:async()=>antwort(200,{})});
  check(!t.ok&&t.fehler==='api_zugang_fehlt','D ohne Key: api_zugang_fehlt',t);
 });
}catch(e){failures.push('Aufbau');console.error(String(e.stack).split(WEB_KEY).join('***'));}
finally{
 await pool?.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});await admin.end();
}
console.log(`P29-T10 Venice-Key: ${checks-failures.length}/${checks}`+(failures.length?' | FEHLER: '+failures.join('; '):''));
process.exit(failures.length?1:0);
