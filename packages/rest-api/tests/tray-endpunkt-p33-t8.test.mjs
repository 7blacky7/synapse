// P33-T8 Server: synthetischer Knoten über die echten Work-Job- und P33-Routen.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { setTimeout as warte } from 'node:timers/promises';
import Fastify from 'fastify';

const requireCore = createRequire(new URL('../../core/package.json', import.meta.url));
const { Pool } = requireCore('pg');
const url = new URL(process.env.DATABASE_URL || 'http://invalid');
assert.equal(url.port, '5433');
assert.equal(url.pathname, '/synapse_test');

const schema = 'p33_tray_' + randomUUID().replaceAll('-', '');
const admin = new Pool({ connectionString: url.href });
const besitzer = randomUUID();
const gast = randomUUID();
const agent = randomUUID();
const key = 'provider-test-' + randomUUID();
const bereit = (id, account) => {
  const token = 'node-' + randomUUID();
  return { id, account, token, hash: createHash('sha256').update(token).digest('hex'), boot: randomUUID() };
};
const ziel = bereit('tray-test', besitzer);
const fremd = bereit('tray-fremd', gast);
const basis = 'http://127.0.0.1:11434/v1';

let app, db;
try {
  await admin.query('CREATE SCHEMA ' + schema);
  const c = await admin.connect();
  try {
    await c.query('SET search_path=' + schema + ',public');
    for (const t of ['auth_accounts','agent_identitaeten','agent_profil_schalter','model_registry']) {
      await c.query('CREATE TABLE ' + t + ' (LIKE public.' + t + ' INCLUDING ALL)');
    }
    await c.query(`
      CREATE TABLE auth_tokens(test_id UUID DEFAULT gen_random_uuid(), token_hash TEXT PRIMARY KEY, account_id UUID, kind TEXT, scope TEXT, expires_at TIMESTAMPTZ);
      CREATE TABLE embedding_knoten(node_id TEXT PRIMARY KEY, host TEXT NOT NULL DEFAULT 'Test-PC', boot_id TEXT, service_token_hash TEXT, status TEXT DEFAULT 'ready',
        gesperrt_vom_user BOOLEAN NOT NULL DEFAULT false, letzter_kontakt TIMESTAMPTZ DEFAULT now(),
        capabilities JSONB DEFAULT '[{"id":"endpunkt","parameters":{}}]', cpu_cores INTEGER DEFAULT 2,
        system_memory_mb INTEGER DEFAULT 1024, max_concurrency INTEGER DEFAULT 2)
    `);
    for (const datei of ['87_work_jobs.sql','201_modell_endpunkte.sql','202_modell_endpunkt_freigaben.sql',
      '204_modell_endpunkt_freigabekette.sql','206_modell_endpunkt_tray.sql']) {
      const sql = await readFile(new URL('../../core/src/db/schema-sql/' + datei, import.meta.url), 'utf8');
      if (datei.startsWith('206_')) {
        const spiegel = await readFile(new URL('../../core/src/db/modell-endpunkt-tray-schema.ts', import.meta.url), 'utf8');
        assert.equal(spiegel.split(String.fromCharCode(96))[1].trim(), sql.trim());
      }
      await c.query(sql);
      if (datei.startsWith('206_')) await c.query(sql);
    }
    await c.query("INSERT INTO auth_accounts(id,name,rolle) VALUES ($1,'Besitzer','instanz_admin'),($2,'Gast','account_nutzer')", [besitzer,gast]);
    await c.query("INSERT INTO agent_identitaeten (id,project,name,agent_id,rolle,erstellt_von,account_id) VALUES ($1,'tray-projekt','gast','gast','koordinator','test',$2)", [agent,gast]);
    for (const n of [ziel, fremd]) {
      await c.query("INSERT INTO auth_tokens(token_hash,account_id,kind,scope) VALUES ($1,$2,'service',$3)", [n.hash,n.account,'compute-node:'+n.id]);
      await c.query('INSERT INTO embedding_knoten(node_id,boot_id,service_token_hash) VALUES ($1,$2,$3)', [n.id,n.boot,n.hash]);
    }
    await c.query("INSERT INTO agent_profil_schalter(ebene,project,funktion,aktiv,grund,gesetzt_von) VALUES('global',NULL,'modell_endpunkte',true,'Test','user')");
  } finally { c.release(); }

  url.searchParams.set('options', '-c search_path=' + schema + ',public');
  process.env.DATABASE_URL = url.href;
  delete process.env.SYNAPSE_DATABASE_URL;
  Object.assign(process.env, {
    SYNAPSE_SKIP_EMBEDDINGS:'1', PARSER_LOOP_DISABLED:'1', SYNAPSE_INTERN_TOOL:'0',
    SYNAPSE_COMPUTE_POLICY_ENABLED:'0', SYNAPSE_COMPUTE_ADMISSION:'0',
    SYNAPSE_AGENT_TOKEN_SCHLUESSEL:createHash('sha256').update(randomUUID()).digest('hex'),
  });
  const core = await import('@synapse/core');
  const { endpunktDurchleitungRoutes } = await import('../dist/routes/endpunkt-durchleitung.js');
  const { registerWorkJobRoutes } = await import('../dist/routes/work-jobs.js');
  const { trayEndpunktAuftrag, trayEndpunktKnoten } = await import('../dist/services/tray-endpunkt-vermittler.js');
  db = core.getPool();
  assert.ok(core.NUR_AUSDRUECKLICH.includes('tray_endpunkt_auftrag'));
  assert.equal((await core.leseProfilProduktSchalter('tray_endpunkt_auftrag', null)).aktiv, false);
  await db.query("INSERT INTO agent_profil_schalter(ebene,project,funktion,aktiv,grund,gesetzt_von) VALUES('global',NULL,'tray_endpunkt_auftrag',true,'Test','user')");
  app = Fastify();
  await app.register(endpunktDurchleitungRoutes);
  await app.register(async f => registerWorkJobRoutes(f, {
    validateToken: async token => {
      const n = [ziel, fremd].find(x => x.token === token);
      return n ? { kind:'service', scope:'compute-node:'+n.id, token_hash:n.hash, account_id:n.account } : null;
    },
  }));
  await app.ready();

  assert.deepEqual((await trayEndpunktKnoten(besitzer)).map(n => n.node_id), [ziel.id]);
  assert.deepEqual((await trayEndpunktKnoten(gast)).map(n => n.node_id), [fremd.id]);
  assert.deepEqual(await trayEndpunktKnoten(null), []);
  const eingabe = { name:'tray-test', typ:'embedding', herkunft:'tray', tray_node_id:ziel.id, basis_url:basis, schluessel:key };
  await assert.rejects(() => core.speichereEndpunkt({...eingabe,schluessel:'x'.repeat(4097)}, 'user', besitzer), {code:'schluessel_ungueltig'});
  assert.deepEqual(await core.listeEndpunkte(besitzer), []);
  const ep = await core.speichereEndpunkt(eingabe, 'user', besitzer);
  assert.equal(ep.basis_url, basis);
  await assert.rejects(() => core.speichereEndpunkt({...eingabe,name:'fremd-falsch'}, 'user', gast), {code:'tray_knoten_nicht_im_konto'});
  const ep2 = await core.speichereEndpunkt({...eingabe,name:'tray-fremd',tray_node_id:fremd.id}, 'user', gast);
  assert.notEqual(ep.id, ep2.id);
  const andererTokenGleicherKnoten = bereit(ziel.id, gast);
  await db.query("INSERT INTO auth_tokens(token_hash,account_id,kind,scope) VALUES ($1,$2,'service',$3)",
    [andererTokenGleicherKnoten.hash,gast,'compute-node:'+ziel.id]);
  await db.query('UPDATE embedding_knoten SET service_token_hash=$2 WHERE node_id=$1', [ziel.id,andererTokenGleicherKnoten.hash]);
  assert.deepEqual((await trayEndpunktKnoten(gast)).map(n => n.node_id), [fremd.id]);
  await assert.rejects(() => core.speichereEndpunkt({...eingabe,name:'uebernahme'}, 'user', gast), {code:'tray_knoten_nicht_im_konto'});
  assert.equal((await db.query('SELECT account_id FROM modell_endpunkt_tray_knoten WHERE node_id=$1',[ziel.id])).rows[0].account_id,besitzer);
  await db.query('UPDATE embedding_knoten SET service_token_hash=$2 WHERE node_id=$1',[ziel.id,ziel.hash]);

  function knoten(n, pfad, payload) {
    return app.inject({method:'POST',url:`/api/embedding-nodes/${n.id}/work/${pfad}`,
      headers:{authorization:'Bearer '+n.token}, payload:{bootGeneration:n.boot,...payload}});
  }
  async function claim(n) {
    const r = await knoten(n,'claims',{kinds:['endpunkt_aufruf'],limit:1});
    assert.equal(r.statusCode,200,r.body);
    return r.json().claims[0];
  }
  async function warteAufJob(n) {
    for (let i=0;i<30;i++) {
      const j = await claim(n);
      if (j) return j;
      await warte(50);
    }
    assert.fail('Tray-Job wurde nicht geclaimt');
  }
  function phase(n,j,name,payload={}) {
    return knoten(n,`jobs/${j.id}/${name}`,{claimToken:j.claimToken,...payload});
  }
  async function antworte(j, data) {
    const r = await phase(ziel,j,'nutzlast',{daten:data});
    assert.equal(r.statusCode,200,r.body);
    assert.equal((await phase(ziel,j,'stage',{outputRef:r.json().outputRef})).json().accepted,true);
    assert.equal((await phase(ziel,j,'complete',{inputRef:j.inputRef})).json().completed,true);
  }

  const probe = core.testeEndpunkt(ep.id,undefined,()=>trayEndpunktAuftrag(ep.id,'endpunkt-test',{konto:besitzer},'GET','models'));
  void probe.catch(() => undefined);
  const mj = await warteAufJob(ziel);
  assert.equal((await phase(ziel,mj,'nutzlast/lesen')).json().daten.operation,'models');
  assert.equal((await phase(ziel,mj,'endpunkt-start')).json().basis_url,basis);
  await antworte(mj,{v:1,status:200,body:{data:[{id:'m'}]}});
  assert.equal((await probe).ok,true);
  const modelle = await core.importiereModelle(ep.id);
  await assert.rejects(()=>core.endpunktZugang(modelle.importiert[0]),{code:'endpunkt_tray_api_lauf_nicht_unterstuetzt'});

  const user = {art:'user',account_id:besitzer};
  const empfaenger = {art:'identity',identity_id:agent};
  const kontoGrant = {name:ep.name,account_id:gast};
  assert.deepEqual(await core.variablenWerte(agent,'https://synapse.test'),{});
  async function freigabe() {
    await core.teileMitKonto(user,kontoGrant);
    await core.gibProjektFrei(empfaenger,{name:ep.name,user_zustimmung:'ja'});
    return (await core.variablenWerte(agent,'https://synapse.test')).SYNAPSE_EP_TRAY_TEST_KEY;
  }
  function ruf(token, payload = {model:'m',input:'Synthetische Daten'}) {
    return app.inject({method:'POST',url:'/api/endpunkte/tray-test/v1/embeddings',
      headers:{authorization:'Bearer '+token},payload});
  }
  let token = await freigabe();
  assert.equal((await ruf(token,{model:'m',input:'x',stream:true})).statusCode,400);
  const aufruf = ruf(token).then(r => r);
  assert.equal(await claim(fremd),undefined);
  const j = await warteAufJob(ziel);
  const eingang = (await phase(ziel,j,'nutzlast/lesen')).json().daten;
  assert.deepEqual(eingang,{v:1,endpunkt_id:ep.id,operation:'embeddings',body:{model:'m',input:'Synthetische Daten'}});
  assert.equal((await phase(fremd,j,'endpunkt-start')).statusCode,409);
  const start = await phase(ziel,j,'endpunkt-start');
  assert.equal(start.statusCode,200,start.body);
  assert.equal(start.json().schluessel,key);
  assert.equal((await phase(ziel,j,'endpunkt-start')).statusCode,409);
  assert.equal((await phase(ziel,j,'endpunkt-aktiv')).statusCode,200);
  assert.equal((await phase(ziel,j,'nutzlast',{daten:{v:1,status:200,body:{x:'z'.repeat(4*1024*1024)}}})).statusCode,400);
  assert.equal((await phase(ziel,j,'nutzlast',{daten:{v:1,status:302,body:{}}})).statusCode,400);
  await antworte(j,{v:1,status:200,body:{data:[{embedding:[0.5]}],providerKey:key}});
  const r = await aufruf;
  assert.equal(r.statusCode,200,r.body);
  assert.equal(r.json().providerKey,'***');
  assert.equal(Number((await db.query('SELECT count(*) n FROM work_job_nutzlast')).rows[0].n),0);

  const vorStart = ruf(token).then(r => r);
  const vorJob = await warteAufJob(ziel);
  await core.teileMitKonto(user,{...kontoGrant,entziehen:true});
  assert.equal((await phase(ziel,vorJob,'endpunkt-start')).statusCode,409);
  assert.equal((await vorStart).statusCode,503);
  assert.equal((await ruf(token)).statusCode,401);

  token = await freigabe();
  const imLauf = ruf(token).then(r => r);
  const laufJob = await warteAufJob(ziel);
  assert.equal((await phase(ziel,laufJob,'endpunkt-start')).statusCode,200);
  await core.teileMitKonto(user,{...kontoGrant,entziehen:true});
  assert.equal((await phase(ziel,laufJob,'endpunkt-aktiv')).statusCode,409);
  assert.equal((await imLauf).statusCode,503);

  token = await freigabe();
  const bootAufruf = ruf(token).then(r => r);
  const bootJob = await warteAufJob(ziel);
  await db.query('UPDATE embedding_knoten SET boot_id=$2 WHERE node_id=$1',[ziel.id,randomUUID()]);
  assert.equal((await phase(ziel,bootJob,'endpunkt-start')).statusCode,409);
  await db.query("UPDATE embedding_knoten SET letzter_kontakt=now()-interval '10 minutes' WHERE node_id=$1",[ziel.id]);
  assert.equal((await bootAufruf).statusCode,503);
  assert.equal((await ruf(token)).statusCode,503);
  assert.equal(await claim(fremd),undefined);
  assert.equal(Number((await db.query('SELECT count(*) n FROM work_job_nutzlast')).rows[0].n),0);

  console.log('P33-T8 Server: Tray-Transport, Grenzen, Rechte, Boot-Fence und flüchtige Nutzlast grün.');
} finally {
  await app?.close();
  await db?.end();
  await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  await admin.end();
}
