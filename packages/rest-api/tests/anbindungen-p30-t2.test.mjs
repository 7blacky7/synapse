/**
 * P30-T2 (User 11.12.2026, thought fe3f7771; Vorschlag 0d1a8b64): account-weite Freigaben und Routen der Seite Anbindungen.
 *   pnpm -C packages/core build && pnpm -C packages/rest-api build
 *   node packages/rest-api/tests/anbindungen-p30-t2.test.mjs   (DATABASE_URL = synapse_test:5433)
 * Nur synapse_test, eigenes privates Schema, kein Docker, kein Anbieteraufruf.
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
for(const k of ['SYNAPSE_DATABASE_URL','SYNAPSE_AGENT_TOKEN','SYNAPSE_W1B_DURCHSETZUNG','SYNAPSE_MAIN_SYNAPSE','SYNAPSE_HAUPTAGENT','SYNAPSE_HAUPTAGENT_API',
 'SYNAPSE_AGENTEN_AUSWEIS','SYNAPSE_ANTHROPIC_API_KEY','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN'])delete process.env[k];
Object.assign(process.env,{SYNAPSE_SHELL_JOB:'1',SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1',SYNAPSE_INTERN_TOOL:'0',SYNAPSE_AGENT_BEZUG_MODUS:'beide',
 SYNAPSE_W1B_GATE_TTL_MS:'0',SYNAPSE_AUTH_DISABLED:'1',DOCKER_SOCKET:'/nicht/vorhanden/docker.sock',
 QDRANT_URL:'http://127.0.0.1:1',OLLAMA_URL:'http://127.0.0.1:1',EMBEDDING_BASE_URL:'http://127.0.0.1:1'});
const {Pool}=require('pg'),admin=new Pool({connectionString:url.href});
const schema='p30_t2_'+process.pid+'_'+randomUUID().slice(0,8);
const P='p30-t2-projekt';
const failures=[];let core,pool,app,checks=0;
const mask=s=>String(s).replace(/sai_[a-z0-9]{1,64}/g,'[AUSWEIS]').replace(/postgres(?:ql)?:\/\/[^\s]+/g,'[DB]');
function check(ok,label,info){checks++;if(ok)return;failures.push(label);console.error('FAIL '+label+(info!==undefined?' | DEBUG tatsaechlich: '+mask(JSON.stringify(info)).slice(0,600):''));}
async function section(name,fn){try{await fn();console.log('ABSCHNITT '+name+' durchlaufen');}catch(e){failures.push(name+': '+mask(e.message));console.error('FAIL Abschnitt '+name+': '+mask(e.stack));}}
const err=async f=>{try{await f();return 'kein_fehler';}catch(e){return e.code??e.message;}};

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
 core=await load('packages/core/dist/index.js');pool=core.getPool();
 for(const file of ['agent-identitaet-schema','agent-bezug-schema','agent-profil-schema','agent-ausweis-schema','agent-ausweis-nr-schema','agent-runtime-auftraege-schema','agenten-start-schema',
  'agent-verbrauch-schema','agent-api-budget-schema','api-agent-freigaben-schema','anbindung-freigaben-schema','google-ollama-api-schema']){
  const module=await load('packages/core/dist/db/'+file+'.js');
  await pool.query(Object.values(module).find(v=>typeof v==='string'));
 }
 await pool.query('CREATE SEQUENCE IF NOT EXISTS agent_ausweis_nr');
 await pool.query(`INSERT INTO model_registry (alias, full_id, provider, context_window, env_required, runtime_binary, runtime_path, corridor_min, corridor_max,
   pricing_input_usd_per_mtok, pricing_output_usd_per_mtok, output_limit) VALUES
  ('api-haiku','claude-haiku','anthropic-api',200000,ARRAY[]::TEXT[],'node','x',73,88,1,5,1000),
  ('api-sonnet','claude-sonnet','anthropic-api',200000,ARRAY[]::TEXT[],'node','x',80,97,2,10,1000),
  ('antigravity','antigravity','antigravity',200000,ARRAY[]::TEXT[],'node','@synapse/agents-antigravity/runtime',75,90,NULL,NULL,16000)
  ON CONFLICT (alias) DO UPDATE SET pricing_input_usd_per_mtok=EXCLUDED.pricing_input_usd_per_mtok, pricing_output_usd_per_mtok=EXCLUDED.pricing_output_usd_per_mtok`);
 const C=core,USER={art:'user'};
 await C.setzeProfilProduktSchalter({ebene:'global',funktion:'alle',aktiv:true,grund:'Test P30 alle'},{system:'user'});
 await C.setzeProfilProduktSchalter({ebene:'projekt',project:P,funktion:'api_agenten',aktiv:true,grund:'Test P30 api_agenten'},{system:'user'});
 await C.setzeApiSchalter(USER,{aktiv:true,grund:'Test P30 API-Funktion'});
 await C.setzeApiBudget(USER,{grenze_usd:5,zeitraum:'tag',erlaubte_modelle:['api-haiku'],grund:'Test P30 Budget nur Haiku'});
 const vor=(name,rolle)=>C.W12_DIENSTE.ausweis.agentVorbereiten({project:P,name,rolle,grund:'Test P30 '+name},USER);
 const W=await vor('p30-arbeit','subagent'),K=await vor('p30-koord','koordinator');
 const S=await C.W12_DIENSTE.ausweis.agentVorbereiten({project:'synapse',name:'p30-koord-synapse',rolle:'koordinator',grund:'Test P30 Verwaltung'},USER);
 const KO={art:'identity',identity_id:S.identity_id},FREMD={art:'identity',identity_id:K.identity_id},SUB={art:'identity',identity_id:W.identity_id};
 const schalter=(funktion,aktiv)=>C.setzeProfilProduktSchalter({ebene:'global',funktion,aktiv,grund:'Test P30 '+funktion},{system:'user'});
 const reserviere=modell=>C.reserviereApiAufruf({zugang:'agent',identity_id:W.identity_id,project:P,modell,max_tokens:100,eingabe_zeichen:300});
 const setze=(anbieter,modell,frei,akteur=USER)=>C.setzeAnbindungFreigabe(akteur,{anbieter,modell,frei,grund:'Test P30 Freigabe'});

 await section('A Schema 185 und Regel',async()=>{
  await pool.query(C.ANBINDUNG_FREIGABEN_SCHEMA_SQL);
  const z=[{anbieter:'codex',modell:'*',frei:false},{anbieter:'codex',modell:'codex/x',frei:true},{anbieter:'claude',modell:'*',frei:true},{anbieter:'claude',modell:'opus',frei:false}];
  check(C.bewerteAnbindung(z,'codex','codex/x',true).frei===false,'A Anbieter AUS schlaegt Modellzeile');
  check(C.bewerteAnbindung(z,'claude','opus',true).frei===false,'A Modellzeile schlaegt Anbieter EIN');
  check(C.bewerteAnbindung(z,'claude','haiku',false).frei===true,'A Anbieter EIN gibt alle uebrigen frei');
  check(C.bewerteAnbindung(z,'deepseek-api','ds',false).quelle==='standard','A ohne Zeile Standard');
 });

 await section('B Rechte',async()=>{
  check((await setze('codex','codex/x',false,KO)).gesetzt_von.startsWith('koordinator:'),'B Koordinator synapse darf setzen, Protokoll nennt den Agenten');
  check(await err(()=>setze('anthropic-api','api-sonnet',true,FREMD))==='recht_fehlt','B Koordinator eines fremden Projekts darf keine Geldfreigabe');
  check(await err(()=>setze('codex','codex/x',true,FREMD))==='recht_fehlt','B Koordinator eines fremden Projekts darf account-weit nichts');
  check(await err(()=>setze('codex','codex/x',true,SUB))==='recht_fehlt','B Arbeitsagent darf nicht');
  check(await err(()=>setze('codex','codex/x',true,null))==='recht_fehlt','B ohne Akteur nicht');
  check(await err(()=>setze('fremd','m',true))==='anbieter_unbekannt','B unbekannter Anbieter');
  await setze('codex','codex/x',null);
  check((await C.leseAnbindungZeilen()).length===0,'B null entfernt die Zeile');
 });

 await section('C Schalter AUS = Bestand',async()=>{
  await setze('anthropic-api','api-sonnet',true);
  check(await err(()=>reserviere('api-sonnet'))==='modell_nicht_erlaubt','C AUS: Zeile wirkt nicht',await err(()=>reserviere('api-sonnet')));
  check(await err(()=>reserviere('api-haiku'))==='api_freigabe_fehlt','C AUS: ohne Einzelfreigabe gesperrt');
 });

 await section('D Schalter EIN: freigeschaltet gilt fuer alle',async()=>{
  await schalter('anbindungen_freigaben',true);
  check((await reserviere('api-haiku')).reserviert_usd>0,'D Budgetliste gilt ohne Einzelfreigabe');
  check((await reserviere('api-sonnet')).reserviert_usd>0,'D account-weit freigeschaltet ohne Budgetlisten-Eintrag');
  await setze('anthropic-api',null,false);
  check(await err(()=>reserviere('api-haiku'))==='modell_nicht_erlaubt','D Anbieter AUS sperrt alles');
  await setze('anthropic-api',null,null);
  await C.setzeApiFreigabe(USER,{identity_id:W.identity_id,modelle:['api-haiku'],aktiv:false,grund:'Test P30 Verbot'});
  check(await err(()=>reserviere('api-haiku'))==='api_agent_gesperrt','D Einzelfreigabe aktiv=false ist Verbot');
  await C.setzeApiFreigabe(USER,{identity_id:W.identity_id,modelle:['api-haiku'],grenze_usd:0.0001,grund:'Test P30 Limit'});
  check(await err(()=>reserviere('api-sonnet'))==='agent_budget_erschoepft','D Einzelfreigabe wirkt nur als Limit');
  await C.entferneApiFreigabe(USER,{identity_id:W.identity_id,grund:'Test P30 Ende'});
 });

 await section('F P30-T7 gesperrte CLI-Modelle',async()=>{
  await setze('codex','codex/x',false);
  check(await err(()=>C.pruefeCliAnbindung('codex','x'))==='modell_nicht_erlaubt','F Codex-Modell ohne Praefix wird erkannt');
  check(await err(()=>C.pruefeCliAnbindung(undefined,'codex/x'))==='modell_nicht_erlaubt','F Runtime aus dem Praefix');
  check(await err(()=>C.pruefeCliAnbindung('claude','opus'))==='kein_fehler','F ohne Zeile frei');
  await schalter('anbindungen_freigaben',false);
  check(await err(()=>C.pruefeCliAnbindung('codex','x'))==='kein_fehler','F Schalter AUS = Bestand');
  await schalter('anbindungen_freigaben',true);
  await setze('codex','codex/x',null);
 });

 await section('E Routen',async()=>{
  const {agentRuntimeRoutes}=await load('packages/rest-api/dist/routes/agent-runtimes.js');
  const {specialistRoutes}=await load('packages/rest-api/dist/routes/specialists.js');
  app=requireApi('fastify')({logger:false});await app.register(agentRuntimeRoutes);await app.register(specialistRoutes);
  const m=(await app.inject({method:'GET',url:'/api/anbindungen/modelle'})).json();
  const an=m.anbieter?.find(a=>a.id==='anthropic-api'),sonnet=an?.modelle.find(x=>x.modell==='api-sonnet');
  const {fuehreAgyUsageAus}=await load('packages/rest-api/dist/services/agent-runtime/cli-kontingent-probe.js');
  let usageAufrufe=0;
  await fuehreAgyUsageAus({async execCapture(){
    usageAufrufe++;
    return {exitCode:0,stdout:'Gemini Models\tWeekly Limit Remaining\t80%\t\nClaude and GPT models\tWeekly Limit Remaining\t30%\t\n'};
  }});
  await schalter('cli_kontingent_anzeige',true);
  const {leseAgyModelleFuerAbo}=await load('packages/rest-api/dist/services/agent-runtime/cli-agy-modelle.js');
  let modellProben=0;
  await leseAgyModelleFuerAbo({async execCapture(){
    modellProben++;
    return {exitCode:0,stdout:'gemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n'};
  }});
  const agyKatalog=async(filter='alle')=>(await app.inject({method:'GET',url:'/api/anbindungen/modelle?anbieter=agy&filter='+filter})).json();
  const agy=(await agyKatalog()).anbieter?.[0];
  const gemini='agy/gemini-4-neon-high',opus='agy/claude-opus-5-5-low';
  check(agy?.modelle.map(x=>x.modell).join(',')===[gemini,opus].join(',')&&agy?.modelle.every(x=>x.frei&&x.preis_ein===null&&x.preis_aus===null),
    'P29-T30 CLI-Katalog liefert kanonische IDs ohne Einzelpreise',agy);
  const agyFreigabe=(frei)=>app.inject({method:'PUT',url:'/api/anbindungen/freigaben',payload:{anbieter:'agy',modell:gemini,frei,grund:'Test P29-T30 Antigravity-Chip'}});
  const sperre=await agyFreigabe(false);
  check(sperre.statusCode===200&&sperre.json().freigabe.frei===false,'P29-T30 Chip-Sperre kann gespeichert werden',sperre.json());
  const gesperrt=(await agyKatalog('gesperrt')).anbieter?.[0]?.modelle;
  check(gesperrt?.length===1&&gesperrt[0].modell===gemini&&!gesperrt[0].frei&&gesperrt[0].eintrag===false&&gesperrt[0].quelle==='modell',
    'P29-T30 nur der gesperrte Chip erscheint im Sperrfilter',gesperrt);
  const wiederFrei=await agyFreigabe(true);
  check(wiederFrei.statusCode===200&&wiederFrei.json().freigabe.frei===true&&(await agyKatalog('frei')).anbieter?.[0]?.modelle.length===2,
    'P29-T30 Freigabe schaltet den Chip wieder frei',wiederFrei.json());
  await schalter('anbindungen_freigaben',false);
  try {
    const vorgemerkt=await agyFreigabe(false);
    const aus=await agyKatalog();
    const chip=aus.anbieter?.[0]?.modelle.find(x=>x.modell===gemini);
    check(vorgemerkt.statusCode===200&&aus.schalter.aktiv===false&&chip?.frei===true&&chip.eintrag===false,
      'P29-T30 bei AUS ist die Sperre gespeichert und noch unwirksam',chip);
  } finally {
    await schalter('anbindungen_freigaben',true);
  }
  const {issueSessionToken}=await load('packages/rest-api/dist/services/auth.js');
  await pool.query("INSERT INTO auth_accounts (id,name,rolle) VALUES ($1,'Testbestand','instanz_admin') ON CONFLICT (id) DO NOTHING",[C.BESTANDS_ACCOUNT_ID]);
  const sitzung=await issueSessionToken();
  const spawnOptionen=async()=>app.inject({method:'GET',url:'/api/projects/'+P+'/specialists/spawn-optionen',
    headers:{authorization:'Bearer '+sitzung.token}});
  const optionen=await spawnOptionen();
  const startModelle=optionen.json().modelle??[];
  const startGemini=startModelle.find(x=>x.id===gemini),startOpus=startModelle.find(x=>x.id===opus);
  check(optionen.statusCode===200&&startGemini?.ort_container.grund==='modell_nicht_erlaubt'&&
    startOpus?.ort_container.grund!=='modell_nicht_erlaubt'&&startOpus?.ort_pc.bereit===false,
    'P29-T28 Projekt-Startkatalog übernimmt Antigravity-Varianten und deren Freigabe; Varianten nur im Container',optionen.json());
  await schalter('anbindungen_freigaben',false);
  try {
    const aus=(await spawnOptionen()).json().modelle?.find(x=>x.id===gemini);
    check(aus&&aus.ort_container.grund!=='modell_nicht_erlaubt','P29-T28 Freigabeschalter AUS lässt die konkrete Variante im Startkatalog zu',aus);
  } finally { await schalter('anbindungen_freigaben',true); }
  check(modellProben===1,'P29-T28 und T30 Katalogrouten lesen nur den gespeicherten Stand');
  await C.setzeProfilProduktSchalter({ebene:'projekt',project:P,funktion:'spawn_ort_ableiten',aktiv:true,grund:'P29-T28 impliziter Container'},{system:'user'});
  await pool.query("UPDATE agent_identitaeten SET start_ort='container' WHERE id=$1",[W.identity_id]);
  const startOrt=await C.waehleSpawnOrt({project:P,name:'p30-arbeit',action:'spawn',model:opus});
  check(startOrt?.ort==='container'&&startOrt.quelle==='ziel_startort',
    'P29-T28 impliziter Container-Spawn eines konkreten Modells fällt nicht auf PC zurück',startOrt);
  await C.setzeProfilProduktSchalter({ebene:'projekt',project:P,funktion:'spezialisten_container',aktiv:true,grund:'P29-T28 Freigabe vor Containerjob'},{system:'user'});
  const spawne=model=>C.spawneImContainer({project:P,name:'p30-arbeit',model,expertise:'Test Antigravity',task:'Freigabe prüfen'},USER);
  const jobAnzahl=async()=>(await pool.query('SELECT count(*) FROM specialist_jobs WHERE project=$1',[P])).rows[0].count;
  const jobsVorher=await jobAnzahl();
  const abgewiesenerStart=await spawne(gemini);
  check(abgewiesenerStart.error==='modell_nicht_erlaubt'&&abgewiesenerStart.details?.anbindung_quelle==='modell',
    'P29-T28 ein individuell gesperrtes agy-Modell wird vor dem Spawn abgewiesen',abgewiesenerStart);
  const {wechslePlattformAgentModell}=await load('packages/core/dist/services/plattform-agent-modellwechsel.js');
  check(await err(()=>wechslePlattformAgentModell({identity_id:W.identity_id,runtime:'agy',modell:gemini,grund:'Test P29 Wechsel'},USER))==='modell_nicht_erlaubt',
    'P29-T28 ein gesperrtes agy-Modell wird vor dem Wechsel abgewiesen');
  await setze('agy',null,false);
  try {
    const standard=await spawne('antigravity');
    check(standard.error==='modell_nicht_erlaubt'&&standard.details?.anbindung_quelle==='anbieter',
      'P29-T28 Anbieter-Sperre gilt auch für den agy-Standard ohne Effort-Argument',standard);
  } finally { await setze('agy',null,null); }
  check(await jobAnzahl()===jobsVorher,'P29-T28 abgewiesene Starts und Wechsel reihen keine Jobs ein');
  const fenster=agy?.agy_kontingent?.agy?.fenster;
  check(agy?.id==='agy'&&agy.agy_kontingent.schalter.an===true&&fenster?.map(f=>f.label+':'+f.prozent).join(',')==='Woche (Gemini):20,Woche (Claude/GPT):70',
    'P29-T26 accountweite Route liefert beide gespeicherten Wochenfenster',fenster);
  await schalter('cli_kontingent_anzeige',false);
  const agyAus=(await app.inject({method:'GET',url:'/api/anbindungen/modelle?anbieter=agy'})).json().anbieter?.[0];
  check(agyAus?.agy_kontingent?.status==='funktion_aus'&&!agyAus.agy_kontingent.agy,'P29-T26 AUS blendet Messwerte aus',agyAus?.agy_kontingent);
  check(usageAufrufe===1,'P29-T26 Lesen startet keine Usage-Probe');
  check(m.success&&m.anbieter.length===9&&m.anbieter.some(x=>x.id==='google-api')&&m.anbieter.some(x=>x.id==='ollama-api')&&m.anbieter.some(x=>x.id==='venice-api')&&m.anbieter.some(x=>x.id==='agy'&&x.art==='cli'&&x.name==='Antigravity')&&m.schalter.aktiv===true,'E modelle: neun Anbieter (P29-T10 Venice, P29-T30 Antigravity agy als CLI-Anbieter ohne Driver), Schalterstand',m);
  check(sonnet?.frei===true&&sonnet.quelle==='modell'&&sonnet.preis_ein===2,'E modelle: Freigabe mit Quelle und Preis',sonnet);
  check(sonnet?.grund_code==='api_zugang_fehlt'&&typeof sonnet.abhilfe==='string','E modelle: Sperrgrund mit Abhilfe',sonnet);
  const put=await app.inject({method:'PUT',url:'/api/anbindungen/freigaben',payload:{anbieter:'anthropic-api',modell:'api-sonnet',frei:false,grund:'Test P30 Route'}});
  check(put.statusCode===200&&put.json().freigabe.frei===false,'E PUT freigaben',put.json());
  const c=(await app.inject({method:'GET',url:'/api/anbindungen/container'})).json();
  check(c.success&&c.container.map(x=>x.name).length===3&&c.container[2].name==='synapse-api'&&c.container[2].ram_bytes>0,'E container: zwei CLI und synapse-api',c);
  const n=await app.inject({method:'POST',url:'/api/anbindungen/container/claude/neustart'});
  check(n.statusCode>=400&&n.body.includes('funktion_aus'),'E neustart ohne anbindungen_seite abgewiesen',n.body);
  const l=await app.inject({method:'GET',url:'/api/anbindungen/container/claude/logs'});
  check(l.statusCode>=400&&l.body.includes('funktion_aus'),'E logs ohne anbindungen_seite abgewiesen',l.body);
  const {dockerLogText}=await load('packages/rest-api/dist/routes/anbindungen.js');
  const kopf=Buffer.from([1,0,0,0,0,0,0,3]);
  check(dockerLogText(Buffer.concat([kopf,Buffer.from('abc'),kopf,Buffer.from('def')]))==='abcdef'&&dockerLogText(Buffer.from('roh'))==='roh','E dockerLogText entrahmt');
 });
 await section('G P29-T29 Hauptagent auf Antigravity',async()=>{
  const projekt=C.HAUPTAGENT_PROJEKT, container=C.CLI_CONTAINER_STANDARD;
  const gemini='agy/gemini-4-neon-high',opus='agy/claude-opus-5-5-low';
  const {issueSessionToken}=await load('packages/rest-api/dist/services/auth.js');
  const sitzung=await issueSessionToken();
  const headers={authorization:'Bearer '+sitzung.token};
  const wechseln=payload=>app.inject({method:'POST',url:'/api/main-agent/wechsel',headers,payload});
  const vorschau=modell=>wechseln({runtime:'agy',modell,startart:'container_cli'});
  const bestaetigen=id=>wechseln({action:'bestaetigen',id,grund:'P29-T29 Antigravity-Wechsel im Fixture'});

  await C.setzeHauptagentSchalter(USER,{aktiv:true,grund:'P29-T29 Hauptagent im Fixture'});
  await schalter('cli_container_gemeinsam',true);
  await schalter('cli_katalog',true);
  await schalter('hauptagent_cli_modelle',false);
  await pool.query("INSERT INTO cli_katalog(id,anzeige,bin_name) VALUES('agy','Antigravity','agy') ON CONFLICT (id) DO NOTHING");
  await pool.query("INSERT INTO cli_container_auswahl(container_name,cli_id,kanal) VALUES($1,'agy','image')",[container]);
  await pool.query(`INSERT INTO agent_runtime_instances(runtime,driver,role,root_path,image,container_name,assigned_to_main)
    VALUES ('claude','claude','main','/fixture/cli','fixture-image',$1,true),
           ('codex','codex','main','/fixture/cli','fixture-image',$1,false)
    ON CONFLICT (runtime) DO UPDATE SET container_name=EXCLUDED.container_name,assigned_to_main=EXCLUDED.assigned_to_main`,[container]);
  const daemonHash='a'.repeat(64);
  await pool.query("INSERT INTO auth_tokens(token_hash,kind,scope,last_used_at,account_id) VALUES($1,'service','runtime-daemon:claude',NOW(),$2)",[daemonHash,C.BESTANDS_ACCOUNT_ID]);
  await pool.query('INSERT INTO daemon_restore_host_bindings(token_hash,hostname) VALUES($1,$2)',[daemonHash,container]);
  const {getAgentRuntimeManager}=await load('packages/rest-api/dist/services/agent-runtime/manager.js');
  const treiber=getAgentRuntimeManager().driver('claude'), statusVorher=treiber.status;
  treiber.status=async()=>({runtime:'claude',configured:true,installed:false,container:{status:'running',name:container},
    authentication:{status:'not_authenticated'},assignedToMain:true,model:'opus'});
  try {
   const liste=(await app.inject({method:'GET',url:'/api/main-agent/modelle',headers})).json();
   const mainAgy=liste.runtimes?.find(r=>r.runtime==='agy');
   check(mainAgy?.bereit&&mainAgy.modelle.map(m=>m.modell).join(',')===[gemini,opus].join(',')&&mainAgy.modelle[0].frei===false,
     'P29-T29 Main-Katalog verwendet die Modelle und Sperren aus Anbindungen',mainAgy??liste);
   const sperre=await vorschau(gemini), sperrfehler=sperre.json().error;
   check(sperre.statusCode>=400&&sperrfehler?.code==='modell_nicht_erlaubt'&&sperrfehler.details?.hinweis.includes('Anbindungen'),
     'P29-T29 Sperrgrund und Abhilfe bereits in der Vorschau',sperre.json());
   const unbekannt=await vorschau('agy/nicht-im-katalog');
   check(unbekannt.statusCode===409&&unbekannt.json().error?.code==='agy_modell_nicht_im_katalog','P29-T29 unbekannte Variante kann nicht gestartet werden',unbekannt.json());
   const erster=await vorschau(opus), vp=erster.json();
   check(erster.statusCode===200&&vp.vorschau?.modell===opus&&vp.gestartet===false&&await C.hauptagentIdentitaetsId()===null,
     'P29-T29 konkretes Modell in der Vorschau, Main-Identität erst bei Bestätigung',vp);
   if (!vp.bestaetigung_id) return;
   await setze('agy',opus,false);
   const widerrufen=await bestaetigen(vp.bestaetigung_id);
   check(widerrufen.json().error?.code==='modell_nicht_erlaubt'&&await C.hauptagentIdentitaetsId()===null,
     'P29-T29 nach Vorschau gesperrtes Modell erzeugt bei Bestätigung noch keinen Lauf',widerrufen.json());
   await setze('agy',opus,true);

   const bereit=(await vorschau(opus)).json();
   const gestartet=await bestaetigen(bereit.bestaetigung_id);
   const main=await C.hauptagentIdentitaetsId();
   const job=gestartet.json().auftrag;
   check(main&&gestartet.statusCode===200&&job?.art==='runtime_wechsel'&&job.gewuenscht?.modell===opus&&job.gewuenscht.runtime==='claude',
     'P29-T29 bestätigter Erststart erstellt den vorhandenen Main-Runtime-Auftrag',gestartet.json());
   if (!main) return;

   // Simulierter vorausgegangener Lauf auf dem Transport, keine echte CLI.
   await pool.query("UPDATE agent_identitaeten SET modell_bestaetigt='opus',startrezept=jsonb_set(startrezept,'{runtime}','\"claude\"') WHERE id=$1",[main]);
   const start=await C.stelleMainLaufSicher({identity_id:main,runtime:'claude',modell:opus,runtime_wechsel:true,modell_explizit:true,warte_ms:0});
   const startArgs=(await pool.query('SELECT args FROM specialist_jobs WHERE id=$1',[start.spawn_job_id])).rows[0]?.args;
   check(startArgs?.model===opus&&startArgs.cli_id==='agy'&&startArgs.target_runtime==='claude',
     'P29-T29 exaktes agy-Modell gewinnt auch bei ausgeschaltetem CLI-Listenschalter',startArgs);
   await pool.query('DELETE FROM specialist_jobs WHERE id=$1',[start.spawn_job_id]);
   await pool.query('UPDATE agent_identitaeten SET modell_bestaetigt=$2 WHERE id=$1',[main,opus]);
   const wechsel=await C.legeRuntimeAuftragAn(USER,{art:'modellwechsel',gewuenscht:{modell:opus},grund:'P29-T29 Nachträgliche Sperre, Fixture'});
   await setze('agy',opus,false);
   const claims=await C.claimeRuntimeAuftraege({projekte:[projekt],arten:['modellwechsel']});
   const abgelehnt=(await pool.query('SELECT status,letzter_fehler FROM agent_runtime_auftraege WHERE id=$1',[wechsel.auftrag.auftrag_id])).rows[0];
   check(claims.length===0&&abgelehnt?.status==='rejected'&&abgelehnt.letzter_fehler.includes('Anbindungen'),
     'P29-T29 vor dem Daemon-Claim gesperrter Wechsel kann den alten Lauf nicht stoppen',abgelehnt);
   check(await err(()=>C.stelleMainLaufSicher({identity_id:main,runtime:'claude',modell:'opus',warte_ms:0}))==='modell_nicht_erlaubt',
     'P29-T29 automatische Wiederaufnahme eines gesperrten agy-Modells erzeugt keinen Spawn');
  } finally { treiber.status=statusVorher; }
 });
}finally{
 if(app)await app.close().catch(()=>{});
 if(pool)await pool.end().catch(()=>{});
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});
 await admin.end();
}
console.log('P30-T2: '+(checks-failures.length)+'/'+checks+' Pruefungen bestanden');
process.exit(failures.length?1:0);
