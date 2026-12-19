/**
 * P29-T3 / 45339 · Ablehnungen vor dem Container-Start.
 * agent-container.ts spawneImContainer und specialist-job-worker.ts dispatchSpecialistAction.
 * P29-T3 F1: leseSpawnOptionen (45381) gibt nur historischen Prüfstand aus.
 * Nach Build mit node --test. Keine DB, kein Browser, kein Daemon, kein echtes agy.
 * Die Modulgrenzen der beiden Einstiegspunkte werden wie in project-init-rest-p13-t17
 * isoliert. Die SQL-Abfrage selbst prüft dieser Test nicht.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const worker = new URL('../dist/specialist-job-worker.js', import.meta.url).href;
const core = new URL('../../core/dist/services/agent-container.js', import.meta.url).href;
const host = 'synapse-runtime-cli';
const args = { project: 'p29', project_path: '/projects/p29', name: 'probe', task: 'Test',
  expertise: 'Test', model: 'antigravity', cli_id: 'agy', target_runtime: 'claude' };
const job = { action: 'spawn', project: args.project, target_identity_id: 'probe-id', args };
const zustand = { host, starts: 0, env: { SYNAPSE_RUNTIME_NAME: 'claude', SYNAPSE_RUNTIME_HOST: host } };

// Alle Ersetzungen gelten ausschließlich für direkte Importe der zwei Prüflinge.
// Eine fehlende Bindung darf weder PC-Start noch echten Login oder Tool-Aufruf auslösen.
const workerModule = {
  'node:process': 'export const env = z.env; export const platform = "linux";',
  'node:child_process': `
    export function execFile(datei, argv, optionen, fertig) {
      z.probe = { datei, argv, optionen, eingabeZu: false };
      return { stdin: { end() { z.probe.eingabeZu = true; fertig(z.fehler); } } };
    }`,
  './runtime-pids.js': `
    export const mitRuntimePidReserve = lauf => lauf();
    export const leseRuntimePids = async () => ({current: 1024, max: 1024});
    export const istRuntimeForkFehler = e => e.code === 'EAGAIN';
    export const runtimePidsErschoepft = pids => ({success:false,error:'runtime_pids_erschoepft',debug:{pids}});`,
  './daemon-auftrag.js': 'export const mitDaemonAuftrag = (_, fn) => fn();',
  './agent-start-api.js': `
    export const installiereAgentStartQuelle = null;
    export const holeAgentStartApi = async name => ({ SYNAPSE_AGENT_IDENTITY_ID: name + '-id' });`,
  './spezialisten-datenweg-api.js': `
    export const installiereSpezialistenApiWeg = null, apiSpezialistenDatenweg = {}, holeModelleApi = null;`,
  '@synapse/agents': `
    export const mitAgentLaufUmgebung = (n, p, env, fn) => fn(), mitModellQuelle = (_, fn) => fn();`,
  '@synapse/mcp-server/tools': `
    export const mitSpezialistenDatenweg = (_, fn) => fn();
    export function spawnSpecialistTool() { z.starts++; return { success: true }; }`,
  './daemon-jobs-api.js': `
    export const DAEMON_HOST = z.host, DAEMON_API_ID = 'probe', DAEMON_JOBS_POLL_S = 1,
      daemonJobsWeg = null, pruefeApiWeg = null, holeSpecialistJobsApi = null, meldeSpecialistAbschlussApi = null,
      specialistExpireApi = null, wrapperKandidatenApi = null, wrapperAbgestuerztApi = null, schlafe = null;`,
  '@synapse/core': `
    export const CLI_CONTAINER_STANDARD = z.host, getPool = null, verbindeListenClient = null,
      lokalerProjektpfad = null, reapLokaleWrapper = null, claimPendingSpecialistJob = null,
      completeSpecialistJob = null, expirePendingSpecialistJobs = null, registriereWorker = null,
      workerPausiert = null, meldeWorkerArbeit = null, pruefeWrapperProzess = null,
      pruefeProjektShareMount = null, runtimeProjektPfad = null, leseHeartbeatBeimSpawn = () => undefined;`,
};
const coreModule = {
  '../db/client.js': `export const getPool = () => ({ query: async sql => {
    if (sql.includes('projekt_agenten_kontingent')) return {rows:[{container_agenten_max:z.limit, gesetzt_am:new Date(0)}]};
    if (sql.includes('agent_identitaet_wrapper_status')) return {rows:[]};
    if (sql.includes('specialist_jobs')) return {rows:z.letzte ? [z.letzte] : []};
    if (!sql.includes('agent_runtime_instances')) throw Error('unerwartete Abfrage');
    return {rows:z.auswahl ? [{}] : []};
  } });`,
  './desktop-konto.js': 'export const desktopKontoAusAufruf = () => null, desktopProjektImKonto = async () => false, listeDesktopKontoDaemons = async () => [];',
  './agent-ausweis-dienst.js': 'export const AGENT_NAMENSREGEL = {max_laenge:256};',
  './hauptagent-modelle.js': `export const leseCliKatalog = async () => ({modelle:[]}), synapseModellId = (_, id) => id;`,
  './agent-profil-schalter.js': `
    export const leseProfilProduktSchalter = async () => ({ aktiv: z.freigabe }), projektAktivFuerSchalter = null;`,
  './agent-profil-verwalter.js': `
    export class ProfilVerwaltungFehler extends Error { constructor(code) { super(code); this.code = code; } }
    export const aktuellerW1bAkteur = () => null, pflichtText = x => x, pruefeProfilVerwalter = async a => {
      if (a.art !== 'user') throw new ProfilVerwaltungFehler('recht_fehlt');
    };`,
  './cli-container-schalter.js': 'export const leseCliContainerSchalter = async () => ({ aktiv: z.gemeinsam });',
  './cli-katalog-dienst.js': `
    export const CLI_CONTAINER_STANDARD = z.host, leseCliKatalogSchalter = async () => ({ aktiv: z.katalog });`,
  './model-registry.js': `export const listModels = async () => [{alias:'antigravity',provider:'antigravity'}]; export const getModel = async () => ({ alias: 'antigravity', provider: 'antigravity',
    binary: 'node', runtimePath: '@synapse/agents-antigravity/runtime' });`,
  './hauptagent-lauf.js': 'export const runtimeDaemonAngemeldet = async () => !!z.daemon;',
  './specialist-spawn-args.js': `export const baueSpawnJobArgs = (_, args) => ({ok:true, args}), pruefeSpawnEffort = async () => {};`,
  './virtuelle-projekte.js': 'export const istVirtuellesProjekt = () => false;',
  './agenten-anlage-hilfen.js': 'export const KONTINGENT_UNBEGRENZT_FUNKTION = null, KONTINGENT_UNBEGRENZT_WERT = null;',
  './agent-profil-vertrag.js': 'export const MAIN_ROLLE = null;',
  './agent-rollen.js': 'export const rolleFuerAgent = null;',
  './runtime-daemon-zugang.js': 'export const WRAPPER_ZIEL_SQL = null, runtimeProjektPfad = p => "/projects/" + p;',
  './specialist-queue.js': 'export const enqueueSpecialistJob = null, waitForSpecialistJob = null;',
};

test('P29-T3 45339 · Startablehnungen ohne PC-Fallback', async t => {
  globalThis.__p29AgyProbe = zustand;
  const hooks = registerHooks({ resolve(name, ctx, next) {
    const quelle = ctx.parentURL === worker ? workerModule[name] : ctx.parentURL === core ? coreModule[name] : undefined;
    if (typeof quelle !== 'string') return next(name, ctx);
    return { shortCircuit: true, url: 'data:text/javascript,' +
      encodeURIComponent('const z = globalThis.__p29AgyProbe;\n' + quelle) };
  } });
  t.after(() => { hooks.deregister(); delete globalThis.__p29AgyProbe; });

  const { spawneImContainer } = await import(core);
  const a = 'P29-T3 agent-container.ts spawneImContainer · p29/probe';
  // Gleicher Auftrag, immer genau eine fehlende Voraussetzung.
  for (const [feld, code] of [
    ['freigabe', 'spezialisten_container_aus'], ['akteur', 'recht_fehlt'],
    ['gemeinsam', 'cli_container_gemeinsam_aus'], ['katalog', 'cli_katalog_aus'],
    ['auswahl', 'agy_instanz_nicht_aktiv'], ['daemon', 'runtime_daemon_nicht_angemeldet'],
  ]) {
    Object.assign(zustand, { freigabe: true, gemeinsam: true, katalog: true, auswahl: true, [feld]: false });
    const r = await spawneImContainer(args, feld === 'akteur' ? undefined : { art: 'user' });
    assert.deepEqual([r.success, r.ort, r.error], [false, 'container', code], a + ' ' + feld);
  }

  // F1 nutzt denselben Schalter und dieselbe Instanzentscheidung. Keine neue Login-Probe.
  const { leseSpawnOptionen } = await import(core);
  const leseVorschau = () => leseSpawnOptionen('p29', {art:'user'});
  const agy = async () => (await leseVorschau()).modelle.find(m => m.id === 'antigravity').ort_container;
  await assert.rejects(leseSpawnOptionen('p29', {art:'identitaet'}), {code:'recht_fehlt'}, a + ' GET Recht');
  Object.assign(zustand, {freigabe:false, limit:1, daemon:true, auswahl:false});
  assert.equal((await agy()).grund, 'spezialisten_container_aus', a + ' GET Schalter AUS');
  zustand.freigabe = true;
  assert.equal((await agy()).grund, 'agy_instanz_nicht_aktiv', a + ' GET Auswahl fehlt');
  zustand.auswahl = true;
  assert.deepEqual(await agy(), {bereit:null, grund:'pruefung_beim_start', letzte_pruefung:null}, a + ' GET erste Prüfung');
  zustand.letzte = {stand:'agy_anmeldung_fehlt', completed_at:new Date(0)};
  assert.deepEqual((await agy()).letzte_pruefung, {stand:'agy_anmeldung_fehlt', zeit:new Date(0).toISOString()},
    a + ' GET historische Anmeldung');
  zustand.limit = 0;
  assert.equal((await agy()).grund, 'pruefung_beim_start', a + ' GET zählt ohne CLI-Abo-Kontingent weiter');
  assert.equal(zustand.probe, undefined, a + ' GET startet keine Probe');

  const { dispatchSpecialistAction } = await import(worker);
  const w = 'P29-T3 specialist-job-worker.ts dispatchSpecialistAction · probe-id';
  zustand.env.SYNAPSE_RUNTIME_HOST = 'synapse-runtime-codex';
  await assert.rejects(dispatchSpecialistAction(job), { message: 'agy_container_bindung_fehlt' }, w + ' falscher Host');
  assert.equal(zustand.probe, undefined, w + ' vor Login abgelehnt');
  zustand.env.SYNAPSE_RUNTIME_HOST = host;
  zustand.fehler = {code:'ENOENT'};
  await assert.rejects(dispatchSpecialistAction(job), { message: 'agy_binary_fehlt' }, w + ' fehlendes Binary');
  zustand.fehler = {code:'EAGAIN'};
  assert.equal((await dispatchSpecialistAction(job)).error, 'runtime_pids_erschoepft', w + ' gemessenes PID-Limit');
  assert.equal(zustand.starts, 0, w + ' kein Start bei fehlendem Binary oder Fork-Erschöpfung');
  // C1 aus 45339: keine hängende Probe, keine Eingabe und keine unbeschränkte Ausgabe.
  const { datei, argv, optionen, eingabeZu } = zustand.probe;
  assert.deepEqual([datei, argv, eingabeZu, optionen.timeout, optionen.maxBuffer, optionen.killSignal],
    ['/usr/local/bin/agy', ['login','--status'], true, 10000, 16384, 'SIGKILL'], w + ' C1');
  zustand.fehler = null;
  assert.equal((await dispatchSpecialistAction(job)).success, true);
  zustand.fehler = {code:1};
  const zweiter = { ...job, target_identity_id:'probe-b-id', args:{...job.args,name:'probe-b'} };
  assert.equal((await dispatchSpecialistAction(zweiter)).success, true,
    'P35-T28 (#48345, 8e652fad): der zweite Start erreicht ACP trotz generischem Status-Exit');
  assert.equal(zustand.starts, 2, w + ' beide Starts im selben Container');
});
