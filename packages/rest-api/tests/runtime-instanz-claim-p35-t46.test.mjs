import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { bewerteTestDbUrl } from '../../../scripts/lib/test-db-schutz.mjs';
import { klonePublicTabellen, privaterSuchpfad, seedeAuthAccounts } from '../../../scripts/lib/test-schema-klon.mjs';

test('P35-T46: nur konkrete Runtime-Instanz mit aktueller Generation und Konto- plus Knoten-Freigabe claimen', async () => {
  const sicher = bewerteTestDbUrl(process.env.DATABASE_URL);
  assert.ok(sicher.ok, sicher.grund);
  const original = new URL(process.env.DATABASE_URL);
  const schema = 'p35t46_claim_' + randomUUID().replaceAll('-', '');
  const {Pool} = createRequire(new URL('../../core/package.json', import.meta.url))('pg');
  const admin = new Pool({connectionString: original.href});
  let pool;
  let closePool;
  let api;
  let basis;
  const kinder = new Set();
  try {
    await klonePublicTabellen(admin,schema);
    process.env.DATABASE_URL = privaterSuchpfad(original,schema).href;
    delete process.env.SYNAPSE_DATABASE_URL;
    const c = await import('@synapse/core');
    closePool = c.closePool;
    const {RUNTIME_INSTANZ_SCHEMA_SQL} = await import('../../core/dist/db/runtime-instanz-schema.js');
    const {RUNTIME_INSTANZ_CLAIM_SCHEMA_SQL} = await import('../../core/dist/db/runtime-instanz-claim-schema.js');
    const {RUNTIME_KNOTEN_HOOKS, autorisiereRuntimeJob} = await import('../dist/services/runtime-knoten-vermittler.js');
    const {fuehreOpAus} = await import('../../compute-node-agent/dist/runtimeknoten.js');
    pool = c.getPool();
    await seedeAuthAccounts(pool,c.AUTH_ACCOUNT_SCHEMA_SQL);
    await pool.query(RUNTIME_INSTANZ_SCHEMA_SQL);
    const sql = await readFile(new URL('../../core/src/db/schema-sql/214_runtime_instanz_claim.sql', import.meta.url),'utf8');
    assert.equal(RUNTIME_INSTANZ_CLAIM_SCHEMA_SQL.trim(),sql.trim());
    await pool.query(sql);
    await pool.query(sql);
    const daemonSql = await readFile(new URL('../../core/src/db/schema-sql/215_runtime_instanz_daemon.sql', import.meta.url),'utf8');
    const {RUNTIME_INSTANZ_DAEMON_SCHEMA_SQL,RUNTIME_INSTANZ_DAEMON_HEARTBEAT_SCHEMA_SQL} =
      await import('../../core/dist/db/runtime-instanz-daemon-schema.js');
    assert.equal(RUNTIME_INSTANZ_DAEMON_SCHEMA_SQL.trim(),daemonSql.trim());
    await pool.query(daemonSql);
    await pool.query(daemonSql);
    const heartbeatSql = await readFile(new URL('../../core/src/db/schema-sql/218_runtime_instanz_daemon_heartbeat.sql',import.meta.url),'utf8');
    assert.equal(RUNTIME_INSTANZ_DAEMON_HEARTBEAT_SCHEMA_SQL.trim(),heartbeatSql.trim());
    await pool.query(heartbeatSql);
    await pool.query(heartbeatSql);
    for (const migration of ['207_cli_sitzungen.sql','209_desktop_cli_start.sql','211_desktop_konto.sql']) {
      await pool.query(await readFile(new URL('../../core/src/db/schema-sql/' + migration,import.meta.url),'utf8'));
    }
    const shareSql = await readFile(new URL('../../core/src/db/schema-sql/216_runtime_instanz_share.sql', import.meta.url),'utf8');
    const {RUNTIME_INSTANZ_SHARE_SCHEMA_SQL} = await import('../../core/dist/db/runtime-instanz-share-schema.js');
    assert.equal(RUNTIME_INSTANZ_SHARE_SCHEMA_SQL.trim(),shareSql.trim());
    await pool.query(shareSql);
    await pool.query(shareSql);
    const provisionSql=await readFile(new URL('../../core/src/db/schema-sql/217_runtime_instanz_provision.sql',import.meta.url),'utf8');
    await pool.query(provisionSql);
    await pool.query(provisionSql);
    const owner = c.BESTANDS_ACCOUNT_ID, guest = randomUUID();
    await pool.query("INSERT INTO auth_accounts(id,name,rolle) VALUES ($1,'Testgast','account_nutzer')",[guest]);
    for (const funktion of ['runtime_knoten','runtime_container_instanzen']) {
      await c.setzeProfilProduktSchalter({ebene:'global',funktion,aktiv:true,grund:'Fixture T46'},{system:'user'});
    }
    const nodeA = {nodeId:'t46-a',bootGeneration:randomUUID(),authHash:'a'.repeat(64)};
    const nodeB = {nodeId:'t46-b',bootGeneration:randomUUID(),authHash:'b'.repeat(64)};
    const name = 'synapse-runtime-cli', realId = 'c'.repeat(64);
    const caps = id => JSON.stringify([{id:'agent_runtime',profileRef:{id:'knoten'},parameters:{
      container:{vorhanden:true,name,id,runtime:'cli',running:true},
    }}]);
    for (const [knoten,konto,dockerId] of [[nodeA,owner,realId],[nodeB,guest,'d'.repeat(64)]]) {
      await pool.query(`INSERT INTO auth_tokens(token_hash,kind,scope,account_id) VALUES ($1,'service',$2,$3)`,
        [knoten.authHash,'compute-node:'+knoten.nodeId,konto]);
      await pool.query(`INSERT INTO embedding_knoten(node_id,boot_id,service_token_hash,status,letzter_kontakt,capabilities,host,
          max_concurrency,boot_started_at,ollama_url,modell,modell_digest,native_dimension,ziel_dimension,num_ctx,vram_gesamt_mb,vram_frei_mb)
        VALUES ($1,$2,$3,'ready',NOW(),$4,$1,4,NOW(),'http://fixture.invalid','fixture',repeat('0',64),1,1,1,0,0)`,[knoten.nodeId,knoten.bootGeneration,knoten.authHash,caps(dockerId)]);
      await pool.query(`INSERT INTO compute_node_policy(node_id,ausfuehrungsfreigabe,modus) VALUES ($1,true,'automatik')`,[knoten.nodeId]);
    }
    assert.equal(await c.pruefeRuntimeInstanzProvision(owner,nodeA.nodeId,pool),true);
    assert.equal(await c.pruefeRuntimeInstanzProvision(guest,nodeA.nodeId,pool),false);
    const i=await c.registriereProvisionierteRuntimeInstanz(owner,nodeA.nodeId,realId);
    assert.deepEqual(await c.uebernehmeTrayRuntimeInstanz(owner,nodeA.nodeId,name),i);
    const andere = await c.uebernehmeTrayRuntimeInstanz(guest,nodeB.nodeId,name);
    assert.notEqual(i.id,andere.id);
    await assert.rejects(() => c.uebernehmeTrayRuntimeInstanz(guest,nodeA.nodeId,name), {code:'registrierung_abgelehnt'});
    const ziel = {id:i.id,generation:i.generation,konto:guest,recht:'steuern'};
    assert.equal(await c.pruefeRuntimeInstanzWorkZiel(ziel,pool),null);
    await c.setzeRuntimeInstanzFreigabe(i.id,owner,guest,['steuern'],null);
    const b = await c.pruefeRuntimeInstanzWorkZiel(ziel,pool);
    assert.equal(b.docker_id,realId);
    const legacyNode = {node_id:nodeA.nodeId,capabilities:[{id:'agent_runtime'}]};
    const legacyJob = {kind:'runtime_auftrag',capability:'agent_runtime',scope:'knoten:'+nodeA.nodeId};
    const legacyVorher = await autorisiereRuntimeJob(legacyNode,legacyJob,pool,async()=>true);
    assert.ok(legacyVorher);
    const service = c.createWorkJobService(RUNTIME_KNOTEN_HOOKS);
    const enqueue = async (bindung, trust = true) => {
      const inputRef = await c.speichereNutzlast({typ:c.RUNTIME_INSTANZ_JOB_KIND,nachricht:{op:'zustand',name}}, {richtung:'eingabe'});
      const j = await service.enqueue({kind:c.RUNTIME_INSTANZ_JOB_KIND,capability:'agent_runtime',project:'runtime-knoten',
        scope:c.runtimeInstanzWorkScope(bindung),inputRef,resourceNeed:{cpu:1,ram:64,vram:0,gpu:false},idempotencyKey:randomUUID()});
      if (trust) await c.bindeRuntimeInstanzWorkJob(j.id,bindung,pool);
      await c.verknuepfeNutzlast(inputRef,j.id);
      return j;
    };
    await enqueue(b,false);
    const job = await enqueue(b);
    const claim = knoten => service.claim(knoten,{limit:1,kinds:[c.RUNTIME_INSTANZ_JOB_KIND]});
    assert.deepEqual(await claim(nodeB),[]);
    assert.deepEqual(await claim({...nodeA,authHash:nodeB.authHash}),[]);
    await pool.query("UPDATE compute_node_policy SET ausfuehrungsfreigabe=false WHERE node_id=$1",[nodeA.nodeId]);
    assert.deepEqual(await claim(nodeA),[]);
    await pool.query("UPDATE compute_node_policy SET ausfuehrungsfreigabe=true WHERE node_id=$1",[nodeA.nodeId]);
    await c.widerrufeRuntimeInstanzFreigabe(i.id,owner,guest);
    assert.deepEqual(await claim(nodeA),[]);
    await c.setzeRuntimeInstanzFreigabe(i.id,owner,guest,['steuern'],null);
    const [lease] = await claim(nodeA);
    assert.equal(lease.id,job.id);
    assert.equal(await c.runtimeInstanzWorkJobErlaubt(job.id,nodeA.nodeId,job.scope),true);
    await c.widerrufeRuntimeInstanzFreigabe(i.id,owner,guest);
    assert.equal(await c.runtimeInstanzWorkJobErlaubt(job.id,nodeA.nodeId,job.scope),false);
    await c.setzeRuntimeInstanzFreigabe(i.id,owner,guest,['steuern'],null);
    const spaeter = await enqueue(b);
    await pool.query("UPDATE embedding_knoten SET capabilities=$2 WHERE node_id=$1",[nodeA.nodeId,caps('e'.repeat(64))]);
    const neu = await c.uebernehmeTrayRuntimeInstanz(owner,nodeA.nodeId,name);
    assert.equal(neu.generation,i.generation+1);
    assert.equal(await c.runtimeInstanzWorkJobErlaubt(spaeter.id,nodeA.nodeId,spaeter.scope),false);
    assert.deepEqual(await claim(nodeA),[]);
    const daemonHash = 'f'.repeat(64), daemonId = 'daemon-' + name + '-1234';
    const identityId = randomUUID(), projekt = 'instanz-claim-fixture';
    await pool.query("INSERT INTO projects(name,path,hostname,enabled) VALUES ($1,'/fixture','knoten',true)",[projekt]);
    await pool.query(`INSERT INTO agent_identitaeten(id,project,name,agent_id,account_id,erstellt_von,rolle)
      VALUES ($1,$2,'test-agent','test-agent',$3,'fixture','spezialist')`,[identityId,projekt,guest]);
    const scope=c.runtimeInstanzDaemonScope('codex',neu.id,neu.generation,nodeA.nodeId);
    await pool.query("INSERT INTO auth_tokens(token_hash,kind,scope,account_id) VALUES ($1,'service',$2,$3)",[daemonHash,scope,owner]);
    await pool.query(`INSERT INTO runtime_instanz_daemon_zugaenge(instanz_id,generation,runtime,token_hash)
      VALUES ($1,$2,'codex',$3)`,[neu.id,neu.generation,daemonHash]);
    await c.meldeRuntimeInstanzStand(neu.id,owner,neu.generation,{zustand:'bereit',clis:{codex:'bereit'}},false);
    await c.setzeRuntimeInstanzFreigabe(neu.id,owner,guest,['nutzen'],null);
    const a = await c.loeseRuntimeDaemonZugang(daemonHash,scope);
    assert.equal(await c.loeseRuntimeDaemonZugang(daemonHash,'runtime-daemon:codex'),null);
    assert.equal(await c.loeseRuntimeDaemonZugang(daemonHash,c.runtimeInstanzDaemonScope('codex',neu.id,neu.generation,nodeB.nodeId)),null);
    assert.deepEqual(a.instanz,{id:neu.id,generation:neu.generation,knotenId:nodeA.nodeId,tokenHash:daemonHash});
    await c.meldeRuntimeInstanzDaemon(a.instanz,daemonId);
    assert.equal(await c.runtimeInstanzDaemonErreichbar(neu.id,neu.generation,'codex'),true);
    const args = {name:'test-agent',target_runtime:'codex',runtime_instanz_id:neu.id,runtime_instanz_generation:neu.generation};
    const spez = await c.reiheInstanzSpezialistenjobEin({project:projekt,action:'spawn',args,actor:null,identityId,
      ziel:{id:neu.id,generation:neu.generation,konto:guest,cli:'codex'}});
    assert.equal(await c.claimPendingSpecialistJob(projekt,daemonId,undefined,'codex'),null);
    assert.equal(await c.claimeRuntimeInstanzSpecialistJob(projekt,daemonId,'codex',{...a.instanz,generation:i.generation}),null);
    assert.equal(await c.claimeRuntimeInstanzSpecialistJob(projekt,daemonId,'codex',{...a.instanz,id:andere.id}),null);
    await c.widerrufeRuntimeInstanzFreigabe(neu.id,owner,guest);
    assert.equal(await c.claimeRuntimeInstanzSpecialistJob(projekt,daemonId,'codex',a.instanz),null);
    await c.setzeRuntimeInstanzFreigabe(neu.id,owner,guest,['nutzen'],null);
    assert.equal((await c.claimeRuntimeInstanzSpecialistJob(projekt,daemonId,'codex',a.instanz)).id,spez.id);
    assert.equal(await c.runtimeInstanzJobGehoertZuDaemon(spez.id,daemonId,a.instanz,true),true);
    const {pruefeRuntimeInstanzBearer}=await import('../dist/services/account-autorisation.js');
    const bearer={token_hash:daemonHash,kind:'service',scope,account_id:owner,account_rolle:'instanz_admin'};
    assert.equal(await pruefeRuntimeInstanzBearer({method:'GET',routeOptions:{url:'/api/auth/sessions'}},bearer),null);
    assert.deepEqual(await pruefeRuntimeInstanzBearer({method:'GET',routeOptions:{url:'/api/daemon/specialist/jobs'}},bearer),bearer);
    await pool.query(`INSERT INTO agent_identitaet_tokens(id,identity_id,token_hash,token_praefix,token_offen)
      VALUES ($1,$2,repeat('9',64),'sai_t46','sai_t46probe')`,[randomUUID(),identityId]);
    const wrapperRequest={method:'GET',routeOptions:{url:'/api/projects/:name/specialists/:specName/poll'},
      params:{name:projekt,specName:'test-agent'},headers:{'x-synapse-agent-token':'sai_t46probe'}};
    assert.equal((await pruefeRuntimeInstanzBearer(wrapperRequest,bearer)).account_id,guest);
    assert.equal(await pruefeRuntimeInstanzBearer({...wrapperRequest,params:{name:projekt,specName:'fremd'}},bearer),null);
    assert.equal(await c.completeSpecialistJob(spez.id,{status:'done'},daemonId),false);
    assert.equal(await c.completeSpecialistJob(spez.id,{status:'done'},daemonId,undefined,daemonHash),true);
    basis = await mkdtemp(join(process.cwd(),'.p35-t46-stop-'));
    const wrapper = join(basis,'wrapper.mjs');
    await writeFile(wrapper, "setInterval(() => {}, 1_000); process.send('bereit');");
    const { default: fastify } = await import('fastify');
    const { daemonJobsRoutes } = await import('../dist/routes/daemon-jobs.js');
    api = fastify();
    await daemonJobsRoutes(api,{validateToken:async token => token==='fixture-t46-daemon' ? bearer : null,hauptagentAktiv:async()=>true});
    const adresse = await api.listen({host:'127.0.0.1',port:0});
    await writeFile(join(basis,'config.json'),JSON.stringify({
      synapse_api_url:adresse,synapse_api_token:'fixture-t46-daemon',
    }));
    Object.assign(process.env,{
      HOME:basis,SYNAPSE_DAEMON_CONFIG_DIR:basis,SYNAPSE_WRAPPER_SKRIPT:wrapper,
      SYNAPSE_RUNTIME_NAME:'codex',SYNAPSE_RUNTIME_HOST:name,SYNAPSE_AGENT_BEZUG_MODUS:'beide',
      SYNAPSE_INTERN_TOOL:'0',SYNAPSE_TOKEN_IDENTITAET:'0',SYNAPSE_INSTALLATIONS_ID:'',
    });
    const { dispatchSpecialistAction } = await import('../../file-watcher-daemon-ts/dist/specialist-job-worker.js');
    const ausfuehrenderDaemon = 'daemon-' + name + '-' + process.pid;
    const projektpfad = c.runtimeProjektPfad(projekt);
    const starteWrapper = async (id, agent) => {
      const kind = spawn(process.execPath,[wrapper],{
        stdio:['ignore','ignore','ignore','ipc'],
        env:{...process.env,SYNAPSE_AGENT_IDENTITY_ID:id,SYNAPSE_AGENT_NAME:agent,
          SYNAPSE_PROJECT_NAME:projekt,SYNAPSE_PROJECT_PATH:projektpfad},
      });
      kinder.add(kind);
      const ende = once(kind,'exit');
      await once(kind,'message');
      return {kind,ende};
    };
    const daten = (job, aktion, payload) => api.inject({
      method:'POST',url:'/api/daemon/specialist/daten',headers:{authorization:'Bearer fixture-t46-daemon'},
      payload:{host:name,daemon_id:ausfuehrenderDaemon,auftrag_id:job.id,
        identity_id:job.target_identity_id,aktion,...payload},
    });
    const claimStop = () => c.claimeRuntimeInstanzSpecialistJob(projekt,ausfuehrenderDaemon,'codex',a.instanz);
    const meldeInstanzHeartbeat = async id => {
      const antwort = await api.inject({
        method:'POST',url:'/api/daemon/heartbeat',headers:{authorization:'Bearer fixture-t46-daemon'},
        payload:{host:name,daemon_id:id,aktion:'melden',projekte:[projekt]},
      });
      assert.equal(antwort.statusCode,200,antwort.body);
    };
    const stelleClaimAlt = id => pool.query("UPDATE specialist_jobs SET claimed_at=NOW()-interval '121 seconds' WHERE id=$1",[id]);
    const jobStatus = async id => (await pool.query('SELECT status, error FROM specialist_jobs WHERE id=$1',[id])).rows[0];
    const belegeLebend = async job => {
      await stelleClaimAlt(job.id);
      await meldeInstanzHeartbeat(ausfuehrenderDaemon);
      assert.equal(await c.findeVerwaisteSpezialistenJobs(),0);
      assert.deepEqual(await jobStatus(job.id),{status:'running',error:null});
    };
    await pool.query(`INSERT INTO daemon_heartbeats(project,hostname,last_seen,daemon_pid)
      VALUES ($1,$2,NOW()-interval '5 minutes',$3)`,[projekt,name,process.pid]);
    const fuehreStoppAus = async (stop, lauf, id) => {
      assert.equal(stop.action,'stop');
      assert.equal(stop.target_identity_id,id);
      assert.equal(await c.runtimeInstanzJobGehoertZuDaemon(stop.id,ausfuehrenderDaemon,a.instanz,true,true),false);
      assert.equal(await c.runtimeInstanzJobGehoertZuDaemon(stop.id,ausfuehrenderDaemon,a.instanz,true),true);
      assert.equal((await daten(stop,'sitzung_neu',{project:projekt,agent:stop.args.name})).statusCode,403);
      const r = await dispatchSpecialistAction(stop,{lokalerProjektpfad:projektpfad});
      const befund = JSON.parse(r.content[0].text);
      assert.equal(befund.wrapper_pid,lauf.kind.pid);
      assert.equal(befund.steps.prozess_beendet,true);
      assert.equal(befund.success,true);
      assert.deepEqual(await lauf.ende,[null,'SIGTERM']);
      assert.throws(()=>process.kill(lauf.kind.pid,0),{code:'ESRCH'});
      assert.equal((await pool.query('SELECT status FROM agent_identitaet_wrapper_status WHERE identity_id=$1',[id])).rows[0].status,'stopped');
      assert.equal(await c.completeSpecialistJob(stop.id,{status:'done',result:r},ausfuehrenderDaemon,undefined,daemonHash),true);
    };

    const ersterLauf = await starteWrapper(identityId,'test-agent');
    await pool.query(`INSERT INTO agent_identitaet_wrapper_status(identity_id,project,agent_name,status,last_activity,wrapper_pid)
      VALUES ($1,$2,'test-agent','running',NOW(),$3)`,[identityId,projekt,ersterLauf.kind.pid]);
    assert.deepEqual(await c.widerrufeRuntimeInstanzMitStopp(neu.id,owner,guest),{widerrufen:true,stop_auftraege:1});
    const wiederholen = () => c.widerrufeRuntimeInstanzMitStopp(neu.id,owner,guest);
    assert.deepEqual(await wiederholen(),{widerrufen:false,stop_auftraege:0});
    await pool.query("UPDATE specialist_jobs SET created_at=NOW()-interval '31 seconds' WHERE action='stop' AND target_identity_id=$1",[identityId]);
    await c.expirePendingSpecialistJobs(30);
    const ersterStopp = await claimStop();
    await belegeLebend(ersterStopp);
    await fuehreStoppAus(ersterStopp,ersterLauf,identityId);

    await c.setzeRuntimeInstanzFreigabe(neu.id,owner,guest,['nutzen'],null);
    const spaeterAgent = 'spaeter-wrapper', spaeterId = randomUUID();
    await pool.query(`INSERT INTO agent_identitaeten(id,project,name,agent_id,account_id,erstellt_von,rolle)
      VALUES ($1,$2,$3,$3,$4,'fixture','spezialist')`,[spaeterId,projekt,spaeterAgent,guest]);
    const spaeterSpawn = await c.reiheInstanzSpezialistenjobEin({project:projekt,action:'spawn',
      args:{...args,name:spaeterAgent},actor:null,identityId:spaeterId,
      ziel:{id:neu.id,generation:neu.generation,konto:guest,cli:'codex'}});
    const laufenderSpawn = await claimStop();
    assert.equal(laufenderSpawn.id,spaeterSpawn.id);
    assert.deepEqual(await wiederholen(),{widerrufen:true,stop_auftraege:1});
    await belegeLebend(laufenderSpawn);
    assert.equal(await claimStop(),null);
    await pool.query("UPDATE specialist_jobs SET created_at=NOW()-interval '11 minutes' WHERE action='stop' AND target_identity_id=$1",[spaeterId]);
    await c.expirePendingSpecialistJobs(30);
    const retry = await Promise.all([wiederholen(),wiederholen()]);
    assert.equal(retry.reduce((sum,r)=>sum+r.stop_auftraege,0),1);
    assert.ok(retry.every(r=>!r.widerrufen));
    assert.equal(await claimStop(),null);
    assert.equal((await daten(laufenderSpawn,'agent_start',{project:projekt,agent:spaeterAgent})).statusCode,403);
    const spaeterLauf = await starteWrapper(spaeterId,spaeterAgent);
    const status = await daten(laufenderSpawn,'wrapper_status',{zeile:{
      agentName:spaeterAgent,project:projekt,wrapperPid:spaeterLauf.kind.pid,status:'running',
    }});
    assert.equal(status.statusCode,200,status.body);
    assert.equal(await c.completeSpecialistJob(spaeterSpawn.id,{status:'done'},ausfuehrenderDaemon,undefined,daemonHash),true);
    await fuehreStoppAus(await claimStop(),spaeterLauf,spaeterId);
    assert.deepEqual(await wiederholen(),{widerrufen:false,stop_auftraege:0});

    // Dieselbe Instanz nach Daemon-Neustart sowie ein gleichnamiger Legacy-Host
    // liefern kein Lebenszeichen für den alten Prozess.
    await c.setzeRuntimeInstanzFreigabe(neu.id,owner,guest,['nutzen'],null);
    for (const abgelaufen of [true,false]) {
      const alt = await c.reiheInstanzSpezialistenjobEin({project:projekt,action:'update_skill',
        args,actor:null,identityId:spaeterId,ziel:{id:neu.id,generation:neu.generation,konto:guest,cli:'codex'}});
      assert.equal((await claimStop()).id,alt.id);
      await stelleClaimAlt(alt.id);
      await pool.query('UPDATE daemon_heartbeats SET last_seen=NOW() WHERE project=$1',[projekt]);
      await meldeInstanzHeartbeat(abgelaufen ? ausfuehrenderDaemon : 'daemon-' + name + '-1235');
      if (abgelaufen) await pool.query("UPDATE runtime_instanz_daemon_zugaenge SET zuletzt_gesehen=NOW()-interval '121 seconds' WHERE instanz_id=$1",[neu.id]);
      assert.equal(await c.findeVerwaisteSpezialistenJobs(),1);
      assert.deepEqual(await jobStatus(alt.id),{status:'failed',error:'daemon_nicht_mehr_aktiv'});
    }
    await pool.query("UPDATE agent_identitaet_wrapper_status SET status='running' WHERE identity_id=$1",[identityId]);
    await c.setzeRuntimeInstanzFreigabe(neu.id,owner,guest,['nutzen'],null);
    await c.meldeRuntimeInstanzStand(andere.id,guest,andere.generation,{zustand:'bereit',clis:{codex:'bereit'}},false);
    const u=await c.reserviereRuntimeShare({projekt,agent:'test-agent',konto:guest,zielId:andere.id,zielGeneration:andere.generation});
    assert.equal(u.quell_instanz_id,neu.id);
    assert.equal(u.ziel_instanz_id,andere.id);
    const versuch = () => c.reiheInstanzSpezialistenjobEin({project:projekt,action:'spawn',args,actor:null,identityId,
      ziel:{id:andere.id,generation:andere.generation,konto:guest,cli:'codex',shareId:u.id}});
    await assert.rejects(versuch, {code:'runtime_share_uebergabe_erforderlich'});
    await pool.query("UPDATE agent_identitaet_wrapper_status SET status='stopped' WHERE identity_id=$1 AND project=$2",[identityId,projekt]);
    await c.bestaetigeRuntimeShare(u,'3'.repeat(64));
    const zielJob = await versuch();
    assert.equal((await pool.query("SELECT args->>'runtime_share_revision' AS revision FROM specialist_jobs WHERE id=$1",[zielJob.id])).rows[0].revision,'3'.repeat(64));

    await c.setzeProfilProduktSchalter({ebene:'global',funktion:'runtime_container_instanzen',aktiv:false,grund:'Fixture AUS'},{system:'user'});
    assert.deepEqual(await autorisiereRuntimeJob(legacyNode,legacyJob,pool,async()=>true),legacyVorher);
    const legacySpez = (await pool.query(`INSERT INTO specialist_jobs(project,action,args,status,claimed_by,claimed_at)
      VALUES ($1,'status','{}','running',$2,NOW()-interval '121 seconds') RETURNING id`,[projekt,ausfuehrenderDaemon])).rows[0];
    assert.equal(await c.findeVerwaisteSpezialistenJobs(),0);
    assert.deepEqual(await jobStatus(legacySpez.id),{status:'running',error:null});
    await pool.query("UPDATE daemon_heartbeats SET last_seen=NOW()-interval '31 seconds' WHERE project=$1",[projekt]);
    assert.equal(await c.findeVerwaisteSpezialistenJobs(),1);
    assert.deepEqual(await jobStatus(legacySpez.id),{status:'failed',error:'daemon_nicht_mehr_aktiv'});

    const aufrufe = [];
    const docker = async args => {
      aufrufe.push(args);
      return {code:0,stderr:'',stdout:JSON.stringify([{Id:realId,Name:'/'+name,State:{Running:true},
        Config:{Labels:{'synapse.runtime-knoten':'1','synapse.agent-runtime':'true'},Env:['fixture=nicht-ausgeben']}}])};
    };
    const kontext = {docker,geheimnis:async()=>assert.fail('kein Geheimnis'),apiBasis:()=>''};
    assert.deepEqual(await fuehreOpAus({op:'zustand',name,instanz:{docker_id:realId}},kontext),{ok:true,running:true});
    assert.equal((await fuehreOpAus({op:'stoppen',name,instanz:{docker_id:realId}},kontext)).ok,true);
    assert.deepEqual(aufrufe.at(-1),['stop','-t','10',realId]);
    assert.equal((await fuehreOpAus({op:'stoppen',name,instanz:{docker_id:'f'.repeat(64)}},kontext)).ok,false);
    assert.equal((await fuehreOpAus({op:'exec',name,instanz:{docker_id:realId}},kontext)).ok,false);
    assert.deepEqual((await fuehreOpAus({op:'zustand',name},kontext)).info.State,{Running:true});
    assert.deepEqual(aufrufe.at(-1),['inspect',name]);
  } finally {
    for (const kind of kinder) {
      if (kind.exitCode === null && kind.signalCode === null) {
        const ende = once(kind,'exit');
        kind.kill('SIGKILL');
        await ende;
      }
    }
    await api?.close();
    if (basis) await rm(basis,{recursive:true,force:true});
    await closePool?.();
    await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
    await admin.end();
  }
});
