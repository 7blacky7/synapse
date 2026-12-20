/**
 * P29-T2 (Koordinator 44445/44447/44453): Anthropic-Fehler im API-Lauf werden im Chat beantwortet; Ausweichen vom Web-UI-Key auf den
 * Umgebungs-Key; optionale Workspace-ID aus der Web-UI; Uebergabezeile nennt 'API · Anthropic · <modell>'.
 *   pnpm -C packages/core build && pnpm -C packages/rest-api build
 *   DATABASE_URL=postgresql://...@<host>:5433/synapse_test node packages/rest-api/tests/api-anbieter-fehler-p29-t2.test.mjs
 * Nur privates synapse_test-Schema, Fake-Keys, Fake-Anthropic (ANTHROPIC_BASE_URL), kein externes Netz.
 */
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const require=createRequire(join(repo,'packages/core/package.json'));
const url=new URL(process.env.SYNAPSE_DATABASE_URL||process.env.DATABASE_URL||'http://invalid');
assert.equal(url.port,'5433');assert.equal(url.pathname,'/synapse_test');
for(const k of ['SYNAPSE_DATABASE_URL','SYNAPSE_AGENT_TOKEN','SYNAPSE_AUTH_DISABLED','SYNAPSE_HAUPTAGENT_API','SYNAPSE_ANTHROPIC_API_KEY','SYNAPSE_ANTHROPIC_WORKSPACE_ID',
 'ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','ANTHROPIC_BASE_URL','SYNAPSE_API_KEY_AUSWEICHEN'])delete process.env[k];
Object.assign(process.env,{SYNAPSE_SHELL_JOB:'1',SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1',SYNAPSE_INTERN_TOOL:'0',SYNAPSE_AGENT_BEZUG_MODUS:'beide',
 SYNAPSE_W1B_GATE_TTL_MS:'0',SYNAPSE_ONBOARDING_RUHE_MIN:'0',QDRANT_URL:'http://127.0.0.1:1',OLLAMA_URL:'http://127.0.0.1:1',EMBEDDING_BASE_URL:'http://127.0.0.1:1',
 SYNAPSE_AGENT_TOKEN_SCHLUESSEL:randomBytes(32).toString('hex')});
const KEY_WEB='sk-ant-test-web-p29t2-0123456789',KEY_ENV='sk-ant-test-env-p29t2-9876543210',P='p29-t2-projekt',USER={art:'user'};
const mask=s=>String(s).replace(/sai_[a-z0-9]{1,64}/g,'[AUSWEIS]').replace(/postgres(?:ql)?:\/\/[^\s]+/g,'[DB]').split(KEY_WEB).join('[KEY]').split(KEY_ENV).join('[KEY]');
const failures=[];let checks=0;
function check(ok,label,info){checks++;if(ok)return;failures.push(label);console.error('FAIL '+label+(info!==undefined?' | DEBUG tatsaechlich: '+mask(JSON.stringify(info)).slice(0,700):''));}
const error=async f=>{try{await f();return 'kein_fehler';}catch(e){return e.code??e.message;}};

// Fake-Anthropic: Antwort je Schluessel ('ok' | '401' | 'ws400').
const fake={anfragen:[],je:{[KEY_WEB]:'401',[KEY_ENV]:'ok'}};
const server=createServer(async(req,res)=>{
 let roh='';for await(const c of req)roh+=c;let body=null;try{body=JSON.parse(roh);}catch{/* leer */}
 const key=req.headers['x-api-key'];fake.anfragen.push({key,workspace:req.headers['anthropic-workspace-id'],body});
 const art=fake.je[key]??'401';
 if(art!=='ok'){
  const status=art==='ws400'?400:401;
  res.writeHead(status,{'content-type':'application/json'});
  res.end(JSON.stringify({type:'error',error:status===400?{type:'invalid_request_error',message:'This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header'}
   :{type:'authentication_error',message:'invalid x-api-key'}}));
  return;
 }
 res.writeHead(200,{'content-type':'text/event-stream'});
 const ev=(t,d)=>res.write('event: '+t+'\ndata: '+JSON.stringify({type:t,...d})+'\n\n');
 ev('message_start',{message:{id:'msg_p29',type:'message',role:'assistant',model:'claude-haiku-4-5-20251001',content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:10,output_tokens:1}}});
 ev('content_block_start',{index:0,content_block:{type:'text',text:''}});ev('content_block_delta',{index:0,delta:{type:'text_delta',text:'P29-OK'}});
 ev('content_block_stop',{index:0});ev('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:3}});ev('message_stop',{});res.end();
});

const {Pool}=require('pg'),admin=new Pool({connectionString:url.href});
const schema='p29_t2_'+process.pid+'_'+randomUUID().slice(0,8);
let C,pool,v;
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 process.env.ANTHROPIC_BASE_URL='http://127.0.0.1:'+server.address().port;
 await admin.query('CREATE SCHEMA '+schema);
 for(const {tablename}of(await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows){
  const q='"'+tablename.replaceAll('"','""')+'"';await admin.query('CREATE TABLE '+schema+'.'+q+' (LIKE public.'+q+' INCLUDING ALL)');
 }
 const serials=await admin.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=$1 AND column_default LIKE 'nextval(%'",[schema]);
 for(const [i,r]of serials.rows.entries()){
  const q=s=>'"'+s.replaceAll('"','""')+'"',seq=schema+'.private_serial_'+i;
  await admin.query('CREATE SEQUENCE '+seq);
  await admin.query('ALTER TABLE '+schema+'.'+q(r.table_name)+' ALTER COLUMN '+q(r.column_name)+" SET DEFAULT nextval('"+seq+"'::regclass)");
 }
 url.searchParams.set('options','-c search_path='+schema+',public');process.env.DATABASE_URL=url.href;
 C=await import('../../core/dist/index.js');pool=C.getPool();
 const A=await import('../dist/services/api-agent-auswahl.js'),T=await import('../dist/services/api-agent-transport.js'),L=await import('../dist/services/api-agent-lauf.js');
 await pool.query(C.AGENT_API_BUDGET_SCHEMA_SQL);
 await pool.query(C.API_AGENT_LAUF_SCHEMA_SQL);
 await pool.query(C.API_AGENT_SCHLUESSEL_SCHEMA_SQL);
 await pool.query('CREATE SEQUENCE IF NOT EXISTS agent_ausweis_nr');
 await pool.query(`INSERT INTO model_registry (alias, full_id, provider, context_window, env_required, runtime_binary, runtime_path, corridor_min, corridor_max,
   pricing_input_usd_per_mtok, pricing_output_usd_per_mtok, pricing_cache_usd_per_mtok, cutoff_date, output_limit) VALUES
  ('api-haiku','claude-haiku-4-5-20251001','anthropic-api',200000,ARRAY[]::TEXT[],'node','@synapse/agents/api-worker',73,88,1.00,5.00,0.10,'2025-02-28',64000)
  ON CONFLICT (alias) DO NOTHING`);
 await C.setzeProfilProduktSchalter({ebene:'global',funktion:'alle',aktiv:true,grund:'P29 Testbestand alle'},{system:'user'});
 for(const project of [P,C.HAUPTAGENT_PROJEKT])for(const funktion of ['api_agenten_auswahl','api_agenten_lauf_intern','api_agenten'])
  await C.setzeProfilProduktSchalter({ebene:'projekt',project,funktion,aktiv:true,grund:'P29 explizit EIN'},{system:'user'});
 await C.setzeApiSchalter(USER,{aktiv:true,grund:'P29 API-Funktion Test'});
 await C.setzeApiBudget(USER,{grenze_usd:1,zeitraum:'tag',erlaubte_modelle:['api-haiku'],grund:'P29 privates Budget'});
 await C.setzeApiKeySchalter(USER,{aktiv:true,grund:'P29 Key aus der Web-UI'});
 await C.setzeApiKey(USER,{key:KEY_WEB,grund:'P29 Fake-Web-UI-Key'});
 process.env.SYNAPSE_ANTHROPIC_API_KEY=KEY_ENV;

 const agent=async name=>{
  const x=await C.W12_DIENSTE.ausweis.agentVorbereiten({project:P,name,rolle:'subagent',grund:'P29 Testidentitaet'},USER);
  await C.setzeApiFreigabe(USER,{identity_id:x.identity_id,modelle:['api-haiku'],grenze_usd:0.5,grund:'P29 explizite Freigabe'});
  return x;
 };
 const lauf=async id=>(await pool.query('SELECT status,letzter_fehler FROM api_agent_laeufe WHERE identity_id=$1',[id])).rows[0];
 const offen=async id=>(await pool.query('SELECT count(*)::int n FROM api_agent_eingang WHERE identity_id=$1 AND erledigt_am IS NULL',[id])).rows[0].n;
 const zeilen=async(id,art)=>(await pool.query("SELECT text FROM hauptagent_verlauf WHERE identity_id=$1 AND weg='lauf' AND meta->>'art'=$2 ORDER BY id",[id,art])).rows.map(r=>r.text);
 const fahre=async x=>{
  await A.starteApiAuswahl({identity_id:x.identity_id,modell:'api-haiku',auftrag:'Antworte P29.',grund:'P29 Testauftrag',kosten_bestaetigt:true,wechsel_bestaetigt:true,idempotenz_schluessel:randomUUID()},USER);
  v=new L.LaufVerwaltung({db:pool,ausweis:async()=>x.token,liste:async()=>[],aufruf:async()=>({content:[{type:'text',text:'P29 Anmeldung'}]}),transport:T.rufeApiTransport});
  const vorher=fake.anfragen.length;
  for(let i=0;i<3;i++){await v.takt();await v.warteAufTurns();}
  const neu=fake.anfragen.slice(vorher);const zustand=v.zustand();await v.beende();
  return {neu,zustand};
 };

 // A: Web-UI-Key 401, Umgebungs-Key gueltig -> Antwort plus Hinweis im Chat.
 const a=await agent('p29-ausweich'),ra=await fahre(a);
 check(ra.neu.length===2&&ra.neu[0].key===KEY_WEB&&ra.neu[1].key===KEY_ENV,'A: erst Web-UI-Key, dann genau ein Versuch mit Umgebungs-Key',ra.neu.map(x=>x.key===KEY_WEB?'web':'env'));
 // P29-T8: Prompt-Caching - System als Block mit cache_control (ephemeral).
check(Array.isArray(ra.neu[0].body?.system)&&ra.neu[0].body.system[0].cache_control?.type==='ephemeral'&&typeof ra.neu[0].body.system[0].text==='string','P29-T8: System-Prompt mit cache_control ephemeral',ra.neu[0].body?.system);
{const ms=ra.neu[0].body?.messages,lb=ms?.at(-1)?.content?.at?.(-1);check(lb?.cache_control?.type==='ephemeral','P29-T8: zweite Cache-Marke auf dem letzten Block der letzten Nachricht',lb);}
const ha=await zeilen(a.identity_id,'api_schluessel_ausweich');
 check(ha.length===1&&/Server-Umgebung/.test(ha[0])&&(await offen(a.identity_id))===0&&(await lauf(a.identity_id)).status==='bereit','A: Hinweis im Chat, Auftrag beantwortet, Lauf bereit',{ha,l:await lauf(a.identity_id)});
 check(ra.zustand.anthropic_key_ausweich.erfolgreich===1&&!JSON.stringify(ra.zustand).includes(KEY_ENV),'A: Debug zaehlt das Ausweichen ohne Key-Wert',ra.zustand.anthropic_key_ausweich);

 // B: beide Keys 401 -> Klartext-Zeile, Eingang erledigt, kein Wiederholungssturm.
 fake.je[KEY_ENV]='401';
 const b=await agent('p29-401'),rb=await fahre(b),hb=await zeilen(b.identity_id,'api_anbieter_fehler');
 check(rb.neu.length===2&&hb.length===1&&/Anthropic lehnt den Schlüssel ab/.test(hb[0])&&!hb[0].includes(KEY_WEB)&&!hb[0].includes(KEY_ENV),'B: genau eine Klartext-Zeile, kein Key, kein Sturm',{n:rb.neu.length,hb});
 const lb=await lauf(b.identity_id);
 check(lb.status==='bereit'&&lb.letzter_fehler==='api_zugang_ungueltig'&&(await offen(b.identity_id))===0,'B: Lauf bereit mit letzter_fehler, Eingang nicht liegen gelassen',lb);

 // C: Umgebungs-Key ohne Workspace -> verstaendliche Zeile.
 fake.je[KEY_ENV]='ws400';
 const c=await agent('p29-workspace'),rc=await fahre(c),hc=await zeilen(c.identity_id,'api_anbieter_fehler');
 check(rc.neu.length===2&&hc.length===1&&/nicht an Workspace gebunden/.test(hc[0])&&/Web-UI-Schlüssel wurde abgelehnt/.test(hc[0]),'C: Workspace-Fehler im Klartext, Web-UI-Ablehnung genannt',{n:rc.neu.length,hc});

 // D: Workspace-ID aus der Web-UI: nur User, Form geprueft, Header an jedem Aufruf, Stand ohne Wert.
 check(await error(()=>C.setzeAnthropicWorkspace(null,{workspace_id:'wrkspc_p29test',grund:'P29 ohne User'}))==='recht_fehlt','D: ohne User recht_fehlt');
 check(await error(()=>C.setzeAnthropicWorkspace(USER,{workspace_id:'falsch',grund:'P29 falsche Form'}))==='workspace_id_ungueltig','D: falsche Form abgelehnt');
 const st=await C.setzeAnthropicWorkspace(USER,{workspace_id:'wrkspc_p29test',grund:'P29 Workspace setzen'});
 check(st.workspace_id_gesetzt===true&&st.workspace_quelle==='webui'&&!JSON.stringify(st).includes('wrkspc_p29test'),'D: Stand nur ja/Quelle, Wert nie in der Antwort',st.debug);
 fake.je[KEY_ENV]='ok';
 const d=await agent('p29-header'),rd=await fahre(d);
 check(rd.neu.length===2&&rd.neu.every(x=>x.workspace==='wrkspc_p29test'),'D: Header anthropic-workspace-id an beiden Versuchen',rd.neu.map(x=>x.workspace));
 const leer=await C.setzeAnthropicWorkspace(USER,{workspace_id:'',grund:'P29 Workspace entfernen'});
 check(leer.workspace_id_gesetzt===false&&leer.workspace_quelle===null,'D: leere Eingabe entfernt den Eintrag',leer.debug);

 // E: Notbremse SYNAPSE_API_KEY_AUSWEICHEN=0 -> nur der Web-UI-Key.
 process.env.SYNAPSE_API_KEY_AUSWEICHEN='0';process.env.SYNAPSE_API_CACHE='0';
 const e=await agent('p29-bremse'),re=await fahre(e);
 check(re.neu.length===1&&re.neu[0].key===KEY_WEB,'E: ohne Ausweichen genau ein Aufruf',re.neu.length);
 check(typeof re.neu[0].body?.system==='string'&&!JSON.stringify(re.neu[0].body).includes('cache_control'),'P29-T8: SYNAPSE_API_CACHE=0 -> kein cache_control',re.neu[0].body?.system);
delete process.env.SYNAPSE_API_KEY_AUSWEICHEN;delete process.env.SYNAPSE_API_CACHE;

 // F: Uebergabezeile nennt Anbieter und Modell.
 await C.setzeProfilProduktSchalter({ebene:'global',funktion:'verlauf_uebergabe',aktiv:true,grund:'P29 Uebergabe EIN'},{system:'user'});
 const u=await C.erzeugeVerlaufUebergabe(a.identity_id,{modell:'api-haiku',runtime:null},'runtime_wechsel',null);
 const w=(await pool.query("SELECT text,meta FROM hauptagent_verlauf WHERE identity_id=$1 AND weg='wechsel' ORDER BY id DESC LIMIT 1",[a.identity_id])).rows[0];
 const alles=JSON.stringify({u,w});
 check(alles.includes('API · Anthropic · api-haiku')&&!alles.includes('codex/api-haiku'),'F: Uebergabe "API · Anthropic · api-haiku"',w);

 // G (Koordinator 44459): Anbieter-Budget erschoepft -> CLI-Rueckfall; Grenzname aus dem Zeitraum des Anbieter-Budgets.
 await pool.query((await import('node:fs')).readFileSync(join(repo,'packages/core/src/db/schema-sql/187_anbindung_budget.sql'),'utf8'));
 await pool.query("INSERT INTO anbindung_budgets (anbieter,grenze_usd,zeitraum,grund,gesetzt_von) VALUES ('anthropic-api',1,'woche','P29 Anbieter-Budget','user')");
 const g=await C.W12_DIENSTE.ausweis.agentVorbereiten({project:P,name:'p29-anbieterbudget',rolle:'subagent',grund:'P29 Testidentitaet'},USER);
 await C.legeApiLaufAn({identity_id:g.identity_id,project:P,agent_id:g.agent_id,rolle:'subagent',modell:'api-haiku',anbieter:'anthropic-api',gestartet_von:'test-p29'});
 await C.legeApiEingangAn({identity_id:g.identity_id,text:'P29 Auftrag fuer den Rueckfall',quelle:'auftrag',absender:'user'});
 const spawns=[];
 v=new L.LaufVerwaltung({db:pool,ausweis:async()=>g.token,liste:async()=>[],
  aufruf:async name=>({content:[{type:'text',text:name==='thought'?JSON.stringify({success:true,id:randomUUID()}):'ok'}]}),
  transport:async()=>{throw Object.assign(new Error('anbieter_budget_erschoepft'),{code:'anbieter_budget_erschoepft'});},
  rueckfall:async x=>{spawns.push(x);return {success:true,ort:'container',runtime:'claude',identity_id:g.identity_id};}});
 await v.takt();await v.warteAufTurns();await v.beende();
 const lg=await lauf(g.identity_id);
 check(spawns.length===1&&spawns[0].task.includes('P29 Auftrag fuer den Rueckfall')&&spawns[0].task.includes('Anbieter-Budgets anthropic-api'),'G: genau ein Container-Agent mit offenem Auftrag',{n:spawns.length,task:spawns[0]?.task?.slice(0,200)});
 check(lg.status==='gestoppt'&&/^rueckfall_container: .*Wochenlimit erschoepft \(anbieter_budget_erschoepft\)/.test(lg.letzter_fehler??'')&&(await offen(g.identity_id))===0,'G: Lauf gestoppt mit Marke, Wochenlimit, Eingang uebergeben',lg);

 // H (P29-T8, Koordinator 44491): Neustart mit Uebergabe ab absoluter Token-Grenze, obwohl das Prozent-Fenster (200k) nicht erreicht ist.
 const h=await C.W12_DIENSTE.ausweis.agentVorbereiten({project:P,name:'p29-tokengrenze',rolle:'subagent',grund:'P29 Testidentitaet'},USER);
 await C.legeApiLaufAn({identity_id:h.identity_id,project:P,agent_id:h.agent_id,rolle:'subagent',modell:'api-haiku',anbieter:'anthropic-api',gestartet_von:'test-p29'});
 await C.legeApiEingangAn({identity_id:h.identity_id,text:'P29 langer Auftrag',quelle:'auftrag',absender:'user'});
 const aufrufe=[];let runde=0;
 const uebergabeId=randomUUID();
 const antwort=(inhalt,stop)=>({anbieter:'anthropic-api',antwort:{inhalt,stop,stop_roh:null,nutzung:{input:50000,output:5,cache_read:0,cache_creation:0},kosten_usd:0.0001},kosten:{usd:0.0001},rest_usd:0,kontext_tokens:50000});
 v=new L.LaufVerwaltung({db:pool,ausweis:async()=>h.token,
  liste:async()=>[{name:'chat',description:'Chat',inputSchema:{type:'object',properties:{}}},{name:'thought',description:'Thought',inputSchema:{type:'object',properties:{}}}],
  aufruf:async name=>({content:[{type:'text',text:name==='thought'?JSON.stringify({success:true,id:uebergabeId}):'ok'}]}),
  transport:async anfrage=>{
   const uebergabe=anfrage.verlauf.at(-1)?.inhalt.some(b=>b.typ==='text'&&b.text===L.UEBERGABE_AUFTRAG);
   aufrufe.push(uebergabe ? 'uebergabe' : 'werkzeug');
   if(uebergabe)return antwort([{typ:'text',text:'UEBERGABE-TEXT'}],'ende');
   return antwort([{typ:'werkzeug_aufruf',id:'t'+(++runde),name:'mcp__synapse__chat',eingabe:{action:'identitaet'}}],'werkzeug');}});
 const sitzungVorher=(await pool.query('SELECT sitzung::text s FROM api_agent_laeufe WHERE identity_id=$1',[h.identity_id])).rows[0].s;
 await v.takt();await v.warteAufTurns();
 const lh=(await pool.query('SELECT sitzung::text s,neustarts FROM api_agent_laeufe WHERE identity_id=$1',[h.identity_id])).rows[0];
 check(lh.neustarts===1&&lh.s!==sitzungVorher&&aufrufe.join(',')==='werkzeug,werkzeug,werkzeug,uebergabe','H: Bei 50k folgt nach drei Werkzeugrunden die Übergabe statt eines weiteren Arbeitsschritts',{lh,aufrufe});
 check(v.zustand().neustart_tokens===1,'H: Debug zustand().neustart_tokens zaehlt den Neustart',v.zustand().neustart_tokens);
 await v.beende();

 // I (P29-T8 Stufe 5): scheitert der Uebergabe-Turn, ersetzt eine automatische Kurzfassung ihn; Neustart-Nachricht nennt den Wissensweg.
 const i2=await C.W12_DIENSTE.ausweis.agentVorbereiten({project:P,name:'p29-kurzfassung',rolle:'subagent',grund:'P29 Testidentitaet'},USER);
 await C.legeApiLaufAn({identity_id:i2.identity_id,project:P,agent_id:i2.agent_id,rolle:'subagent',modell:'api-haiku',anbieter:'anthropic-api',gestartet_von:'test-p29'});
 await C.legeApiEingangAn({identity_id:i2.identity_id,text:'P29 zweiter langer Auftrag',quelle:'auftrag',absender:'user'});
 let runde2=0;const thoughts=[];
 v=new L.LaufVerwaltung({db:pool,ausweis:async()=>i2.token,
  liste:async()=>[{name:'chat',description:'Chat',inputSchema:{type:'object',properties:{}}},{name:'thought',description:'Thought',inputSchema:{type:'object',properties:{}}}],
  aufruf:async(name,args)=>{if(name==='thought')thoughts.push(args);return {content:[{type:'text',text:name==='thought'?JSON.stringify({success:true,id:randomUUID()}):'ok'}]};},
  transport:async anfrage=>{
   if(anfrage.verlauf.at(-1)?.inhalt.some(b=>b.typ==='text'&&b.text===L.UEBERGABE_AUFTRAG)){
    throw Object.assign(new Error('anfrage_abgelehnt'),{code:'anfrage_abgelehnt'});
   }
   return antwort([{typ:'werkzeug_aufruf',id:'u'+(++runde2),name:'mcp__synapse__chat',eingabe:{action:'identitaet'}}],'werkzeug');}});
 await v.takt();await v.warteAufTurns();
 const li=(await pool.query('SELECT neustarts FROM api_agent_laeufe WHERE identity_id=$1',[i2.identity_id])).rows[0];
 const th=thoughts.find(x=>Array.isArray(x.tags)&&x.tags.includes('uebergabe'));
 check(li.neustarts===1&&th&&/Automatische Kurzfassung/.test(th.content)&&th.tags.includes('session-uebergabe')&&v.zustand().uebergabe_automatisch===1,'I: Uebergabe-Turn scheitert -> automatische Kurzfassung, Neustart, Tag uebergabe',{li,tags:th?.tags,inhalt:th?.content?.slice(0,200)});
 const neuNachricht=(await pool.query("SELECT inhalt::text t FROM api_agent_verlauf WHERE identity_id=$1 AND sitzung=(SELECT sitzung FROM api_agent_laeufe WHERE identity_id=$1) ORDER BY nr LIMIT 1",[i2.identity_id])).rows[0]?.t??'';
 check(/search\(action:\\"verlauf\\"/.test(neuNachricht)||/search\(action:"verlauf"/.test(neuNachricht),'I: Neustart-Nachricht nennt die Verlaufssuche',neuNachricht.slice(0,300));
 await v.beende();

 // P29-T8: kompletter erster Request mit Produktions-Gate und echter Anmeldung zum lokalen Anbieter-Fixture.
 const kompaktUmgebung=process.env.SYNAPSE_API_WERKZEUG_KOMPAKT;
 const messAuftrag='P29-T8 erster Request: Antworte mit einem Wort.';
 const schaetzQuelle='Lokales Anthropic-Fixture: JSON-Zeichen / 3,5, keine Anbieter-Usage';
 let vollZeichen=0;
 fake.je[KEY_WEB]='ok'; fake.je[KEY_ENV]='ok';
 try {
  for(const modus of ['voll','kompakt']){
   if(modus==='voll')process.env.SYNAPSE_API_WERKZEUG_KOMPAKT='0';
   else delete process.env.SYNAPSE_API_WERKZEUG_KOMPAKT;
   const x=await agent('p29-t8-'+modus);
   await C.legeApiLaufAn({identity_id:x.identity_id,project:P,agent_id:x.agent_id,rolle:'subagent',modell:'api-haiku',anbieter:'anthropic-api',gestartet_von:'test-p29'});
   await C.legeApiEingangAn({identity_id:x.identity_id,text:messAuftrag,quelle:'auftrag',absender:'user'});
   v=new L.LaufVerwaltung({db:pool,ausweis:async()=>x.token,transport:T.rufeApiTransport});
   const start=fake.anfragen.length;
   await v.takt();await v.warteAufTurns();await v.beende();
   const requests=fake.anfragen.slice(start).filter(r=>JSON.stringify(r.body?.messages??[]).includes(messAuftrag));
   assert.equal(requests.length,1,`P29-T8 ${modus}: erster Request der Testidentität`);
   const body=requests[0].body;
   const zeichen=(wert)=>JSON.stringify(wert??null).length;
   const stand={modus,quelle:schaetzQuelle,werkzeuge:body.tools?.length??0,werkzeug_zeichen:zeichen(body.tools),
    system_zeichen:zeichen(body.system),nachrichten_zeichen:zeichen(body.messages),request_zeichen:zeichen(body),
    ca_tokens_request:Math.ceil(zeichen(body)/3.5)};
   console.log('P29-T8 erster Request '+JSON.stringify(stand));
   check(stand.werkzeuge>0&&JSON.stringify(body.system).includes('Synapse-Anmeldung'),'P29-T8 erster Request mit sichtbarer Werkzeugliste und echtem Onboarding',stand);
   if(modus==='voll')vollZeichen=stand.request_zeichen;
   else {
    check(stand.ca_tokens_request<15000,'P29-T8 kompletter kompakter Start unter 15k geschätzt ('+schaetzQuelle+')',stand);
    check(stand.request_zeichen<vollZeichen&&body.tools.some(t=>t.name==='mcp__synapse__werkzeug_info'),'P29-T8 kompakter Start spart Payload und bietet volle Schemas auf Abruf',stand);
   }
  }
 } finally {
  if(kompaktUmgebung===undefined)delete process.env.SYNAPSE_API_WERKZEUG_KOMPAKT;
  else process.env.SYNAPSE_API_WERKZEUG_KOMPAKT=kompaktUmgebung;
 }
}catch(e){failures.push(mask(e.message));console.error('FAIL Abbruch: '+mask(e.stack));}
finally{
 await v?.beende().catch(()=>{});
 server.closeAllConnections?.();server.close();
 await pool?.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});
 await admin.end();
}
if(failures.length){console.error(failures.length+' von '+checks+' Pruefungen fehlgeschlagen');process.exit(1);}
console.log('P29-T2 Anbieterfehler: '+checks+' Pruefungen bestanden');
process.exit(0);
