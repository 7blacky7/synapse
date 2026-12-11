/**
 * P29-T8 (Koordinator 44472): kompakte Werkzeugliste der API-Agenten - Groesse vorher/nachher, keine verlorenen Funktionen,
 * werkzeug_info liefert das volle Schema, Notbremse, Prompt-Caching im Anthropic-Aufruf.
 *   pnpm -C packages/core build && pnpm -C packages/rest-api build
 *   DATABASE_URL=postgresql://...@<host>:5433/synapse_test node packages/rest-api/tests/api-werkzeug-kompakt-p29-t8.test.mjs
 * Kein Anbieteraufruf ausser dem lokalen Fake-Anthropic.
 */
import assert from 'node:assert/strict';
const url=new URL(process.env.SYNAPSE_DATABASE_URL||process.env.DATABASE_URL||'http://invalid');
assert.equal(url.port,'5433');assert.equal(url.pathname,'/synapse_test');
delete process.env.SYNAPSE_DATABASE_URL;
for(const k of ['SYNAPSE_API_WERKZEUG_KOMPAKT','SYNAPSE_API_CACHE'])delete process.env[k];
Object.assign(process.env,{SYNAPSE_SHELL_JOB:'1',SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1'});
const failures=[];let checks=0;
function check(ok,label,info){checks++;if(ok)return;failures.push(label);console.error('FAIL '+label+(info!==undefined?' | DEBUG tatsaechlich: '+JSON.stringify(info).slice(0,600):''));}

const K=await import('../dist/services/api-werkzeug-kompakt.js');
const D=await import('../dist/services/api-agent-direkt.js');
const {MCP_TOOLS}=await import('../dist/routes/mcp.js');
const P=D.WERKZEUG_PRAEFIX;
const tools=MCP_TOOLS.map(t=>({name:t.name,description:t.description,inputSchema:t.inputSchema}));
const direkt=()=>new D.WerkzeugeDirekt({identity_id:'x',main:false,ausweis:'sai_test',liste:async()=>tools,aufruf:async(name,args)=>({content:[{type:'text',text:'echt:'+name+':'+JSON.stringify(args)}]})});

// A: Groesse vorher/nachher
const w=direkt();
const voll=tools.map(t=>({name:P+t.name,beschreibung:t.description??'',schema:t.inputSchema??{type:'object',properties:{}}}));
const kompakt=await w.liste();
const st=K.kompaktStand.letzte_liste;
console.log('Werkzeugliste vorher ca. '+st.ca_tokens_voll+' Tokens ('+st.voll_zeichen+' Zeichen), nachher ca. '+st.ca_tokens_kompakt+' Tokens ('+st.kompakt_zeichen+' Zeichen); Kern '+st.kern+', Kurzfassung '+st.kurz);
check(st.ca_tokens_voll>40000,'Ausgangslage: volle Liste ueber 40k Tokens',st);
check(st.ca_tokens_kompakt<=13500,'kompakte Liste hoechstens ca. 13,5k Tokens (vorher ca. 56k)',st);
check(kompakt.length===voll.length+1&&kompakt.at(-1).name===P+'werkzeug_info','alle Werkzeuge bleiben, dazu werkzeug_info',kompakt.map(t=>t.name));

// B: keine verlorenen Funktionen
const enumVon=s=>s?.properties?.action?.enum??null;
const verloren=[];
for(const v of voll){
 const k=kompakt.find(x=>x.name===v.name);
 if(!k){verloren.push(v.name+': fehlt');continue;}
 if(JSON.stringify(enumVon(v.schema))!==JSON.stringify(enumVon(k.schema)))verloren.push(v.name+': Aktionsliste');
 if(K.KERN_WERKZEUGE.has(v.name.slice(P.length))){
  if(JSON.stringify(Object.keys(v.schema.properties??{}))!==JSON.stringify(Object.keys(k.schema.properties??{})))verloren.push(v.name+': Parameter');
  if(JSON.stringify(v.schema.required??[])!==JSON.stringify(k.schema.required??[]))verloren.push(v.name+': required');
 }
}
check(verloren.length===0,'Aktionslisten aller Werkzeuge und alle Parameter der Kern-Werkzeuge bleiben',verloren);
check(kompakt.filter(x=>x.name!==P+'werkzeug_info').every(x=>x.schema.type==='object'),'jedes Schema ist ein Objekt');

// C: werkzeug_info und Aufruf
const info=await w.rufe(P+'werkzeug_info',{name:'admin'});
const ia=JSON.parse(info.inhalt[0].text);
check(!info.fehler&&ia.name===P+'admin'&&JSON.stringify(ia.schema)===JSON.stringify(voll.find(v=>v.name===P+'admin').schema),'werkzeug_info admin: volle Beschreibung und volles Schema',Object.keys(ia));
const info2=await w.rufe(P+'werkzeug_info',{name:'mcp__synapse__reverse'});
check(!info2.fehler&&JSON.parse(info2.inhalt[0].text).name===P+'reverse','werkzeug_info akzeptiert auch den Namen mit Praefix');
const fremd=await w.rufe(P+'werkzeug_info',{name:'gibtsnicht'});
check(fremd.fehler===true&&/Verfuegbar: .*admin/.test(fremd.inhalt[0].text),'unbekanntes Werkzeug: Fehler mit Liste');
const echt=await w.rufe(P+'admin',{action:'index_stats'});
check(!echt.fehler&&echt.inhalt[0].text==='echt:admin:{"action":"index_stats"}','Kurzfassungs-Werkzeug bleibt mit freien Parametern aufrufbar',echt);

// D: Notbremse
process.env.SYNAPSE_API_WERKZEUG_KOMPAKT='0';
const aus=await direkt().liste();
check(JSON.stringify(aus)===JSON.stringify(voll),'SYNAPSE_API_WERKZEUG_KOMPAKT=0: volle Liste wie bisher');
delete process.env.SYNAPSE_API_WERKZEUG_KOMPAKT;

// E: Prompt-Caching im Anthropic-Aufruf wird in api-anbieter-fehler-p29-t2.test.mjs gegen den Fake-Anthropic geprueft.

if(failures.length){console.error(failures.length+' von '+checks+' Pruefungen fehlgeschlagen');process.exit(1);}
console.log('P29-T8 Kontext-Last: '+checks+' Pruefungen bestanden');
process.exit(0);
