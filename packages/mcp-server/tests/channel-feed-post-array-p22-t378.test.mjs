/**
 * P22 Teil A (eiche a0aa88d6): channel feed/post nehmen channel_name als Array mit genau einem Namen an; mehr als einer = klare Meldung.
 * Herkunft: Muster channel-array-p22-t105.test.mjs (echte REST- und stdio-Handler, privates Schema auf synapse_test:5433, keine Produktion).
 *   node packages/mcp-server/tests/channel-feed-post-array-p22-t378.test.mjs
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const repo=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const load=p=>import(pathToFileURL(join(repo,p)).href);
const require=createRequire(join(repo,'packages/core/package.json'));
const db=new URL(process.env.DATABASE_URL||'http://invalid');
assert.equal(db.port,'5433');assert.equal(db.pathname,'/synapse_test');
for(const k of ['SYNAPSE_DATABASE_URL','SYNAPSE_AGENT_TOKEN','SYNAPSE_AGENT_IDENTITY_ID','SYNAPSE_AUTH_DISABLED'])delete process.env[k];
Object.assign(process.env,{SYNAPSE_SHELL_JOB:'1',SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1',
 SYNAPSE_TOKEN_IDENTITAET:'0',SYNAPSE_W1B_DURCHSETZUNG:'0',SYNAPSE_AGENT_BEZUG_MODUS:'alt'});
const {Pool}=require('pg'),admin=new Pool({connectionString:db.href});
const schema='p22_t378_a_'+process.pid+'_'+randomUUID().slice(0,8);
let C,failure,checks=0;
const check=(actual,expected,label)=>{assert.deepEqual(actual,expected,label);checks++;console.log('OK '+label);};
try{
 await admin.query('CREATE SCHEMA '+schema);
 // Leere Kopien: der Channel 'gibt-es-nicht' existiert nirgends, es wird nichts geschrieben.
 for(const t of ['specialist_channels','specialist_channel_messages'])await admin.query('CREATE TABLE '+schema+'.'+t+' (LIKE public.'+t+' INCLUDING ALL)');
 db.searchParams.set('options','-c search_path='+schema+',public');process.env.DATABASE_URL=db.href;
 C=await load('packages/core/dist/index.js');
 const {channelTool}=await load('packages/mcp-server/dist/tools/consolidated/channel.js');
 const {handleToolCall}=await load('packages/rest-api/dist/routes/mcp.js');
 const args={project:'p22-t378-a',agent_name:'a-agent',sender:'a-agent'};
 const stdio=async a=>JSON.parse((await channelTool.handler({...args,...a})).content[0].text);
 const rest=a=>handleToolCall('channel',{...args,...a});
 // Ergebnis oder Fehlermeldung, damit String-, Singleton- und Fehlerfall vergleichbar sind.
 const erg=async(call,a)=>{try{return {ok:await call(a)};}catch(e){return {fehler:e.message};}};
 for(const [name,call]of [['stdio',stdio],['REST',rest]]){
  for(const action of ['feed','post']){
   const basis={action,content:'x'};
   const alsString=await erg(call,{...basis,channel_name:'gibt-es-nicht'});
   const alsArray=await erg(call,{...basis,channel_name:['gibt-es-nicht']});
   check(alsArray,alsString,name+' '+action+': Array mit einem Namen = String');
   check(JSON.stringify(alsArray).includes('erforderlich'),false,name+' '+action+': Singleton-Array ist nicht mehr "erforderlich"');
   check((await erg(call,{...basis,channel_name:['a','b']})).fehler,action+': nur ein Channel pro Aufruf (channel_name als Name oder Array mit genau einem Namen)',name+' '+action+': mehrere Namen = klare Meldung');
   check((await erg(call,{...basis,channel_name:[]})).fehler,'channel_name darf nicht leer sein',name+' '+action+': leeres Array');
   check((await erg(call,{...basis,channel_name:[5]})).fehler,'channel_name: der Eintrag muss ein Channel-Name sein',name+' '+action+': Eintrag kein String');
   check((await erg(call,{...basis})).fehler,'Parameter "channel_name" ist erforderlich',name+' '+action+': ohne channel_name bleibt die alte Meldung');
  }
 }
 console.log('P22 Teil A: '+checks+' checks passed; synapse_test:5433');
}catch(e){failure=e;console.error(e.stack??String(e));}
finally{
 if(C)await C.closePool();
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await admin.end();
}
process.exit(failure?1:0);
