/** P22-T357 Q2/Q3, 51e12574: Teilprojektfreigaben, Shell-Queue und Claim.
 * 45494: synapse_test mit TEMP-Tabellen, gebautes Daemon-Paket und isoliertes HOME.
 * Lokales Fastify und CLI, keine Geräte, keine Live-API, kein Browser. */
import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {createHash, randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {mitLesePool} from '../dist/db/client.js';
import {toolArgsVorschau, schwaerzeToolLogText} from '../dist/services/tool-args-schwaerzen.js';
import {getShellJobById, getShellJobs, claimPendingShellJob, enqueueShellJob, expirePendingShellJobs, TEILPROJEKT_JOB_BEFEHL} from '../dist/services/shell-queue.js';
import {TEILPROJEKT_FREIGABE_SCHEMA_SQL} from '../dist/db/teilprojekt-freigabe-schema.js';
import {
  bindeTeilprojektFreigabeAnJob, erstelleTeilprojektFreigabe, merkeTeilprojektVertrag,
  leseTeilprojektBytesFuerJob, leseTeilprojektManifestFuerJob,
} from '../dist/services/teilprojekt-freigabe.js';

const {Client} = createRequire(import.meta.url)('pg');
const url = new URL(process.env.DATABASE_URL || 'http://ungueltig');
assert.equal(url.port, '5433');
assert.equal(decodeURIComponent(url.pathname), '/synapse_test');
const db = new Client({connectionString: url.href});
const account = randomUUID();
const akteur = {accountId: account, ausweis: {identity_id: 'agent-a', project: 'quelle', context_epoch: 7}};
const andererAkteur = {...akteur, ausweis: {...akteur.ausweis, identity_id: 'agent-b'}};
const daemon = {hostname: 'mac-test', daemonId: 'daemon-mac-test-42', tokenHash: 'fixture-hash'};
const quellzugang = async nachweis => nachweis.quellprojekt === 'quelle' &&
  nachweis.identity_id === akteur.ausweis.identity_id && nachweis.account_id === account;
const eingabe = {quellprojekt: 'quelle', ziel: {projekt: 'ausfuehrung', hostname: daemon.hostname},
  akteur, auswahl: {dateien: ['ausgewaehlt.ts']}};

before(async () => {
  await db.connect();
  assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name, 'synapse_test');
  await db.query(`
    CREATE TEMP TABLE auth_accounts (id uuid PRIMARY KEY, gesperrt boolean NOT NULL DEFAULT false);
    CREATE TEMP TABLE auth_tokens (token_hash text PRIMARY KEY, kind text, scope text, account_id uuid, expires_at timestamptz);
    CREATE TEMP TABLE agent_identitaeten (id text PRIMARY KEY, project text, status text, context_epoch int, account_id uuid);
    CREATE TEMP TABLE daemon_restore_host_bindings (token_hash text PRIMARY KEY, hostname text);
    CREATE TEMP TABLE projects (name text, enabled boolean, hostname text, path text, last_access timestamptz DEFAULT now());
    CREATE TEMP TABLE shell_jobs (LIKE public.shell_jobs INCLUDING ALL);
    CREATE TEMP TABLE daemon_host_heartbeats (project text, hostname text, last_seen timestamptz);
    CREATE TEMP TABLE daemon_heartbeats (project text, hostname text, last_seen timestamptz);
    INSERT INTO daemon_host_heartbeats VALUES ('ausfuehrung','mac-test',clock_timestamp());
    CREATE TEMP TABLE code_files (project text, file_path text, content text, deleted_at timestamptz, PRIMARY KEY(project, file_path));
    CREATE TEMP TABLE asset_files (project text, file_path text, deleted_at timestamptz, PRIMARY KEY(project, file_path));
  `);
  const mirror = await readFile(new URL('../src/db/schema-sql/197_teilprojekt_freigaben.sql', import.meta.url), 'utf8');
  assert.equal(TEILPROJEKT_FREIGABE_SCHEMA_SQL.trim(), mirror.trim());
  // Die Tabellen des Testlaufs einschließlich der Freigabetabelle bleiben sitzungslokal.
  const schema = TEILPROJEKT_FREIGABE_SCHEMA_SQL.replace('CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE IF NOT EXISTS');
  await db.query(schema);
  await db.query(schema);

  await db.query('INSERT INTO auth_accounts (id) VALUES ($1)', [account]);
  await db.query("INSERT INTO auth_tokens VALUES ($1,'service','daemon',$2,NULL)", [daemon.tokenHash, account]);
  await db.query('INSERT INTO daemon_restore_host_bindings VALUES ($1,$2)', [daemon.tokenHash, daemon.hostname]);
  await db.query("INSERT INTO agent_identitaeten VALUES ('agent-a','quelle','aktiv',7,$1),('agent-b','quelle','aktiv',7,$1)", [account]);
  await db.query(`
    INSERT INTO projects VALUES ('quelle',true,'quelle-pc','/quelle'),('ausfuehrung',true,'mac-test','/ausfuehrung');
    INSERT INTO code_files VALUES ('quelle','ausgewaehlt.ts','ausgewählt',NULL),('quelle','fremd.ts','ausgeschlossen',NULL);
  `);
});

after(async () => db.end());

async function job(hostname = daemon.hostname, freigabeId = null) {
  const id = randomUUID();
  await db.query("INSERT INTO shell_jobs (id,project,command,status,target_hostname,teilprojekt_freigabe_id) VALUES ($1,'ausfuehrung','fixture','pending',$2,$3)",
    [id, hostname, freigabeId]);
  return id;
}

test('Freigabe setzt Quellrecht und eindeutigen Ziel-Token voraus', async () => {
  await assert.rejects(erstelleTeilprojektFreigabe(eingabe, async () => false, db), {code: 'freigabe_verboten'});
  await assert.rejects(erstelleTeilprojektFreigabe({...eingabe, ziel: {...eingabe.ziel, hostname: 'fremd'}}, quellzugang, db),
    {code: 'freigabe_ziel_nicht_eindeutig'});
  await db.query("INSERT INTO auth_tokens VALUES ('zweiter-hash','service','daemon',$1,NULL)", [account]);
  await db.query("INSERT INTO daemon_restore_host_bindings VALUES ('zweiter-hash','mac-test')");
  try {
    await assert.rejects(erstelleTeilprojektFreigabe(eingabe, quellzugang, db), {code: 'freigabe_ziel_nicht_eindeutig'});
  } finally {
    await db.query("DELETE FROM daemon_restore_host_bindings WHERE token_hash = 'zweiter-hash'");
    await db.query("DELETE FROM auth_tokens WHERE token_hash = 'zweiter-hash'");
  }
});

test('Nur derselbe Ausweis kann an einen passenden frischen Job binden', async () => {
  const {freigabe_id: freigabeId} = await erstelleTeilprojektFreigabe(eingabe, quellzugang, db);
  const jobId = await job(daemon.hostname, freigabeId);
  const andererHost = await job('fremd', freigabeId);
  await assert.rejects(bindeTeilprojektFreigabeAnJob(db, {freigabeId, jobId, akteur: andererAkteur}), {code: 'freigabe_verboten'});
  await assert.rejects(bindeTeilprojektFreigabeAnJob(db, {freigabeId, jobId: andererHost, akteur}), {code: 'freigabe_verboten'});
  await bindeTeilprojektFreigabeAnJob(db, {freigabeId, jobId, akteur});
  await assert.rejects(bindeTeilprojektFreigabeAnJob(db, {freigabeId, jobId: await job(daemon.hostname, freigabeId), akteur}),
    {code: 'freigabe_verboten'});
});

test('Abruf gilt für aktiven Claim, gebundenen Token und gespeicherten Pfad', async () => {
  const {freigabe_id: freigabeId} = await erstelleTeilprojektFreigabe(eingabe, quellzugang, db);
  const jobId = await job(daemon.hostname, freigabeId);
  await bindeTeilprojektFreigabeAnJob(db, {freigabeId, jobId, akteur});
  const manifest = (wer = daemon, id = jobId, zugang = quellzugang) => leseTeilprojektManifestFuerJob(id, wer, zugang, db);
  await assert.rejects(manifest(), {code: 'freigabe_verboten'});
  await db.query("UPDATE shell_jobs SET status='running', claimed_by=$2 WHERE id=$1", [jobId, daemon.daemonId]);
  assert.deepEqual((await manifest()).eintraege.map(e => e.pfad), ['ausgewaehlt.ts']);
  assert.deepEqual(await leseTeilprojektBytesFuerJob(jobId, 'ausgewaehlt.ts', daemon, quellzugang, db), Buffer.from('ausgewählt'));
  // E4: Nach dem ersten Abruf kann der Zugang entfallen. Kein weiterer Lesezugriff.
  for (const [grund, sperre, reset] of [
    ['Account', 'UPDATE pg_temp.auth_accounts SET gesperrt=true', 'UPDATE pg_temp.auth_accounts SET gesperrt=false'],
    ['Epoche', 'UPDATE pg_temp.agent_identitaeten SET context_epoch=8', 'UPDATE pg_temp.agent_identitaeten SET context_epoch=7'],
  ]) {
    await db.query(sperre);
    try {
      await assert.rejects(leseTeilprojektBytesFuerJob(jobId, 'ausgewaehlt.ts', daemon, quellzugang, db),
        {code:'freigabe_verboten'}, 'P22-T357 E4 teilprojekt-freigabe.ts ' + grund + ' Job ' + jobId);
    } finally { await db.query(reset); }
  }
  await assert.rejects(manifest({...daemon, tokenHash: 'anderer-token-gleicher-host'}), {code: 'freigabe_verboten'});
  await assert.rejects(manifest({...daemon, daemonId: 'daemon-mac-test-43'}), {code: 'freigabe_verboten'});
  await assert.rejects(manifest(daemon, await job()), {code: 'freigabe_verboten'});
  await assert.rejects(manifest(daemon, jobId, async () => false), {code: 'freigabe_verboten'});
  await assert.rejects(leseTeilprojektBytesFuerJob(jobId, 'fremd.ts', daemon, quellzugang, db), {code: 'pfad_nicht_freigegeben'});
  await db.query('UPDATE teilprojekt_freigaben SET gueltig_bis = clock_timestamp() WHERE id=$1', [freigabeId]);
  await assert.rejects(manifest(), {code: 'freigabe_verboten'});
});

test('P22-T357 shell-queue.ts enqueueShellJob: nur frischer Vertrag, atomare Bindung, Ablauf vor Claim', async t => {
  await db.query("UPDATE shell_jobs SET status='done' WHERE status='pending'");
  const verbindung = {
    query: (...args) => db.query(...args),
    connect: async () => ({query: (...args) => db.query(...args), release() {}}),
  };
  await mitLesePool(verbindung, async () => {
    const args = {project: eingabe.ziel.projekt, hostname: daemon.hostname, target: 'local', command: TEILPROJEKT_JOB_BEFEHL};
    const anzahl = async () => (await db.query('SELECT count(*)::int AS n FROM shell_jobs')).rows[0].n;
    const vorher = await anzahl();
    await assert.rejects(enqueueShellJob({...args, teilprojekt: {freigabeId: randomUUID(), akteur}}), {code: 'freigabe_verboten'});
    assert.equal(await anzahl(), vorher, 'fehlgeschlagene Bindung hinterlässt keinen Job');

    const {freigabe_id: freigabeId} = await erstelleTeilprojektFreigabe(eingabe, quellzugang, db);
    // Q3: Vorschau hält die Freigabe bei fehlendem Vertrag unbenutzt.
    const fehlt = async grund => {
      const label = 'P22-T357 teilprojekt-freigabe.ts pruefeTeilprojektVertrag ' + grund;
      await assert.rejects(enqueueShellJob({...args, teilprojekt: {freigabeId, akteur}}), {code: 'teilprojekt_vertrag_fehlt'}, label);
      assert.equal(await anzahl(), vorher, label + ' kein Job');
    };
    const melde = () => merkeTeilprojektVertrag(daemon.hostname, [args.project], daemon.tokenHash);
    await fehlt('Alt-Daemon');
    merkeTeilprojektVertrag('anderer-host', [args.project], daemon.tokenHash);
    await fehlt('falscher Rechner');
    merkeTeilprojektVertrag(daemon.hostname, [args.project], 'anderer-token');
    await fehlt('falscher Daemon');
    merkeTeilprojektVertrag(daemon.hostname, ['fremd'], daemon.tokenHash);
    await fehlt('anderes Projekt');
    melde();
    merkeTeilprojektVertrag(daemon.hostname, [args.project], daemon.tokenHash, false);
    await fehlt('Vertrag zurückgezogen');
    melde();
    const jetzt = Date.now();
    const uhr = t.mock.method(Date, 'now', () => jetzt + 3600000);
    try { await fehlt('alte Meldung'); } finally { uhr.mock.restore(); }
    melde();
    // E7: Ein zweiter Daemon darf die frische erste Meldung weder ersetzen noch löschen.
    merkeTeilprojektVertrag(daemon.hostname, ['fremd'], 'zweiter');
    merkeTeilprojektVertrag(daemon.hostname, [], 'zweiter', false);
    merkeTeilprojektVertrag(daemon.hostname, ['fremd'], 'dritter');
    const {id} = await enqueueShellJob({...args, teilprojekt: {freigabeId, akteur}});
    const label = 'P22-T357 E5/E7 shell-queue.ts / tool-args-schwaerzen.ts Job ' + id;
    const anzeige = await getShellJobById(id, {anzeige:'full'});
    assert.ok(anzeige && !('teilprojekt_freigabe_id' in anzeige), label + ' get');
    const history = await getShellJobs({project: args.project, limit: 20});
    assert.ok(history.some(z => z.id === id), label + ' history vorhanden');
    for (const wert of [JSON.stringify(history), toolArgsVorschau({teilprojekt:{freigabe_id:freigabeId}}),
      schwaerzeToolLogText(JSON.stringify({success:true,freigabe_id:freigabeId}))]) {
      assert.equal(wert.includes(freigabeId), false, label + ' keine Klartextfreigabe');
    }
    assert.equal((await db.query('SELECT shell_job_id FROM teilprojekt_freigaben WHERE id=$1', [freigabeId])).rows[0].shell_job_id, id);

    const claim = token => claimPendingShellJob(args.project, daemon.daemonId, daemon.hostname, token);
    assert.equal(await claim(undefined), null, 'Alt-Daemon ohne Teilprojekt-Vertrag');
    assert.equal(await claim('anderer-token'), null, 'anderer Token auf demselben Host');
    assert.equal((await claim(daemon.tokenHash))?.id, id);

    const {freigabe_id: verfallen} = await erstelleTeilprojektFreigabe(eingabe, quellzugang, db);
    await enqueueShellJob({...args, teilprojekt: {freigabeId: verfallen, akteur}});
    await db.query('DELETE FROM teilprojekt_freigaben WHERE id=$1', [verfallen]);
    assert.equal(await claim(daemon.tokenHash), null, 'entzogene Freigabe fällt nicht in die normale Queue zurück');

    // Q2: Auch bei gelöschter Freigabe kein vierstündiges Warten. Normale Jobs bleiben pending.
    const {freigabe_id: alt} = await erstelleTeilprojektFreigabe(eingabe, quellzugang, db);
    await enqueueShellJob({...args, teilprojekt: {freigabeId: alt, akteur}});
    await db.query('UPDATE teilprojekt_freigaben SET gueltig_bis=clock_timestamp() WHERE id=$1', [alt]);
    const normal = await enqueueShellJob({...args, command: 'echo fixture', force: true});
    assert.equal(await expirePendingShellJobs(), 2, 'P22-T357 shell-queue.ts Ablauf und Entzug');
    const ergebnis = await db.query('SELECT status, error FROM shell_jobs WHERE teilprojekt_freigabe_id IN ($1,$2)', [alt, verfallen]);
    assert.deepEqual(ergebnis.rows, [1,2].map(() => ({status:'rejected', error:'freigabe_abgelaufen'})),
      'P22-T357 shell-queue.ts expirePendingShellJobs Ablauf und Entzug');
    assert.equal((await claim(undefined))?.id, normal.id, 'gewöhnlicher Job bleibt für Alt-Daemons verfügbar');
  });
});


const lauf = 'P22-T357 teilprojekt-freigabe.ts / shell-queue.ts / teilprojekt-abruf.ts / teilprojekt-cli.ts';
test(lauf + ' Vorschau, Claim, Holen, Inventar, Entfernen', {timeout: 60000}, async () => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 't357-kette-')));
  const config = path.join(home, 'config');
  const workspace = path.join(home, 'dev');
  const env = {HOME:home, USERPROFILE:home, SYNAPSE_DAEMON_CONFIG_DIR:config, SYNAPSE_WORKSPACE_ROOT:workspace};
  const vorher = {...process.env};
  let app, abmelden;
  try {
    Object.assign(process.env, env);
    delete process.env.DATABASE_URL;
    delete process.env.SYNAPSE_DATABASE_URL;
    assert.equal(homedir(), home, lauf + ' isoliertes HOME');
    await mkdir(config);
    const cfg = path.join(config,'config.json');
    await writeFile(cfg, JSON.stringify({projekte:[]}));
    const {buildApi} = await import('../../file-watcher-daemon-ts/dist/api.js');
    const {meldeTeilprojektDienst, starteTeilprojektAbruf} = await import('../../file-watcher-daemon-ts/dist/teilprojekt-abruf.js');
    const cli = fileURLToPath(new URL('../../file-watcher-daemon-ts/dist/teilprojekt-cli.js', import.meta.url));
    const aufruf = async (...args) => {
      const {stdout} = await promisify(execFile)(process.execPath, [cli, ...args], {
        cwd:home, env:{...env, ...(vorher.SystemRoot ? {SystemRoot:vorher.SystemRoot} : {})}, timeout:15000,
      });
      return JSON.parse(stdout);
    };
    app = buildApi({manager:{statusAll:()=>({projekte:[]})}});
    await app.listen({host:'127.0.0.1', port:0});
    const port = app.server.address().port;
    abmelden = meldeTeilprojektDienst(port, () => [workspace]);

    // 45494: Echte Freigabe und Queue auf derselben TEMP-Verbindung. Keine fremden Jobs.
    await db.query("UPDATE pg_temp.shell_jobs SET status='done' WHERE status IN ('pending','running')");
    await db.query('UPDATE pg_temp.daemon_host_heartbeats SET last_seen=clock_timestamp()');
    const project = eingabe.ziel.projekt;
    const v = await erstelleTeilprojektFreigabe(eingabe, quellzugang, db);
    assert.deepEqual(v.eintraege.map(d=>d.pfad), ['ausgewaehlt.ts'], lauf+' Auswahl');
    assert.deepEqual((await aufruf('inventar')).auszuege, [], lauf+' Vorschau ohne Ablage');
    const query = (...args) => db.query(...args);
    const id = await mitLesePool({query, connect:async()=>({query, release(){}})}, async () => {
      merkeTeilprojektVertrag(daemon.hostname, [project], daemon.tokenHash);
      const job = await enqueueShellJob({project, hostname:daemon.hostname, target:'local', command:TEILPROJEKT_JOB_BEFEHL,
        teilprojekt:{akteur, freigabeId:v.freigabe_id}});
      const claim = await claimPendingShellJob(project, daemon.daemonId, daemon.hostname, daemon.tokenHash);
      assert.equal(claim?.id, job.id, lauf+' Claim');
      return job.id;
    });
    const label = lauf+' Job '+id;
    // Attrappen nur für Anmeldung, Manager und Servertransport. Alle Leseprüfungen im Freigabekern laufen.
    const zugriffe = [];
    const erg = await starteTeilprojektAbruf({id, daemonId:daemon.daemonId, signal:new AbortController().signal,
      lesen:async pfad => {
        zugriffe.push(pfad);
        if (pfad === undefined) return leseTeilprojektManifestFuerJob(id, daemon, quellzugang, db);
        const bytes = await leseTeilprojektBytesFuerJob(id, pfad, daemon, quellzugang, db);
        return {base64:bytes.toString('base64')};
      }});
    assert.deepEqual(zugriffe, [undefined,'ausgewaehlt.ts',undefined], label+' E4 erneute Prüfung');
    const daten = v.eintraege.map(d=>[d.pfad,d.sha256,d.groesse]);
    const sha = createHash('sha256').update(JSON.stringify([eingabe.quellprojekt,daten])).digest('hex');
    assert.equal(erg.manifest_sha256, sha, label+' Vorschau und lokale Kopie');
    assert.equal(erg.dateianzahl, 1, label+' Dateizahl');
    assert.equal(erg.quellbytes, Buffer.byteLength('ausgewählt'), label+' UTF-8');
    assert.equal(await readFile(path.join(erg.pfad,'ausgewaehlt.ts'),'utf8'), 'ausgewählt', label+' Inhalt');
    await assert.rejects(readFile(path.join(erg.pfad,'fremd.ts')), {code:'ENOENT'}, label+' keine fremde Datei');
    const liste = await aufruf('inventar');
    assert.deepEqual(liste.auszuege.map(a=>a.auszug_id), [erg.auszug_id], label+' Inventar');
    // Löschen braucht die Bestätigung aus der Vorschau für exakt diesen Auszug.
    const args = ['entfernen', eingabe.quellprojekt, erg.auszug_id, '--port', String(port)];
    const p = await aufruf(...args);
    assert.equal(p.entfernt, false, label+' Entfernungsvorschau');
    assert.equal((await aufruf(...args,'--bestaetigung',p.bestaetigung)).entfernt, true, label+' entfernt');
    const danach = await aufruf('inventar');
    assert.deepEqual(danach.auszuege, [], label+' leer');
    assert.deepEqual(danach.reste, [], label+' keine Reste');
    assert.deepEqual(JSON.parse(await readFile(cfg,'utf8')), {projekte:[]}, label+' keine Registrierung');
    console.log(label+' Dateien=1 Bytes='+erg.quellbytes+' Inventar=1 entfernt=1 Reste=0');
  } finally {
    abmelden?.();
    await app?.close();
    for (const k of [...Object.keys(env),'DATABASE_URL','SYNAPSE_DATABASE_URL']) {
      if (vorher[k] === undefined) delete process.env[k];
      else process.env[k] = vorher[k];
    }
    await rm(home, {recursive:true, force:true});
  }
});