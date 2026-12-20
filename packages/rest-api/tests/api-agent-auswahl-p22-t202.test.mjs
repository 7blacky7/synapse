/**
 * P22-T202 / Entwurf 90467652: API-Laufwahl, Budgethinweis, Rechte, Main ohne CLI und CLI/API-Sperre.
 * Quellen: core/api-agent-auswahl.ts, specialist-queue.ts; rest-api/api-agent-auswahl.ts,
 * agent-api.ts, agent-runtime/manager.ts. Nur synapse_test:5433, privates Schema, kein Browser/Modell/Daemon.
 * Fehlerlabels tragen Einheit und erwartet/tatsaechlich; echte Providerzugriffe werden gesperrt.
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
const require=createRequire(new URL('../../core/package.json',import.meta.url)),{Pool}=require('pg');
const url=new URL(process.env.DATABASE_URL||'http://invalid');
assert.equal(url.port,'5433');assert.equal(url.pathname,'/synapse_test');
for(const k of ['SYNAPSE_DATABASE_URL','SYNAPSE_AGENT_TOKEN','SYNAPSE_ANTHROPIC_API_KEY','ANTHROPIC_API_KEY','SYNAPSE_OPENROUTER_API_KEY','JEV_OPENROUTER_API_KEY'])delete process.env[k];
Object.assign(process.env,{SYNAPSE_INTERN_TOOL:'0',SYNAPSE_AGENT_BEZUG_MODUS:'beide',SYNAPSE_W1B_GATE_TTL_MS:'0',SYNAPSE_HAUPTAGENT:'1',
 SYNAPSE_SKIP_EMBEDDINGS:'1',PARSER_LOOP_DISABLED:'1',SYNAPSE_SHELL_JOB:'1',QDRANT_URL:'http://127.0.0.1:1',OLLAMA_URL:'http://127.0.0.1:1'});
const echtesFetch=globalThis.fetch;
let netz=0;globalThis.fetch=async()=>{netz++;throw Error('P22-T202 Netzwerk gesperrt');};
const admin=new Pool({connectionString:url.href}),schema='p22_t202_'+process.pid+'_'+randomUUID().slice(0,8);
let C,pool,manager,mainWorker,checks=0;const P='t202-privat',USER={art:'user'};
const check=(ok,label,wert)=>{checks++;assert.ok(ok,'P22-T202 '+label+' | erwartet wahr / tatsaechlich '+JSON.stringify(wert??ok));};
const error=async f=>{try{await f();return 'kein_fehler';}catch(e){return e.code??e.message;}};
try{
 await admin.query('CREATE SCHEMA '+schema);
 for(const {tablename}of(await admin.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows){
  const q='"'+tablename.replaceAll('"','""')+'"';await admin.query('CREATE TABLE '+schema+'.'+q+' (LIKE public.'+q+' INCLUDING ALL)');
 }
 // Der vorkonfigurierte Testbestand kann vor den Desktop-Migrationen liegen.
 const desktopMigrationen = await Promise.all(['120_agent_api_budget.sql','209_desktop_cli_start.sql','211_desktop_konto.sql'].map(datei =>
  readFile(new URL('../../core/src/db/schema-sql/'+datei,import.meta.url),'utf8')));
 await admin.query('BEGIN; SET LOCAL search_path TO '+schema+';\n'+desktopMigrationen.join('\n')+'\nCOMMIT;');
 const serials=await admin.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=$1 AND column_default LIKE 'nextval(%'",[schema]);
 for(const [i,r]of serials.rows.entries()){
  const q=s=>'"'+s.replaceAll('"','""')+'"',seq=schema+'.private_serial_'+i;
  await admin.query('CREATE SEQUENCE '+seq);
  await admin.query('ALTER TABLE '+schema+'.'+q(r.table_name)+' ALTER COLUMN '+q(r.column_name)+" SET DEFAULT nextval('"+seq+"'::regclass)");
 }
 url.searchParams.set('options','-c search_path='+schema+',public');process.env.DATABASE_URL=url.href;
 C=await import('../../core/dist/index.js');pool=C.getPool();
 const A=await import('../dist/services/api-agent-auswahl.js');
 await C.setzeProfilProduktSchalter({ebene:'global',funktion:'alle',aktiv:true,grund:'T202 Testbestand aktiv'},{system:'user'});
 const vor=(name,rolle,project=P)=>C.W12_DIENSTE.ausweis.agentVorbereiten({project,name,rolle,grund:'T202 Testidentitaet'},USER);
 const W=await vor('t202-arbeit','subagent'),K=await vor('t202-koord','koordinator'),F=await vor('t202-fremd','koordinator','fremdes-testprojekt');
 const id=W.identity_id,anfrage={identity_id:id,modell:'or-deepseek-chat',auftrag:'Antworte TEST202 genau einmal.',grund:'T202 expliziter Testauftrag',kosten_bestaetigt:true,wechsel_bestaetigt:true,idempotenz_schluessel:randomUUID()};
 check(!(await C.leseApiAuswahlSchalter(P)).aktiv,'core Auswahl: Standard AUS trotz alle');
 check(await error(()=>A.starteApiAuswahl(anfrage,USER))==='funktion_aus','Start AUS blockiert');
 for(const project of [P,C.HAUPTAGENT_PROJEKT]){
  for(const funktion of ['api_agenten_auswahl','api_agenten_lauf_intern','api_agenten'])
   await C.setzeProfilProduktSchalter({ebene:'projekt',project,funktion,aktiv:true,grund:'T202 explizit EIN'},{system:'user'});
 }
 await pool.query(`INSERT INTO model_registry(alias,full_id,provider,context_window,output_limit,corridor_min,corridor_max,pricing_input_usd_per_mtok,pricing_output_usd_per_mtok,pricing_cache_usd_per_mtok)
   VALUES('or-deepseek-chat','deepseek/deepseek-chat','openrouter-api',100000,1000,70,88,0.25,1,0.025)`);
 await C.setzeApiSchalter(USER,{aktiv:true,grund:'T202 API-Funktion Test'});
 check((await A.apiAuswahlStand(id,USER)).blocker.includes('budget_fehlt'),'Readiness Budget fehlt');
 check(await error(()=>A.starteApiAuswahl(anfrage,USER))==='budget_fehlt','Start ohne Budget blockiert');
 await C.setzeApiBudget(USER,{grenze_usd:0.1,zeitraum:'tag',erlaubte_modelle:['or-deepseek-chat'],grund:'T202 kleines privates Budget'});
 check(await error(()=>A.starteApiAuswahl(anfrage,USER))==='api_freigabe_fehlt','Start ohne eigene Freigabe blockiert');
 await C.setzeApiFreigabe(USER,{identity_id:id,modelle:['or-deepseek-chat'],grenze_usd:0.05,grund:'T202 explizite Freigabe'});
 check(await error(()=>A.starteApiAuswahl(anfrage,USER))==='api_zugang_fehlt','Start ohne OpenRouter-Key blockiert');
 process.env.SYNAPSE_OPENROUTER_API_KEY='T202-NUR-FAKE-KEY';
 check(!(await A.apiAnbieterStand())['anthropic-api'].vorhanden&&(await A.apiAnbieterStand())['openrouter-api'].vorhanden,'Anbieterstatus OpenRouter getrennt');
 check(await error(()=>A.starteApiAuswahl({...anfrage,kosten_bestaetigt:false},USER))==='kostenbestaetigung_fehlt','keine implizite Kostenbestaetigung');
 check(await error(()=>A.apiAuswahlStand(id,{art:'identity',identity_id:F.identity_id}))==='recht_fehlt','fremder Koordinator abgelehnt');
 check(await error(()=>A.apiAuswahlStand(id,{art:'identity',identity_id:id}))==='recht_fehlt','Arbeitsagent kann nicht verwalten');
 check((await A.apiAuswahlStand(id,{art:'identity',identity_id:K.identity_id})).identity.identity_id===id,'Projektkoordinator liest vorhandene Freigabe');
 const start=await A.starteApiAuswahl(anfrage,USER);
 check(start.identity_id===id&&(await C.leseApiLaufWahl(id)).phase==='aktiv','Start bestehende Identitaet ohne Container');
 const nochmal=await A.starteApiAuswahl(anfrage,USER);
 check(nochmal.idempotent===true,'Startretry mit identischer User-Anfrage ist idempotent');
 check(await error(()=>A.starteApiAuswahl({...anfrage,auftrag:'Anderer Auftrag bei gleichem Schluessel'},USER))==='idempotenz_konflikt','gleicher Schluessel fuer anderen Inhalt abgelehnt');
 check((await pool.query('SELECT count(*)::int n FROM api_agent_eingang WHERE identity_id=$1',[id])).rows[0].n===1,'Originalauftrag genau einmal');
 check((await pool.query('SELECT count(*)::int n FROM specialist_jobs')).rows[0].n===0,'kein Daemon-Spawn');
 check(await error(()=>C.enqueueSpecialistJob({project:P,action:'spawn',args:{name:W.agent_id,model:'haiku'}}))==='api_lauf_gewaehlt','CLI-Namensstart durch PG-Wahl gesperrt');
 check(await error(()=>C.enqueueSpecialistJob({project:P,action:'spawn_batch',args:{specialists:[{name:W.agent_id,model:'haiku'}]}}))==='api_lauf_gewaehlt','CLI-Batchstart gesperrt');
 const {LaufVerwaltung}=await import('../dist/services/api-agent-lauf.js');
 const v=new LaufVerwaltung({db:pool,liste:async()=>[],ausweis:async()=>W.token,
   aufruf:async()=>({content:[{type:'text',text:'T202 Anmeldung Testprofil'}]}),
   transport:async()=>({anbieter:'openrouter-api',antwort:{inhalt:[{typ:'text',text:'FAKE-T202-ANTWORT sichtbar'}],stop:'ende',stop_roh:null,
     nutzung:{input:10,output:4,cache_read:0,cache_creation:0},kosten_usd:0.001},kosten:{usd:0.001,usd_quelle:'antwort'},rest_usd:0.099,kontext_tokens:10})});
 await v.takt();await v.warteAufTurns();await v.beende();
 const sichtbar=await pool.query("SELECT text,meta->>'quelle' AS quelle FROM hauptagent_verlauf WHERE identity_id=$1 AND text LIKE 'FAKE-T202-ANTWORT%'",[id]);
 check(sichtbar.rows.length===1&&sichtbar.rows[0].quelle==='api','API-Worker-Antwort sichtbar im vorhandenen Chat, Herkunft API',sichtbar.rows);
 // P29-T6: der bestätigte API-Modellwechsel erhält Sitzung, Verlauf und ausstehende Aufträge.
 const zielmodell='or-t202-wechsel';
 await pool.query(`INSERT INTO model_registry(alias,full_id,provider,context_window,output_limit,corridor_min,corridor_max,pricing_input_usd_per_mtok,pricing_output_usd_per_mtok)
   VALUES($1,'fixture/wechsel','openrouter-api',100000,1000,70,88,0.25,1)`,[zielmodell]);
 await C.setzeApiBudget(USER,{grenze_usd:0.1,zeitraum:'tag',erlaubte_modelle:[anfrage.modell,zielmodell],grund:'P29-T6 Testbudget'});
 await C.setzeApiFreigabe(USER,{identity_id:id,modelle:[anfrage.modell,zielmodell],grenze_usd:0.05,grund:'P29-T6 beide Modelle freigegeben'});
 const arbeitsauftrag=await C.legeApiEingangAn({identity_id:id,text:'Bereits eingereihte Arbeit',quelle:'auftrag',absender:'user'});
 const laufstand=async()=> (await pool.query('SELECT modell,sitzung::text AS sitzung FROM api_agent_laeufe WHERE identity_id=$1',[id])).rows[0];
 const verlaufstand=async()=> (await pool.query('SELECT nr,inhalt FROM api_agent_verlauf WHERE identity_id=$1 AND sitzung=$2 ORDER BY nr',[id,start.lauf.sitzung])).rows;
 const vorWechsel=await laufstand(), verlaufVorWechsel=await verlaufstand();
 check(verlaufVorWechsel.length>0,'P29-T6 Sitzung enthält den bisherigen Turn');
 const waehle={...anfrage,modell:zielmodell,idempotenz_schluessel:randomUUID()};
 const umstellen=()=>A.starteApiAuswahl(waehle,USER,{aktivenLaufErhalten:true});
 await pool.query("UPDATE api_agent_laeufe SET lease_token=gen_random_uuid(),lease_bis=NOW()+interval '1 minute' WHERE identity_id=$1",[id]);
 check(await error(umstellen)==='lauf_turn_aktiv','P29-T6 aktive Lease blockiert den Modellwechsel');
 assert.deepEqual(await laufstand(),vorWechsel);
 await pool.query('UPDATE api_agent_laeufe SET lease_token=NULL,lease_bis=NULL WHERE identity_id=$1',[id]);
 const umgestellt=await umstellen();
 check(umgestellt.identity_id===id&&umgestellt.lauf.sitzung===vorWechsel.sitzung&&(await laufstand()).modell===zielmodell,
   'P29-T6 Modellwechsel auf derselben Identität und Sitzung');
 assert.deepEqual(await verlaufstand(),verlaufVorWechsel);
 const eingang=await pool.query('SELECT erledigt_am FROM api_agent_eingang WHERE id=$1 AND identity_id=$2',[arbeitsauftrag.id,id]);
 check(eingang.rows.length===1&&eingang.rows[0].erledigt_am===null,'P29-T6 offener Auftrag bleibt erhalten');
 check((await umstellen()).idempotent===true,'P29-T6 dieselbe Bestätigung wechselt nur einmal');
 const wechselzeilen=await pool.query("SELECT id FROM hauptagent_verlauf WHERE identity_id=$1 AND weg='wechsel' AND modell=$2",[id,zielmodell]);
 check(wechselzeilen.rows.length===1,'P29-T6 genau ein Chat-Hinweis zum Modellwechsel');
 check(await error(()=>A.wechsleApiAuswahlFuerRouter({identity_id:id,anlass:'ablehnung',
   von:{modell:zielmodell,anbieter:'openrouter-api'},nach:{modell:anfrage.modell,anbieter:'openrouter-api'}},USER))==='router_anlass_ungueltig',
   'P29-T6 Ablehnung ist kein Router-Anlass');
 await A.starteApiAuswahl({...anfrage,idempotenz_schluessel:randomUUID()},USER,{aktivenLaufErhalten:true});
 await C.setzeApiBudget(USER,{grenze_usd:0.1,zeitraum:'tag',erlaubte_modelle:[anfrage.modell],grund:'T202 kleines privates Budget'});
 await C.setzeApiFreigabe(USER,{identity_id:id,modelle:[anfrage.modell],grenze_usd:0.05,grund:'T202 explizite Freigabe'});
 await C.legeApiEingangAn({identity_id:id,text:'Offener Auftrag fuer Wechselprobe',quelle:'auftrag',absender:'user'});
 await pool.query("UPDATE api_agent_laeufe SET lease_token=gen_random_uuid(),lease_bis=NOW()+interval '1 minute' WHERE identity_id=$1",[id]);
 check(await error(()=>A.beendeApiAuswahl(id,'T202 User wechselt auf CLI',USER))==='lauf_turn_aktiv','CLI-Wechsel wartet auf Turn');
 check((await pool.query('SELECT status FROM api_agent_laeufe WHERE identity_id=$1',[id])).rows[0].status==='gestoppt','Stop trotz Blocker COMMIT statt Rollback');
 await pool.query("UPDATE api_agent_laeufe SET lease_token=NULL,lease_bis=NULL WHERE identity_id=$1",[id]);
 check(await error(()=>A.beendeApiAuswahl(id,'T202 User wechselt auf CLI',USER))==='api_eingaenge_offen','Offene Auftraege bleiben erhalten');
 await pool.query('UPDATE api_agent_eingang SET erledigt_am=NOW() WHERE identity_id=$1',[id]);
 await A.beendeApiAuswahl(id,'T202 User wechselt auf CLI',USER);
 check(await C.leseApiLaufWahl(id)===null,'CLI-Wahl nach abgeschlossenem API-Lauf freigegeben');
 check(await C.stelleApiLaufZu(P,{identity_id:id},'Neue CLI-Nachricht','inbox','user')===false,'Nach CLI-Wahl keine doppelte Zustellung in den alten API-Lauf');
 // P29-T7: eine Budgetablehnung erhält die Laufwahl, Sitzung und offenen Aufträge.
 const budgetStart=await A.starteApiAuswahl({...anfrage,idempotenz_schluessel:randomUUID()},USER);
 const f=new LaufVerwaltung({db:pool,liste:async()=>[],ausweis:async()=>W.token,
   aufruf:async()=>({content:[{type:'text',text:'T202 Profil bei Budgetpause'}]}),
   transport:async()=>{throw Object.assign(Error('Budget erschöpft'),{code:'budget_erschoepft'});}});
 await f.takt();await f.warteAufTurns();await f.beende();
 const budgetLauf=(await pool.query('SELECT status,letzter_fehler,lease_token,sitzung::text AS sitzung FROM api_agent_laeufe WHERE identity_id=$1',[id])).rows[0];
 check(budgetLauf.status==='pausiert'&&budgetLauf.letzter_fehler==='budget_erschoepft'&&budgetLauf.lease_token===null&&budgetLauf.sitzung===budgetStart.lauf.sitzung,
   'P29-T7 Budgetpause erhält Sitzung und gibt die Lease frei',budgetLauf);
 check((await C.leseApiLaufWahl(id)).modell===anfrage.modell,'P29-T7 API-Wahl bleibt aktiv');
 check((await pool.query('SELECT erledigt_am FROM api_agent_eingang WHERE id=$1',[budgetStart.eingang.id])).rows[0].erledigt_am===null,
   'P29-T7 nicht begonnener Auftrag bleibt offen');
 check((await pool.query("SELECT 1 FROM specialist_jobs WHERE target_identity_id=$1 AND action='spawn'",[id])).rows.length===0,
   'P29-T7 kein CLI-Ersatzstart');
 // P35-T36 (#48059/#48061): Abo-Limit wechselt wirklich über die bestehende Auswahl, Kontext bleibt beim CLI.
 const aboname='t202-abo', abo=await vor(aboname,'spezialist');
 const freigabe=await C.setzeApiFreigabe(USER,{identity_id:abo.identity_id,modelle:[anfrage.modell],grenze_usd:0.05,grund:'P35-T36 explizite API-Freigabe'});
 check(freigabe.rolle==='spezialist'&&freigabe.aktiv,'P35-T36 (#48141): explizite API-Freigabe für Container-Spezialisten',freigabe);
 await C.setzeProfilProduktSchalter({ebene:'projekt',project:P,funktion:'abo_limit_api_wechsel',aktiv:true,grund:'P35-T36 Testschalter'},{system:'user'});
 check((await C.fuehreRuntimeUeberwachungAdminAus('runtime_ueberwachung',{project:P,ueberwachung_modus:'abo_api_setzen',
   abo_api_modell:anfrage.modell,grund:'P35-T36 bestätigter Testalias'},USER)).success,'P35-T36 Projektalias wird gesetzt');
 await pool.query("UPDATE agent_identitaeten SET start_ort='container', start_ziel='claude' WHERE id=$1",[abo.identity_id]);
 await pool.query(`INSERT INTO agent_identitaet_wrapper_status(identity_id,project,agent_name,status,provider,model,last_activity)
   VALUES($1,$2,$3,'idle','antigravity','antigravity',NOW())`,[abo.identity_id,P,aboname]);
 await pool.query("INSERT INTO specialist_jobs(project,action,args,target_identity_id,status) VALUES($1,'spawn',$2,$3,'done')",
   [P,JSON.stringify({name:aboname,model:'antigravity',cli_id:'agy',target_runtime:'claude',expertise:'Test',task:'Testauftrag'}),abo.identity_id]);

 const {agyAboLimitReset}=await import('../../agents/dist/abo-limit.js');
 const contextReset=agyAboLimitReset('Context window is full.');
 if (contextReset) await C.meldeAgentAboLimit({identity_id:abo.identity_id,project:P,agent:aboname,runtime:'agy',status:'rejected',resets_at:contextReset});
 await A.fuehreAboApiWechselTakt();
 check(await C.leseApiLaufWahl(abo.identity_id)===null,'P35-T36 (User #48061): voller Kontext löst keinen Wechsel aus');
 const aboReset=agyAboLimitReset('⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h7m30s.');
 const gemeldet=await C.meldeAgentAboLimit({identity_id:abo.identity_id,project:P,agent:aboname,runtime:'agy',status:'rejected',resets_at:aboReset});
 check(gemeldet.limit===true&&!!gemeldet.resets_at,'P35-T36 (agy Originalwortlaut): Reset ist gespeichert',gemeldet);
 let stoppFehler=null;
 const fakeDaemon=setInterval(async ()=>{
  try {
   const jobs=await pool.query(`UPDATE specialist_jobs SET status='running' WHERE action='stop' AND status='pending'
     AND project=$1 AND target_identity_id=$2 RETURNING id`,[P,abo.identity_id]);
   assert.ok(jobs.rows.length<=1, 'P35-T36 höchstens ein Stop-Job für dieselbe Identität');
   const j=jobs.rows[0];
   if(j){
    await pool.query("UPDATE agent_identitaet_wrapper_status SET status='stopped' WHERE identity_id=$1",[abo.identity_id]);
    await C.completeSpecialistJob(j.id,{status:'done',result:{success:true}});
   }
  } catch(e) { stoppFehler=e; }
 },50);
 try{await A.fuehreAboApiWechselTakt();}finally{clearInterval(fakeDaemon);}
 if(stoppFehler)throw stoppFehler;
 const aboWahl=await C.leseApiLaufWahl(abo.identity_id);
 check((await A.apiAuswahlStand(abo.identity_id,USER)).identity.rolle==='spezialist','P35-T36 (#48141): API-Laufwahl erkennt den Spezialisten');
 check(aboWahl?.wer===C.ABO_API_WECHSEL_AKTEUR&&aboWahl?.phase==='aktiv','P35-T36 (User #48059): Abo-Limit wechselt über Stop zur freigegebenen API-Wahl',aboWahl);
 await pool.query("UPDATE agent_identitaeten SET startrezept=jsonb_set(startrezept,'{abo_limit,reset_ms}',to_jsonb($2::bigint)) WHERE id=$1",[abo.identity_id,Date.now()-1]);
 await A.fuehreAboApiWechselTakt();
 const wieder=await pool.query("SELECT args FROM specialist_jobs WHERE target_identity_id=$1 AND args ? 'abo_rueckkehr'",[abo.identity_id]);
 check(wieder.rows.length===1&&wieder.rows[0].args.model==='antigravity'&&wieder.rows[0].args.target_runtime==='claude',
   'P35-T36 (User #48059): Reset reiht ursprünglichen agy-Lauf ein',wieder.rows);
 // P35-T45 (Auftrag #48342 / Tests a,d,e,f,g,h): gemeinsamer CLI-Container und kontrollierter Modellpool ohne externe Aufrufe.
 check(!(await C.leseAboKette(P)).aktiv,'P35-T45 #48342 Abo-Kette bleibt trotz global alle standardmäßig AUS');
 await C.setzeProfilProduktSchalter({ebene:'projekt',project:P,funktion:'abo_kette',aktiv:true,grund:'P35-T45 Testschalter'},{system:'user'});
 const reihenfolge=await C.fuehreRuntimeUeberwachungAdminAus('runtime_ueberwachung',{project:P,ueberwachung_modus:'abo_api_setzen',
  abo_cli_reihenfolge:['codex','claude'],grund:'P35-T45 ausdrückliche CLI-Reihenfolge'},USER);
 check(reihenfolge.abo_kette?.reihenfolge?.join(',')==='codex,claude' && reihenfolge.abo_api?.modell===anfrage.modell,
  'P35-T45 #48342 PG-Reihenfolge lässt bestätigten T36-Alias bestehen',reihenfolge.abo_kette);
 await pool.query(`INSERT INTO agent_runtime_instances(runtime,driver,role,root_path,image,container_name,model)
  VALUES('claude','claude','main','/projects','fixture-image',$1,'sonnet'),
   ('codex','codex','main','/projects','fixture-image',$1,'codex') ON CONFLICT(runtime) DO NOTHING`,[C.CLI_CONTAINER_STANDARD]);
 await pool.query(await readFile(new URL('../../core/src/db/schema-sql/190_venice.sql',import.meta.url),'utf8'));

 let codexLogin=true, folgePid=6400;
 const cliDienste={
  status:async rt=>({container:{id:'fixture-gemeinsam',name:C.CLI_CONTAINER_STANDARD,status:'running'},
   installed:true,authentication:{status:rt==='codex'&&!codexLogin?'not_authenticated':'authenticated'}}),
  modell:async rt=>rt==='claude'?'sonnet':'codex',
 };
 const startAbo=async name=>{
  const a=await vor(name,'spezialist');
  const pid=folgePid++;
  await pool.query("UPDATE agent_identitaeten SET start_ort='container', start_ziel='claude' WHERE id=$1",[a.identity_id]);
  await pool.query(`INSERT INTO agent_identitaet_wrapper_status(identity_id,project,agent_name,status,provider,model,last_activity,wrapper_pid)
   VALUES($1,$2,$3,'idle','anthropic','sonnet',NOW(),$4)`,[a.identity_id,P,name,pid]);
  await pool.query("INSERT INTO specialist_jobs(project,action,args,target_identity_id,status,result) VALUES($1,'spawn',$2,$3,'done',$4)",
   [P,{name,model:'sonnet',target_runtime:'claude',expertise:'T45',task:'Fixture P35-T45'},a.identity_id,{success:true,specialist:{wrapperPid:pid}}]);
  return {...a,name};
 };
 const signal=async(a,runtime,ende)=>C.meldeAgentAboLimit({identity_id:a.identity_id,project:P,agent:a.name,
   runtime,status:'rejected',resets_at:new Date(ende).toISOString()});
 const standAbo=async a=>(await pool.query("SELECT startrezept FROM agent_identitaeten WHERE id=$1",[a.identity_id])).rows[0].startrezept;
 const setzeReset=async (a,feld)=>pool.query(`UPDATE agent_identitaeten SET startrezept=jsonb_set(startrezept,$2::text[],to_jsonb($3::bigint))
   WHERE id=$1`,[a.identity_id,feld,Date.now()-1]);
 const taktMitDaemon=async a=>{
  let fehler, tick=null;
  const bearbeite=async()=>{
   try {
    const j=(await pool.query(`UPDATE specialist_jobs SET status='running' WHERE action IN ('stop','spawn') AND status='pending'
     AND project=$1 AND target_identity_id=$2 RETURNING id,action,args`,[P,a.identity_id])).rows[0];
    if(!j)return;
    const pid=folgePid++;
    if(j.action==='stop') await pool.query("UPDATE agent_identitaet_wrapper_status SET status='stopped' WHERE identity_id=$1",[a.identity_id]);
    else {
     const provider=j.args.target_runtime==='codex'?'openai':'anthropic';
     await pool.query("UPDATE agent_identitaeten SET start_ziel=$2 WHERE id=$1",[a.identity_id,j.args.target_runtime]);
     await pool.query("UPDATE agent_identitaet_wrapper_status SET status='idle',wrapper_pid=$2,provider=$3,model=$4 WHERE identity_id=$1",
      [a.identity_id,pid,provider,j.args.model]);
    }
    await C.completeSpecialistJob(j.id,{status:'done',result:{success:true,...(j.action==='spawn'?{specialist:{wrapperPid:pid}}:{})}});
   } catch(e){fehler=e;}
  };
  const id=setInterval(()=>{if(!tick)tick=bearbeite().finally(()=>{tick=null;});},30);
  try{await A.fuehreAboApiWechselTakt(cliDienste);}finally{clearInterval(id);await tick;}
  if(fehler)throw fehler;
 };
 const alt=await startAbo('t45-cli');
 if(contextReset)await signal(alt,'claude',contextReset);
 await A.fuehreAboApiWechselTakt(cliDienste);
 check(!(await standAbo(alt)).abo_kette,'P35-T45 #48342 (g) voller Kontext ohne Abo-Wechsel');
 const ende=Date.now()+45*60_000;
 await signal(alt,'claude',ende);
 await taktMitDaemon(alt);
 let t45=await standAbo(alt);
 check(t45.abo_kette?.ziel?.runtime==='codex' && !t45.api_lauf_wahl && t45.abo_kette?.ursprung?.modell==='sonnet',
  'P35-T45 #48342 (a) gleiches Konto und gleiche Identität von Claude zu angemeldetem Codex',t45.abo_kette_debug);
 await setzeReset(alt,['abo_kette','ursprung','reset_ms']);
 await setzeReset(alt,['abo_limit','reset_ms']);
 await pool.query("UPDATE agent_identitaeten SET startrezept=jsonb_set(startrezept,'{abo_kette,limits,anthropic}',to_jsonb($2::bigint)) WHERE id=$1",
  [alt.identity_id,Date.now()-1]);
 await taktMitDaemon(alt);
 t45=await standAbo(alt);
 check(!t45.abo_kette && t45.abo_kette_debug?.grund==='abo_reset_rueckkehr',
  'P35-T45 #48342 (f) bestätigte Rückkehr zum originalen CLI-Startrezept',t45.abo_kette_debug);
 
 const blockNetz=globalThis.fetch;
 const abgerufen=[];
 const nullRef='openrouter/fixture/zero:free';
 const freieEnv=Object.entries(process.env).filter(([k])=>k.startsWith('FREEPOOL_'));
 for(const [k] of freieEnv)delete process.env[k];
 process.env.FREEPOOL_OPENROUTER_API_KEY='fixture-ohne-echten-schluessel';
 const option=(id,context_length,pricing)=>({id,context_length,pricing,supported_parameters:['tools']});
 const modelle=[
  option('fixture/unbekannt:free',900000,{}),
  option('fixture/fehler:free',800000,{prompt:'0',completion:'0',request:'0'}),
  option('fixture/zero:free',700000,{prompt:'0',completion:'0',request:'0'}),
 ];
 globalThis.fetch=async (eingang,init)=>{
  const u=new URL(String(eingang));
  if(u.hostname==='models.dev')return Response.json({});
  if(u.hostname==='opencode.ai'&&u.pathname.endsWith('/models'))return Response.json({data:[]});
  if(u.hostname!=='openrouter.ai')return blockNetz(eingang,init);
  if(u.pathname.endsWith('/models'))return Response.json({data:modelle});
  assert.ok(u.pathname.endsWith('/chat/completions'),'P35-T45 ausschließlich Modellfixture');
  const a=JSON.parse(init.body);abgerufen.push(a);
  if(a.model==='fixture/fehler:free')return Response.json({error:{code:'FreeTierError'}});
  return Response.json({model:a.model,usage:{cost:0,prompt_tokens:1,completion_tokens:1},
    choices:[{finish_reason:'stop',message:{role:'assistant',content:'Fixture'}}]});
 };
 C.registriereFreeAusfuehrer({abo:A.uebernehmeKostenlosenAboLauf,verfuegbar:async()=>({ja:false}),uebernehme:async()=>({}),
  beende:async()=>{}});
 try{
  const frei=await startAbo('t45-free');
  await pool.query(`INSERT INTO runtime_ueberwachung_stand(runtime,kontingent_bis) VALUES('codex',$1)
   ON CONFLICT(runtime) DO UPDATE SET kontingent_bis=EXCLUDED.kontingent_bis`,[new Date(ende)]);
  await signal(frei,'claude',ende);
  await taktMitDaemon(frei);
  const wahl=await C.leseApiLaufWahl(frei.identity_id);
  check(wahl?.anbieter==='free-pool'&&wahl.modell===nullRef,'P35-T45 #48342 (d) beide Abos im Limit, Modellprobe mit Nullkosten',wahl);
  check(abgerufen.some(a=>a.model==='fixture/fehler:free')&&!abgerufen.some(a=>a.model==='fixture/unbekannt:free'),
   'P35-T45 #48242 (e) FreeTierError übersprungen, fehlender Preis bleibt ohne Request',abgerufen.map(a=>a.model));
  check((await standAbo(frei)).abo_kette_debug?.kandidaten?.some(k=>k.runtime==='codex'&&k.zustand==='abo_limit'),
   'P35-T45 #48342 (d) Debug weist gültiges CLI-Limit aus');
  const T=await import('../dist/services/api-agent-transport.js');
  const freeAntwort=await T.rufeKostenlosenAboTransport({kontext:{identity_id:frei.identity_id,project:P,agent_id:frei.name,zugang:'agent'},
   modell:nullRef,max_tokens:20,verlauf:[{rolle:'user',inhalt:[{typ:'text',text:'Test'}]}]});
  check(freeAntwort.kosten.usd===0&&freeAntwort.anbieter==='free-pool','P35-T45 Produktions-Transport bleibt auf exaktem Nullkostenmodell',freeAntwort.kosten);
  const buchung=(await pool.query('SELECT modell,usd::float8,input_tokens::int,output_tokens::int FROM agent_verbrauch WHERE identity_id=$1 AND runtime=$2',
   [frei.identity_id,'free-pool'])).rows;
  assert.deepEqual(buchung,[{modell:nullRef,usd:0,input_tokens:1,output_tokens:1}]);
  const kosten=await C.apiKostenUebersicht();
  check(kosten.je_modell.some(m=>m.modell===nullRef&&m.aufrufe===1&&m.usd===0), 'P29-T7 Free-Pool-Nullkosten erscheinen in der Kostenübersicht');
  await C.setzeProfilProduktSchalter({ebene:'projekt',project:P,funktion:'api_agenten_lauf_intern',aktiv:false,grund:'P35-T45 kostenloser Lauf getrennt'}, {system:'user'});
  try {
   check(await C.stelleApiLaufZu(P,'identity:'+frei.identity_id,'P35-T45 echte PN im Fixture','chat','t202-koord'),
    'P35-T45 #48342 Free-Agent erhält PN über die vorhandene Identitätszustellung bei T36-Laufschalter AUS');
   await pool.query('UPDATE api_agent_eingang SET faellig_ab=NOW() WHERE identity_id=$1',[frei.identity_id]);
   const worker=new LaufVerwaltung({db:pool,liste:async()=>[],ausweis:async()=>frei.token,
    aufruf:async()=>({content:[{type:'text',text:'P35-T45 Free Agent Fixture'}]})});
   try{
    check((await worker.takt()).gestartet.includes(frei.identity_id),
     'P35-T45 #48342 identitätsgebundene Laufverwaltung startet Free-Turn mit gesondertem Schalter');
    await worker.warteAufTurns();
   } finally {await worker.beende();}
   const offen=(await pool.query('SELECT 1 FROM api_agent_eingang WHERE identity_id=$1 AND erledigt_am IS NULL',[frei.identity_id])).rows;
   check(offen.length===0,'P35-T45 #48342 geprüfter Free-Transport verarbeitet neue und bestehende Eingänge',offen.length);
  } finally {await C.setzeProfilProduktSchalter({ebene:'projekt',project:P,funktion:'api_agenten_lauf_intern',aktiv:true,grund:'P35-T45 T36-Fixture wieder aktiv'}, {system:'user'});}
  await setzeReset(frei,['abo_kette','ursprung','reset_ms']);
  await taktMitDaemon(frei);
  check((await pool.query("SELECT args FROM specialist_jobs WHERE target_identity_id=$1 AND args ? 'abo_rueckkehr'",[frei.identity_id])).rows[0]?.args?.model==='sonnet',
   'P35-T45 #48342 (f) API-Free-Phase reiht nach ursprünglichem Reset exaktes CLI-Modell ein');
  await taktMitDaemon(frei);
  await A.fuehreAboApiWechselTakt(cliDienste);
  
  C.uebernimmFreigabe(nullRef,false);
  codexLogin=false;
  await pool.query("UPDATE runtime_ueberwachung_stand SET kontingent_bis=NULL WHERE runtime='codex'");
  const bezahlt=await startAbo('t45-bezahlt');
  await C.setzeApiFreigabe(USER,{identity_id:bezahlt.identity_id,modelle:[anfrage.modell],grenze_usd:0.05,grund:'P35-T45 bestätigter T36-Fallback'});
  await signal(bezahlt,'claude',ende);
  await taktMitDaemon(bezahlt);
  const bWahl=await C.leseApiLaufWahl(bezahlt.identity_id);
  const bStand=await standAbo(bezahlt);
  check(bStand.abo_kette_debug?.kandidaten?.some(k=>k.runtime==='codex'&&k.zustand==='nicht_angemeldet'),
   'P35-T45 #48342 (h) CLI ohne Login wird übersprungen',bStand.abo_kette_debug);
  check(bWahl?.anbieter==='openrouter-api'&&bWahl.modell===anfrage.modell,
   'P35-T45 #48242 (e) ohne belegtes Free-Modell nur ausdrücklich autorisierter T36-API-Fallback',bWahl);
 } finally {
  C.uebernimmFreigabe(nullRef,null);
  C.registriereFreeAusfuehrer(null);
  delete process.env.FREEPOOL_OPENROUTER_API_KEY;
  for(const [k,v] of freieEnv)process.env[k]=v;
  globalThis.fetch=blockNetz;
 }
 // Main startet als API ohne konfigurierte/angemeldete CLI; Budget bleibt unveraendert.
 const main=await A.starteApiAuswahl({...anfrage,identity_id:'main',idempotenz_schluessel:randomUUID()},USER);
 check(main.identity_id!==id,'Main eigene bestehende/angelegte Identitaet');
 const {AgentRuntimeManager}=await import('../dist/services/agent-runtime/manager.js');
 manager=new AgentRuntimeManager();
 const status=await manager.mainAssignment();
 check(status.runtime===null&&status.status===null&&status.api_lauf.wahl.modell==='or-deepseek-chat','Main Status API, kein fingierter Container');
 const session=await manager.createMainSession();
 check(session.identityId===main.identity_id&&session.context.laufart==='api'&&session.runtimeSessionId===null,'Main Session ohne CLI-Readiness');
 const b=await C.leseApiBudget();check(b.grenze_usd===0.1&&b.gebucht_usd===0,'Start aendert Budget nicht und bucht nichts');
 // HTTP-Vertrag ohne Umgehung des Fachdienstes; Akteur kommt injiziert vom authentifizierenden Parent-Guard.
 const reqApi=createRequire(new URL('../package.json',import.meta.url)),Fastify=reqApi('fastify'),app=Fastify({logger:false});
 try{
   const {agentApiRoutes}=await import('../dist/routes/agent-api.js');
   await app.register(async f=>agentApiRoutes(f,async()=>USER));
   const get=await app.inject({method:'GET',url:'/api/main-agent/api/laeufe/auswahl?identity_id='+id});
   check(get.statusCode===200&&get.json().identity.identity_id===id,'GET Auswahl REST bindet Zielidentitaet');
   await pool.query(await readFile(new URL('../../core/src/db/schema-sql/208_agenten_start.sql',import.meta.url),'utf8'));
   const post=(payload,token='fixture-main-bearer')=>app.inject({method:'POST',url:'/api/main-agent/api/laeufe/starten',
     headers:{authorization:'Bearer '+token},payload});
   const vor={identity_id:main.identity_id,modell:anfrage.modell,auftrag:anfrage.auftrag};
   const ohneArt=await post(vor);
   check(ohneArt.json().error.code==='startart_erforderlich','REST Start ohne Startart verweigert',ohneArt.json());
   const vorschau=await post({...vor,startart:'api_agent'});
   const idVorschau=vorschau.json().bestaetigung_id;
   check(vorschau.statusCode===200&&vorschau.json().gestartet===false&&!!idVorschau,'REST Start liefert nur Vorschau',vorschau.json());
   const bestaetigung={action:'bestaetigen',id:idVorschau,grund:'P30-T25 geprüfter API-Wechsel'};
   check((await post({...bestaetigung,modell:'fremd'})).json().error.code==='bestaetigung_enthaelt_startdaten','Bestätigung kann Ziel nicht ändern');
   check((await post(bestaetigung,'fremder-fixture-bearer')).statusCode===409,'Fremde Bestätigung wird verweigert');
   await pool.query("UPDATE agenten_start_bestaetigungen SET gueltig_bis=NOW()-interval '1 second' WHERE id=$1",[idVorschau]);
   check((await post(bestaetigung)).statusCode===409,'Abgelaufene Bestätigung wird verweigert');
 }finally{await app.close();}
 // Main-Session -> echter REST-SSE-Vertrag -> existierender apiLaufMainTurn, ohne CLI-Anmeldung/Container.
 process.env.SYNAPSE_AUTH_DISABLED='1';process.env.DOCKER_SOCKET='/nicht/vorhanden/docker.sock';
 const LM=await import('../dist/services/api-agent-lauf.js');
 mainWorker=LM.starteApiAgentLauf({db:pool,liste:async()=>[],ausweis:async()=>W.token,
   aufruf:async()=>({content:[{type:'text',text:'T202 Main-Test Anmeldung'}]}),
   transport:async()=>({anbieter:'openrouter-api',antwort:{inhalt:[{typ:'text',text:'MAIN-API-T202-ANTWORT'}],stop:'ende',stop_roh:null,
    nutzung:{input:20,output:5,cache_read:0,cache_creation:0},kosten_usd:0.001},kosten:{usd:0.001,usd_quelle:'antwort'},rest_usd:0.099,kontext_tokens:20})});
 await mainWorker.takt();await mainWorker.warteAufTurns();
 const RM=await import('../dist/routes/agent-runtimes.js'),mainApp=Fastify({logger:false});
 try{
   await mainApp.register(RM.agentRuntimeRoutes);
   const sitzung=await mainApp.inject({method:'POST',url:'/api/main-agent/sessions',payload:{}});
   check(sitzung.statusCode===200,'Main REST Session ohne CLI',sitzung.json());
   const turn=await mainApp.inject({method:'POST',url:'/api/main-agent/sessions/'+sitzung.json().session.id+'/messages',payload:{message:'Hallo Main per API'}});
   check(turn.statusCode===200&&turn.body.includes('MAIN-API-T202-ANTWORT')&&turn.body.includes('api_lauf')&&turn.body.includes('event: done'),'Main REST-Nachricht ueber API-SSE beantwortet',turn.body.slice(-600));
   const buchungen=(await pool.query('SELECT count(*)::int n FROM agent_verbrauch WHERE identity_id=$1',[main.identity_id])).rows[0].n;
   check(buchungen===0,'Main-Route bucht Fake-API-Usage nicht nochmals als Abo-Verbrauch',buchungen);
 }finally{await mainApp.close();await mainWorker.beende();}
 check(netz===0,'keine Netzwerk-/Modellaufrufe',netz);
 // P29-T2: seit P22-T281 sitzt die Laufwahl im Modell-Chip (ApiAgentLaufwahl.tsx zeigt nur noch laufende Agenten); die Texte zu
 // Freigabe und Budget stehen in api-laufwahl-logik.ts. Geprueft bleibt: ausdruecklicher Kostenknopf und Weg zur Einstellung.
 const komponente=f=>readFile(new URL('../../web-ui/src/components/'+f,import.meta.url),'utf8');
 const chip=await komponente('HauptagentModellChip.tsx'),logik=await komponente('api-laufwahl-logik.ts');
 check(chip.includes('kostenpflichtig starten')&&chip.includes("laufstartMitBestaetigung(API_BASIS + '/starten', { startart:'api_agent'")&&logik.includes('Einstellungen › API-Agenten')&&logik.includes('api_freigabe_fehlt'),'UI explizite Kostenwahl und Budget-Hinweis');
 console.log('P22-T202 '+checks+' Prüfungen grün; network='+netz);
 if(process.argv.includes('--browser')){manager.shutdown();const {pruefeLaufwahlBrowser}=await import('./api-agent-auswahl-browser-helfer.mjs');await pruefeLaufwahlBrowser({C,pool,W,K,P,fetcher:echtesFetch});}
}finally{
 await mainWorker?.beende();manager?.shutdown();if(pool)await pool.end();
 await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await admin.end();
}
// P29-T2: nach gruenem Lauf und Aufraeumen beendete sich der Prozess nicht (Timer im Testprozess offen). Nur bei Erfolg erreicht,
// Fehler werfen oben. Die Ursache des offenen Timers ist nicht untersucht.
process.exit(0);
