/**
 * P29-T10 (User 11.12.2026): Venice.ai als API-Anbieter 'venice-api' - Modellliste/Preise aus GET /models, Transport im OpenAI-Format,
 * Schalter api_venice_direkt, Fehlerwege. Kein echter Anbieteraufruf (fetch ist ersetzt).
 *   pnpm -C packages/core build && pnpm -C packages/rest-api build && node packages/rest-api/tests/api-venice-p29-t10.test.mjs   (DATABASE_URL = synapse_test:5433)
 * Nur synapse_test, eigenes privates Schema.
 */
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readFile} from 'node:fs/promises';

const repo=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const load=(...p)=>import(pathToFileURL(join(repo,...p)).href);
const require=createRequire(join(repo,'packages/core/package.json'));
const url=new URL(process.env.SYNAPSE_DATABASE_URL||process.env.DATABASE_URL||'http://invalid');
assert.equal(url.port,'5433');assert.equal(url.pathname,'/synapse_test');
for(const k of ['SYNAPSE_DATABASE_URL','SYNAPSE_AGENT_TOKEN','SYNAPSE_HAUPTAGENT','SYNAPSE_HAUPTAGENT_API','SYNAPSE_ANTHROPIC_API_KEY','ANTHROPIC_API_KEY','SYNAPSE_VENICE_API_KEY','VENICE_API_KEY','SYNAPSE_VENICE_BASE_URL'])delete process.env[k];
Object.assign(process.env,{SYNAPSE_SHELL_JOB:'1',SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1',SYNAPSE_INTERN_TOOL:'0',SYNAPSE_AGENT_BEZUG_MODUS:'beide',SYNAPSE_W1B_GATE_TTL_MS:'0',
 QDRANT_URL:'http://127.0.0.1:1',OLLAMA_URL:'http://127.0.0.1:1',EMBEDDING_BASE_URL:'http://127.0.0.1:1'});
const {Pool}=require('pg'),admin=new Pool({connectionString:url.href});
const schema='p29_t10_'+process.pid+'_'+randomUUID().slice(0,8);
const P='p29-t10-projekt';
const fetcher=globalThis.fetch;
let ungemockt=0;
globalThis.fetch=async()=>{ungemockt++;throw new Error('Ungemockter Netzwerkaufruf in der Anbieter-Fixture');};
const failures=[];let pool,checks=0;
function check(ok,label,info){checks++;if(ok)return;failures.push(label);console.error('FAIL '+label+(info!==undefined?' | DEBUG tatsaechlich: '+JSON.stringify(info).slice(0,600):''));}
async function section(name,fn){try{await fn();console.log('ABSCHNITT '+name+' durchlaufen');}catch(e){failures.push(name);console.error('FAIL Abschnitt '+name+': '+e.stack);}}
const err=async f=>{try{await f();return 'kein_fehler';}catch(e){return e.code??e.message;}};
const antwort=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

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
  'agent-verbrauch-schema','agent-api-budget-schema','api-agent-freigaben-schema','api-agent-lauf-schema','venice-schema','google-ollama-api-schema']){
  const module=await load('packages/core/dist/db/'+file+'.js');
  await pool.query(Object.values(module).find(v=>typeof v==='string'));
 }
 await pool.query('CREATE SEQUENCE IF NOT EXISTS agent_ausweis_nr');
 const USER={art:'user'};
 const schalter=(funktion,aktiv,ebene='global',project)=>C.setzeProfilProduktSchalter({ebene,...(project?{project}:{}),funktion,aktiv,grund:'Test P29-T10 '+funktion},{system:'user'});
 const katalog=(modelle)=>({data:modelle});
 const M=(id,typ,ein,aus,ctx)=>({id,type:typ,model_spec:{pricing:ein===null?undefined:{input:{usd:ein,diem:ein},output:{usd:aus,diem:aus}},availableContextTokens:ctx}});

 await section('A Seed, Konstanten und reine Auswertung',async()=>{
  check(C.API_ANBIETER_VENICE==='venice-api'&&C.API_ANBIETER_ALLE.includes('venice-api')&&C.ANBINDUNG_API_ANBIETER.includes('venice-api'),'A Anbieter in allen Listen');
  check(C.NUR_AUSDRUECKLICH.includes('api_venice_direkt'),'A Schalter nur ausdruecklich');
  const reg=(await pool.query("SELECT alias,pricing_input_usd_per_mtok AS p FROM model_registry WHERE provider='venice-api' ORDER BY alias")).rows;
  check(reg.length===2&&reg.every(z=>z.p===null),'A zwei Startmodelle ohne Preis',reg);
  const l=C.veniceModelleAus(katalog([M('a','text',0.7,2.8,32000),M('b','image',1,1,0),M('c','text',null,null,8000),{id:5}]));
  check(l.map(x=>x.id).join()==='a,c'&&l[0].eingabe===0.7&&l[0].ausgabe===2.8&&l[0].kontext===32000&&l[1].eingabe===null,'A nur Textmodelle, Preise je 1 Mio.',l);
  check(await err(()=>C.veniceModelleAus({}))==='katalog_format'||(()=>{try{C.veniceModelleAus({});return false}catch(e){return e.message==='katalog_format'}})(),'A falsches Format wird gemeldet');
  const alt=await pool.query("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid='api_agent_laeufe'::regclass AND conname='api_agent_laeufe_anbieter_check'");
  check(/venice-api/.test(alt.rows[0]?.d??''),'A Laeufe-CHECK kennt venice-api',alt.rows);
 });

 await section('B Preisabgleich',async()=>{
  const aufrufe=[];
  const holen=async(u,i)=>{aufrufe.push([String(u),i?.headers?.Authorization??null]);return antwort(200,katalog([M('zai-org-glm-5','text',0.7,2.8,128000),M('venice-uncensored-1-2','text',null,null,32000),M('anderes-modell','text',1,2,8000)]));};
  const r=await C.aktualisiereVenicePreise({basis:'https://venice.test/api/v1/',key:'k',holen});
  check(aufrufe.length===1&&aufrufe[0][0]==='https://venice.test/api/v1/models?type=text'&&aufrufe[0][1]==='Bearer k','B GET /models?type=text mit Bearer',aufrufe);
  const je=a=>r.zeilen.find(z=>z.alias===a);
  check(je('vn-glm-5').status==='aktualisiert'&&je('vn-glm-5').eingabe===0.7&&je('vn-uncensored').status==='ohne_preis','B aktualisiert bzw. ohne Preis',r.zeilen);
  const z=(await pool.query("SELECT pricing_input_usd_per_mtok::float AS i,pricing_output_usd_per_mtok::float AS o,context_window FROM model_registry WHERE alias='vn-glm-5'")).rows[0];
  check(z.i===0.7&&z.o===2.8&&z.context_window===128000,'B Registry aktualisiert',z);
  check((await pool.query("SELECT 1 FROM api_modell_preisstand WHERE alias='vn-glm-5' AND quelle='venice-katalog:models'")).rows.length===1,'B Preisstand mit Quelle');
  check((await pool.query("SELECT 1 FROM model_registry WHERE full_id='anderes-modell'")).rows.length===0,'B keine stille Anlage');
  const kaputt=await C.aktualisiereVenicePreise({basis:'https://venice.test/api/v1',key:'k',holen:async()=>antwort(500,{})});
  check(kaputt.zeilen.every(x=>x.status==='fehler')&&kaputt.katalog.fehler==='katalog_http_500','B Fehler wird gemeldet',kaputt.katalog);
  const nach=(await pool.query("SELECT pricing_input_usd_per_mtok::float AS i FROM model_registry WHERE alias='vn-glm-5'")).rows[0];
  check(nach.i===0.7,'B letzter guter Preis bleibt');
 });

 await section('C Transport',async()=>{
  await schalter('alle',true);await schalter('api_agenten',true,'projekt',P);
  await C.setzeApiSchalter(USER,{aktiv:true,grund:'Test P29-T10 API'});
  await C.setzeApiBudget(USER,{grenze_usd:100,zeitraum:'tag',erlaubte_modelle:['vn-glm-5'],grund:'Test P29-T10 Budget'});
  const W=await C.W12_DIENSTE.ausweis.agentVorbereiten({project:P,name:'p29-t10-arbeit',rolle:'subagent',grund:'Test P29-T10'},USER);
  await C.setzeApiFreigabe(USER,{identity_id:W.identity_id,modelle:['vn-glm-5'],grund:'Test P29-T10 Freigabe'});
  const T=await load('packages/rest-api/dist/services/api-agent-transport.js');
  check(T.veniceBasis()==='https://api.venice.ai/api/v1'&&T.veniceSchluessel().key===null,'C Basis und Key-Standard');
  const aufruf=holen=>T.rufeApiTransport({kontext:{identity_id:W.identity_id,agent_id:W.agent_id,project:P,zugang:'agent'},modell:'vn-glm-5',max_tokens:200,
   verlauf:[{rolle:'user',inhalt:[{typ:'text',text:'Hallo'}]}],werkzeuge:[],holen});
  const ok=async()=>antwort(200,{choices:[{message:{role:'assistant',content:'ok'},finish_reason:'stop'}],usage:{prompt_tokens:1000,completion_tokens:500}});
  check(await err(()=>aufruf(ok))==='venice_aus','C Schalter AUS nennt Venice und Abhilfe');
  await schalter('api_venice_direkt',true);
  check(await err(()=>aufruf(ok))==='api_zugang_fehlt','C ohne Key = api_zugang_fehlt');
  process.env.SYNAPSE_VENICE_API_KEY='vn-test-key-123456';
  const gesehen=[];
  const e=await aufruf(async(u,i)=>{gesehen.push([String(u),i.headers.Authorization,JSON.parse(i.body)]);return ok();});
  const [u,auth,body]=gesehen[0]??[];
  check(u==='https://api.venice.ai/api/v1/chat/completions'&&auth==='Bearer vn-test-key-123456','C URL und Bearer',gesehen[0]?.slice(0,2));
  check(body?.model==='zai-org-glm-5'&&body.venice_parameters?.include_venice_system_prompt===false,'C Modell-ID und eigener Systemprompt',body);
  check(e.anbieter==='venice-api'&&Math.abs(e.kosten.usd-0.0021)<1e-9,'C Anbieter und Kosten aus usage x Registry',e.kosten);
  check(await err(()=>aufruf(async()=>antwort(401,{error:{message:'invalid key vn-test-key-123456'}})))==='api_zugang_ungueltig','C 401 = api_zugang_ungueltig');
  try{await aufruf(async()=>antwort(401,{error:{message:'invalid key vn-test-key-123456'}}));}catch(x){check(!String(x.message).includes('vn-test-key-123456'),'C Key steht nie in der Meldung',x.message);}
  check(await err(()=>aufruf(async()=>antwort(402,{error:{message:'x'}})))==='anbieter_guthaben_fehlt','C 402 = Guthaben fehlt');
  check(await err(()=>aufruf(async()=>antwort(429,{error:{message:'x'}})))==='ueberlastet','C 429 = ueberlastet');
  await schalter('api_agenten_auswahl',true,'projekt',P);
  await schalter('api_agenten_lauf_intern',true,'projekt',P);
  const A=await load('packages/rest-api/dist/services/api-agent-auswahl.js');
  const wunsch={identity_id:W.identity_id,modell:'vn-glm-5',auftrag:'Venice API-Start in einem Fixture'};
  const vorschau=await A.pruefeApiLaufstart(wunsch,USER);
  check(vorschau.vorschau.anbieter==='venice-api','P29-T10 Venice erscheint in der normalen Startvorschau',vorschau.vorschau);
  const start=await A.starteApiAuswahl({...wunsch,grund:'P29-T10 ausdrücklich bestätigter Teststart',kosten_bestaetigt:true,wechsel_bestaetigt:true},USER);
  check(start.lauf.neu&&start.wahl.anbieter==='venice-api'&&(await C.apiProviderFuerModell('vn-glm-5'))==='venice-api',
   'P29-T10 Venice erhält einen echten API-Lauf',start);
  await C.setzeApiBudget(USER,{grenze_usd:0.01,zeitraum:'tag',erlaubte_modelle:['vn-glm-5'],grund:'P29-T7 Venice Vorab-Sperre'});
  await pool.query("UPDATE api_agent_reservierungen SET usd=0.01 WHERE id=(SELECT id FROM api_agent_reservierungen WHERE identity_id=$1 AND status='gebucht' AND usd>0 ORDER BY erstellt_am LIMIT 1)",[W.identity_id]);
  let netzNachSperre=0;
  try {
   await aufruf(async()=>{netzNachSperre++;return ok();});
   check(false,'P29-T7 Venice lehnt Budgetüberschreitung vor dem HTTP-Aufruf ab');
  } catch (x) {
   check(x.code==='budget_erschoepft'&&typeof x.details?.grund==='string'&&typeof x.details?.loesung==='string',
    'P29-T7 Venice meldet den Budgetgrund und die Abhilfe');
  }
  check(netzNachSperre===0,'P29-T7 Venice sendet bei erreichter Grenze keine Anfrage');
  delete process.env.SYNAPSE_VENICE_API_KEY;
 });
 await section('D P29-T5/T7 Katalog, Freigaben, Start und Kosten',async()=>{
  for(const datei of ['193_auth_accounts.sql','201_modell_endpunkte.sql','202_modell_endpunkt_freigaben.sql','204_modell_endpunkt_freigabekette.sql','206_modell_endpunkt_tray.sql']){
    await pool.query(await readFile(join(repo,'packages/core/src/db/schema-sql',datei),'utf8'));
  }
  await pool.query(C.ANBINDUNG_FREIGABEN_SCHEMA_SQL);
  process.env.SYNAPSE_AGENT_TOKEN_SCHLUESSEL=randomBytes(32).toString('hex');
  await C.setzeApiKeySchalter(USER,{aktiv:true,grund:'P29 Test-Schlüsselspeicher'});
  await schalter('api_google_direkt',true);
  await schalter('modell_endpunkte',true);
  await schalter('anbindungen_freigaben',true);
  await C.setzeGoogleKey(USER,'fixture-gemini-schluessel','P29 synthetischer API-Schlüssel');
  const W=await C.W12_DIENSTE.ausweis.agentVorbereiten({project:P,name:'p29-t7-modelle',rolle:'subagent',grund:'P29 Preisfixture'},USER);
  const {synchronisiereAbgleichKatalog}=await load('packages/core/dist/services/anbindung-modellimport.js');
  const katalog=await C.ladeGoogleModelle('fixture-gemini-schluessel',async(u,i)=>{
    assert.match(String(u),/\/models\?/);
    assert.equal(i.headers['x-goog-api-key'],'fixture-gemini-schluessel');
    return antwort(200,{models:[
      {name:'models/gemini-fixture',supportedGenerationMethods:['generateContent'],inputTokenLimit:16000,outputTokenLimit:200},
      {name:'models/gemini-fixture-tts',supportedGenerationMethods:['generateContent']},
    ]});
  });
  const client=await pool.connect();
  try { await synchronisiereAbgleichKatalog(client,'google-api',katalog); } finally { client.release(); }
  assert.equal(katalog.length,1);
  const google='gg-gemini-fixture', venice='vn-glm-5';
  const A=await load('packages/rest-api/dist/services/api-agent-auswahl.js');
  const wunsch=modell=>({identity_id:W.identity_id,modell,auftrag:'API-Welle: ausdrücklich bestätigter Testauftrag'});
  const auswahl=modell=>A.pruefeApiLaufstart(wunsch(modell),USER);
  const start=modell=>A.starteApiAuswahl({...wunsch(modell),grund:'P29 bestätigter Teststart',kosten_bestaetigt:true,wechsel_bestaetigt:true},USER,{aktivenLaufErhalten:true});
  const ep=await C.speichereEndpunkt({name:'p29-fixture-rechner',rechner:'fixture',art:'lan',typ:'ollama',basis_url:'http://ollama-fixture.invalid:11434'});
  const lokal=async (u,i)=>{
    if(String(u)==='http://ollama-fixture.invalid:11434/api/tags') return antwort(200,{models:[{model:'qwen-fixture:latest'},{model:'remote:cloud',remote_host:'cloud.invalid'}]});
    assert.equal(String(u),'http://ollama-fixture.invalid:11434/v1/chat/completions');
    assert.equal(i.body && JSON.parse(i.body).model,'qwen-fixture:latest');
    return antwort(200,{choices:[{message:{content:'OK'},finish_reason:'stop'}],usage:{prompt_tokens:123,completion_tokens:45}});
  };
  check((await C.testeEndpunkt(ep.id,lokal)).ok,'D Ollama prüft den realen Modellweg über den Mock-Endpunkt');
  const importiert=await C.importiereModelle(ep.id);
  check(importiert.importiert.length===1,'D nur das lokale Modell wird aus dem Rechnerkatalog übernommen',importiert);
  const ollama=importiert.importiert[0];
  const modelle=[google,ollama,venice];
  const budget=grenze_usd=>C.setzeApiBudget(USER,{grenze_usd,zeitraum:'tag',erlaubte_modelle:modelle,grund:'P29 Testbudget'});
  await C.setzeApiBudget(USER,{grenze_usd:100,zeitraum:'tag',erlaubte_modelle:[venice],grund:'P29 Budget für bereits bepreistes Venice'});
  assert.equal(await err(()=>auswahl(google)),'preis_unbekannt');
  await C.setzeAnbindungModellpreis(USER,{modell:google,preis_ein:2,preis_aus:4,grund:'P29 synthetischer Google-Tarif'});
  await budget(100);
  await C.setzeApiFreigabe(USER,{identity_id:W.identity_id,modelle,grund:'P29 API-Welle Fixture-Freigabe'});
  assert.equal(await err(()=>auswahl(google)),'modell_nicht_erlaubt');
  await C.setzeAnbindungFreigabe(USER,{anbieter:'google-api',modell:google,frei:true,grund:'P29 Gemini-Modell bestätigt'});
  check((await auswahl(google)).vorschau.anbieter==='google-api','D Google-Katalogmodell ist nach Preis und Freigabe startbar');
  const vorher=await start(google);
  check(vorher.lauf.neu&&vorher.wahl.anbieter==='google-api','D neuer API-Lauf für das echte Google-Katalogmodell');
  const T=await load('packages/rest-api/dist/services/api-agent-transport.js');
  const kontext={identity_id:W.identity_id,agent_id:W.agent_id,project:P,zugang:'agent'};
  let anfragen=0;
  const holen=async()=>{anfragen++;return antwort(200,{candidates:[{content:{parts:[{text:'Antwort'}]},finishReason:'STOP'}],
    usageMetadata:{promptTokenCount:200,candidatesTokenCount:50,thoughtsTokenCount:25}});};
  const sende=()=>T.rufeApiTransport({kontext,modell:google,max_tokens:200,holen});
  const ergebnis=await sende();
  check(ergebnis.anbieter==='google-api'&&ergebnis.antwort.nutzung.output===75&&Math.abs(ergebnis.kosten.usd-0.0007)<1e-8,
   'D Gemini bucht tatsächliche Eingabe- und Thinking-Tokens zum Registry-Tarif');
  await budget(0.01);
  check(await err(sende)==='budget_erschoepft'&&anfragen===1,'D Google wird am ausgeschöpften Budget vor dem zweiten HTTP-Aufruf gesperrt');
  await budget(100);
  await C.setzeAnbindungFreigabe(USER,{anbieter:'ollama-api',modell:ollama,frei:true,grund:'P29 Ollama-Modell bestätigt'});
  assert.equal(await err(()=>auswahl(ollama)),'modell_unbekannt');
  await C.gibProjektFrei({art:'user',account_id:null},{name:ep.name,project:P});
  check((await auswahl(ollama)).vorschau.anbieter==='ollama-api','D Mock-Ollama erscheint erst mit Projektfreigabe in der Startauswahl');
  const nachher=await start(ollama);
  check(nachher.identity_id===vorher.identity_id&&nachher.lauf.sitzung===vorher.lauf.sitzung&&nachher.wahl.anbieter==='ollama-api',
   'D Wechsel von Gemini zu Ollama erhält Kennung und Sitzung',nachher);
  const lokalAntwort=await T.rufeApiTransport({kontext,modell:ollama,max_tokens:200,holen:lokal});
  const z=(await pool.query('SELECT anbieter,input_tokens::int AS i,output_tokens::int AS o FROM api_agent_reservierungen WHERE identity_id=$1 AND anbieter=$2 ORDER BY erstellt_am DESC LIMIT 1',[W.identity_id,'ollama-api'])).rows[0];
  check(lokalAntwort.kosten.usd===0&&z.i===123&&z.o===45,'D Ollama bucht gemessene Tokens bei verifiziertem Nulltarif',z);

  if(process.argv.includes('--browser')){
    process.env.SYNAPSE_VENICE_API_KEY='fixture-venice-schluessel';
    await C.setzeAnbindungFreigabe(USER,{anbieter:'venice-api',modell:venice,frei:true,grund:'P29 Venice-Modell für Vorschau'});
    await start(google);
    await pool.query("UPDATE api_agent_laeufe SET status='pausiert',letzter_fehler='anbieter_budget_erschoepft' WHERE identity_id=$1",[W.identity_id]);
    const stand=await A.apiAuswahlStand(W.identity_id,USER);
    const {laeufe}=await C.apiLaeufeStand(USER,P);
    const {pruefeApiWelleChromium}=await import('./api-welle-p29-browser-helfer.mjs');
    await pruefeApiWelleChromium({stand,lauf:laeufe.find(l=>l.identity_id===W.identity_id),google,ollama,venice,fetcher});
  }
 });
}catch(e){failures.push('Aufbau');console.error(e.stack);}
finally{
 await pool?.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});await admin.end();
}
check(ungemockt===0,'Alle Anbieteraufrufe liefen über die vorgesehenen Mocks',ungemockt);
console.log('P29 Anbieter-Fixtures network=' + ungemockt);
console.log(`P29-T10: ${checks-failures.length}/${checks}`+(failures.length?' | FEHLER: '+failures.join('; '):''));
process.exit(failures.length?1:0);
