/**
 * P22-T357 V5 (45279, 897a539e): Paket-Bin teilprojekt-cli.ts und lokale Route
 * api.ts /teilprojekt/wurzel-pruefen. Nur Wegwerf-HOME, Managerattrappe und
 * Loopback auf freiem Port, keine DB, kein installierter Daemon oder Browser.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const exec = promisify(execFile);
const label = 'P22-T357 teilprojekt-cli.ts / api.ts wurzel-pruefen';
test(label + ' Paketeinstieg, lokale Grenzen und bestätigtes Entfernen', async t => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'p22-t357-cli-')));
  const config = path.join(home, 'config');
  const workspace = path.join(home, 'workspace');
  const env = {HOME: home, USERPROFILE: home, SYNAPSE_DAEMON_CONFIG_DIR: config, SYNAPSE_WORKSPACE_ROOT: workspace};
  const vorher = {...process.env};
  let app;
  try {
    Object.assign(process.env, env);
    delete process.env.DATABASE_URL;
    delete process.env.SYNAPSE_DATABASE_URL;
    assert.equal(homedir(), home, label + ' isoliertes Home');
    await mkdir(config);
    const cfg = path.join(config, 'config.json');
    await writeFile(cfg, JSON.stringify({projekte: []}));
    const pkg = new URL('../package.json', import.meta.url);
    const bin = JSON.parse(await readFile(pkg, 'utf8')).bin['synapse-teilprojekt'];
    assert.equal(bin.replace(/^\.\//, ''), 'dist/teilprojekt-cli.js', label + ' bin');
    const cli = fileURLToPath(new URL(bin, pkg));
    const aufruf = async (...args) => {
      const {stdout} = await exec(process.execPath, [cli, ...args], {
        cwd: home, env: {...env, ...(vorher.SystemRoot ? {SystemRoot: vorher.SystemRoot} : {})}, timeout: 15000,
      });
      return JSON.parse(stdout);
    };
    // --help und Inventar funktionieren ohne Daemon, auch vor dem ersten Auszug.
    assert.match((await aufruf('--help')).hilfe.join(' '), /inventar.*entfernen/, label);
    assert.deepEqual((await aufruf('inventar')).auszuege, [], label + ' vor erstem Abruf');
    const {buildApi} = await import('../dist/api.js');
    const {legeTeilprojektAuszugAb, teilprojektWurzel} = await import('../dist/teilprojekt-inventar.js');
    const wurzel = teilprojektWurzel();
    assert.equal(wurzel, path.join(home, 'synapse-teile'), label);
    const aktiv = [];
    app = buildApi({manager: {statusAll: () => ({projekte: aktiv})}});
    const url = '/teilprojekt/wurzel-pruefen';
    const probe = async (extra = {}) => (await app.inject({method:'POST', url, payload:{wurzel}, ...extra})).statusCode;
    assert.equal(await probe({remoteAddress:'192.0.2.1'}), 403, label + ' fremder Rechner');
    assert.equal(await probe({headers:{origin:'https://example.invalid'}}), 403, label + ' Browser');
    assert.equal(await probe({payload:{wurzel: home}}), 403, label + ' falsche Wurzel');
    assert.equal(await probe({headers:{'content-type':'text/plain'},payload:'text'}), 415, label + ' nur JSON');
    aktiv.push({pfad: path.join(wurzel, 'aktiv')});
    assert.equal(await probe(), 409, label + ' aktives Projekt');
    aktiv.length = 0;
    await writeFile(cfg, JSON.stringify({projekte:[{name:'aus',pfad:wurzel,enabled:false}]}));
    assert.equal(await probe(), 409, label + ' registriertes inaktives Projekt');
    await writeFile(cfg, JSON.stringify({projekte: []}));
    assert.equal(await probe(), 200, label + ' freie Wurzel');

    // T6 (c3928036): Die Start-Defaults sind keine Freigabe zum Löschen.
    const gesperrt = async grund => {
      const antwort = await app.inject({method:'POST', url, payload:{wurzel}});
      assert.equal(antwort.statusCode, 409, label + ' T6 ' + grund);
      assert.deepEqual(antwort.json(), {success:false, error:'teilprojekt_wurzel_nicht_pruefbar', grund},
        label + ' T6 nur fester Grund ' + grund);
    };
    await writeFile(cfg, '{"defekt":TESTWERT}');
    await gesperrt('json');
    assert.deepEqual((await aufruf('inventar')).auszuege, [], label + ' T6 Inventar ohne Konfiguration');
    await writeFile(cfg, JSON.stringify({projekte:{}}));
    await gesperrt('projektliste');
    await writeFile(cfg, JSON.stringify({projekte:[{name:'unvollstaendig'}]}));
    await gesperrt('projektpfad');
    await writeFile(cfg, JSON.stringify({projekte:[],workspace_root:wurzel}));
    assert.equal(await probe(), 409, label + ' T6 registrierter Workspace trotz Umgebung');
    await rm(cfg);
    await mkdir(cfg);
    await gesperrt('dateityp');
    await rm(cfg, {recursive:true});
    if (process.platform !== 'win32') {
      await symlink(path.join(config, 'fehlend'), cfg);
      await gesperrt('dateityp');
      await rm(cfg);
    }
    assert.equal(await probe(), 200, label + ' T6 ENOENT');
    aktiv.push({pfad:wurzel});
    assert.equal(await probe(), 409, label + ' T6 Manager bleibt bei ENOENT wirksam');
    aktiv.length = 0;
    await writeFile(cfg, JSON.stringify({projekte: []}));
    // EACCES auch unter root reproduzierbar, nur für genau diese Testdatei.
    const lesen = fs.readFileSync;
    const mock = t.mock.method(fs, 'readFileSync', (datei, ...rest) => {
      if (datei === cfg) throw Object.assign(new Error('TESTWERT'), {code:'EACCES'});
      return lesen(datei, ...rest);
    });
    try {
      syncBuiltinESMExports();
      await gesperrt('lesefehler');
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(await probe(), 200, label + ' T6 wieder lesbar');

    // Das CLI liest keine Zugangsdaten. Nur die isolierte Attrappe sieht die Wurzel.
    await app.listen({host: '127.0.0.1', port: 0});
    const port = String(app.server.address().port);
    const id = randomUUID();
    const projekt = 'fixture';
    const bytes = Buffer.from('Test');
    await legeTeilprojektAuszugAb({wurzel, projekt, auszug_id: id, ueberwachtePfade: [workspace],
      dateien: [{pfad: 'lib/test.ts', groesse: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')}],
      liesBytes: async () => bytes});
    assert.equal((await aufruf('inventar')).auszuege[0].auszug_id, id, label + ' Inventar');
    const args = ['entfernen', projekt, id, '--port', port];
    const v = await aufruf(...args);
    assert.equal(v.entfernt, false, label + ' Vorschau ' + id);
    assert.match(v.hinweis, /Tests und Installationen/, label + ' V4');
    const ergebnis = await aufruf(...args, '--bestaetigung', v.bestaetigung);
    assert.equal(ergebnis.entfernt, true, label + ' bestätigt ' + id);
    assert.deepEqual((await aufruf('inventar')).auszuege, [], label + ' nach Entfernen');
  } finally {
    await app?.close();
    for (const k of [...Object.keys(env), 'DATABASE_URL', 'SYNAPSE_DATABASE_URL']) {
      if (vorher[k] === undefined) delete process.env[k];
      else process.env[k] = vorher[k];
    }
    await rm(home, {recursive:true, force:true});
  }
});
