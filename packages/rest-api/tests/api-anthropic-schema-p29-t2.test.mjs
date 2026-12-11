/**
 * P29-T2 (Koordinator 44464): ALLE Synapse-Werkzeugschemas gegen die Anthropic-Regel (kein oneOf/anyOf/allOf auf oberster Ebene).
 *   pnpm -C packages/core build && pnpm -C packages/rest-api build
 *   DATABASE_URL=postgresql://...@<host>:5433/synapse_test node packages/rest-api/tests/api-anthropic-schema-p29-t2.test.mjs
 * Kein Anbieteraufruf, keine Schreibzugriffe.
 */
import assert from 'node:assert/strict';
const url=new URL(process.env.SYNAPSE_DATABASE_URL||process.env.DATABASE_URL||'http://invalid');
assert.equal(url.port,'5433');assert.equal(url.pathname,'/synapse_test');
delete process.env.SYNAPSE_DATABASE_URL;
Object.assign(process.env,{SYNAPSE_SHELL_JOB:'1',SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1',SYNAPSE_API_AGENTEN_LAUF_DISABLED:'1'});
const failures=[];let checks=0;
function check(ok,label,info){checks++;if(ok)return;failures.push(label);console.error('FAIL '+label+(info!==undefined?' | DEBUG tatsaechlich: '+JSON.stringify(info).slice(0,600):''));}

const {anthropicSchema,anthropicWerkzeuge}=await import('../dist/services/api-anthropic-schema.js');
const {MCP_TOOLS}=await import('../dist/routes/mcp.js');
const KOMBI=['oneOf','anyOf','allOf'];
const oben=s=>KOMBI.filter(k=>s&&k in s);

const roh=MCP_TOOLS.map(t=>({name:'mcp__synapse__'+t.name,description:t.description,input_schema:t.inputSchema}));
check(roh.length>20,'alle Synapse-Werkzeuge geladen',roh.length);
const vorher=roh.filter(t=>oben(t.input_schema).length).map(t=>t.name);
console.log('Werkzeuge: '+roh.length+', mit Kombinator auf oberster Ebene: '+(vorher.join(', ')||'keine'));
const original=JSON.stringify(roh);
const neu=anthropicWerkzeuge(roh);
check(neu.every(t=>oben(t.input_schema).length===0&&t.input_schema.type==='object'),'kein Werkzeug mit oneOf/anyOf/allOf oben, alle type object',neu.filter(t=>oben(t.input_schema).length||t.input_schema.type!=='object').map(t=>t.name));
check(JSON.stringify(roh)===original,'Eingabe bleibt unveraendert (andere Anbieter sehen das Original)');
const fehlend=roh.flatMap((t,i)=>Object.keys(t.input_schema.properties??{}).filter(f=>!(f in (neu[i].input_schema.properties??{}))).map(f=>t.name+'.'+f));
check(fehlend.length===0,'kein Feld geht verloren',fehlend);
const namen=neu.flatMap(t=>Object.keys(t.input_schema.properties??{}).filter(f=>!/^[a-zA-Z0-9_.-]{1,64}$/.test(f)).map(f=>t.name+'.'+f));
check(namen.length===0&&neu.every(t=>/^[a-zA-Z0-9_-]{1,128}$/.test(t.name)),'Werkzeug- und Feldnamen in der Form, die Anthropic annimmt',namen);

// Einheiten: oneOf/anyOf/allOf, verschachtelt bleibt.
const a=anthropicSchema({type:'object',properties:{action:{type:'string'}},required:['action'],oneOf:[{required:['id']},{required:['name'],properties:{name:{type:'string'}}}]});
check(oben(a).length===0&&a.required.join()==='action'&&a.properties.name.type==='string'&&/Genau eine Kombination.*\(id\) oder \(name\)/.test(a.description),'oneOf: Felder zusammengefuehrt, Varianten in der Beschreibung',a);
const b=anthropicSchema({allOf:[{type:'object',properties:{x:{type:'string'}},required:['x']},{properties:{y:{type:'number'}},required:['y']}]});
check(b.type==='object'&&b.required.sort().join()==='x,y'&&b.properties.y.type==='number','allOf: alle Pflichtfelder',b);
const c=anthropicSchema({anyOf:[{properties:{v:{type:'string'}},required:['v']},{properties:{v:{type:'number'}},required:['v']}]});
check(c.required.join()==='v'&&c.properties.v.anyOf.length===2,'anyOf: gemeinsames Pflichtfeld, Typ-Union im Feld',c);
const d={type:'object',properties:{name:{oneOf:[{type:'string'},{type:'array',items:{type:'string'}}]}}};
check(anthropicSchema(d)===d,'verschachteltes oneOf bleibt unveraendert');
const server={type:'web_search_20250305',name:'web_search'};
check(anthropicWerkzeuge([server])[0]===server,'Server-Werkzeug ohne input_schema bleibt');

if(failures.length){console.error(failures.length+' von '+checks+' Pruefungen fehlgeschlagen');process.exit(1);}
console.log('P29-T2 Anthropic-Schemas: '+checks+' Pruefungen bestanden');
process.exit(0);
