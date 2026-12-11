#!/usr/bin/env node
/**
 * P29-T3 (Fix-Auftrag Pilot-Rueckweg, thought df0489e4): PFLICHT-Nachweis "zwei echte Daemons im gemeinsamen Container".
 * Startet den Launcher (runtime-multi.js, standardmaessig ueber den Symlinkpfad /opt/synapse/current/... wie die Container-Spez) mit
 * SYNAPSE_RUNTIME_NAMES=claude,codex gegen eine FAKE-API auf 127.0.0.1 und prueft, dass BEIDE echten Runtime-Daemons
 *   - starten (Launcher beendet sich nicht still: Symlink-Befund),
 *   - je ihr EIGENES config.json lesen (SYNAPSE_DAEMON_CONFIG_DIR) und sich mit ihrem eigenen Token an der API melden,
 *   - keinen fremden/unbekannten Token benutzen.
 * Kein Docker, kein DB-Zugang, kein echter Token; alles unter einem eigenen mkdtemp-Verzeichnis (am Ende geloescht).
 * GRENZE: Die Fake-API beweist das Verhalten der Daemons, NICHT die serverseitige Bindung (daemon_restore_host_bindings) - die prueft
 * claude-deploy danach mit der echten API (Zugang je Runtime ausstellen, api_verbunden).
 * Aufruf (im Wegwerf-Container des Images, Test-Runtimes sind hier nur die Namen im Test, keine DB-Zeilen):
 *   node /opt/synapse/zweidaemon-test.mjs [--multi /opt/synapse/current/dist/runtime-multi.js] [--sekunden 60]
 * Ausgabe: EIN JSON-Bericht; Exit 0 = ok, 1 = nicht ok, 2 = Aufruf-/Skriptfehler.
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const NAMEN = ['claude', 'codex'];

export function leseArgumente(argv) {
  const o = { multi: '/opt/synapse/current/dist/runtime-multi.js', sekunden: 60 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--multi') o.multi = String(argv[++i] ?? '');
    else if (argv[i] === '--sekunden') { const n = Number(argv[++i]); if (!Number.isFinite(n) || n < 5 || n > 600) throw new Error('--sekunden muss 5..600 sein'); o.sekunden = n; }
    else throw new Error('Unbekanntes Argument: ' + argv[i]);
  }
  if (!o.multi) throw new Error('--multi fehlt');
  return o;
}

export async function zweiDaemonTest(o) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zweidaemon-'));
  const home = path.join(tmp, 'home');
  const tokens = Object.fromEntries(NAMEN.map((n) => [n, 'test-' + n + '-' + crypto.randomBytes(8).toString('hex')]));
  const gesehen = Object.fromEntries(NAMEN.map((n) => [n, { anfragen: 0, pfade: new Set(), daemon_ids: new Set() }]));
  const fremd = { anfragen: 0 };
  let log = '';
  let kind = null;
  const server = http.createServer((req, res) => {
    const tok = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const rt = NAMEN.find((n) => tokens[n] === tok);
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => {
      if (!rt) { fremd.anfragen++; res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":"unbekannter_token"}'); return; }
      const g = gesehen[rt];
      g.anfragen++;
      g.pfade.add(req.method + ' ' + String(req.url).split('?')[0]);
      const m = /daemon[_-]?id"?[=:\s"]*([A-Za-z0-9._-]+)/.exec(String(req.url) + ' ' + body);
      if (m) g.daemon_ids.add(m[1]);
      setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"success":true,"jobs":[],"job":null}'); }, 400);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  for (const n of NAMEN) {
    const dir = path.join(home, '.synapse', 'file-watcher', n);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ synapse_api_url: 'http://127.0.0.1:' + port, synapse_api_token: tokens[n] }), { mode: 0o600 });
  }
  const env = { ...process.env, HOME: home, SYNAPSE_RUNTIME_NAMES: NAMEN.join(','), SYNAPSE_RUNTIME_HOST: 'synapse-runtime-cli',
    SYNAPSE_RUNTIME_STATE_DIR: path.join(tmp, 'state'), SYNAPSE_RUNTIME_RUN_DIR: path.join(tmp, 'run'), SYNAPSE_RUNTIME_CLI_BUNDLE: path.join(tmp, 'kein-bundle'),
    SYNAPSE_RUNTIME_CLI_AUTOUPDATE: '0', SYNAPSE_CLI_BASIS: path.join(tmp, 'cli'), SYNAPSE_CLI_LAUNCHER_DIR: path.join(tmp, 'bin') };
  delete env.SYNAPSE_RUNTIME_NAME; delete env.SYNAPSE_DAEMON_CONFIG_DIR;
  const t0 = Date.now();
  let beendetFrueh = null;
  kind = spawn(process.execPath, [o.multi], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  kind.stdout.on('data', (d) => { log = (log + d).slice(-12_000); });
  kind.stderr.on('data', (d) => { log = (log + d).slice(-12_000); });
  kind.on('exit', (code, signal) => { if (!beendetFrueh) beendetFrueh = { code, signal, nach_ms: Date.now() - t0 }; });
  const beide = () => NAMEN.every((n) => gesehen[n].anfragen > 0);
  while (Date.now() - t0 < o.sekunden * 1000 && !beide() && !beendetFrueh) await new Promise((r) => setTimeout(r, 400));
  // Snapshot VOR dem eigenen Aufraeumen: ein Exit nach unserem SIGTERM ist kein fruehes Ende.
  const frueh = beendetFrueh;
  const ok = beide() && fremd.anfragen === 0 && !frueh;
  const bis = Date.now() - t0;
  const lebtNoch = !frueh;
  // Aufraeumen: Launcher beenden (reicht SIGTERM an die Kinder weiter), notfalls hart; nur das eigene mkdtemp-Verzeichnis loeschen.
  if (lebtNoch) {
    kind.kill('SIGTERM');
    await new Promise((r) => { const t = setTimeout(() => { try { kind.kill('SIGKILL'); } catch { /* weg */ } r(); }, 25_000); kind.on('exit', () => { clearTimeout(t); r(); }); });
  }
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
  return {
    schema: 1, ok, multi: o.multi, node: process.version, dauer_ms: bis, launcher_beendet_frueh: frueh,
    gesehen: Object.fromEntries(NAMEN.map((n) => [n, { anfragen: gesehen[n].anfragen, pfade: [...gesehen[n].pfade].sort(), daemon_ids: [...gesehen[n].daemon_ids].sort() }])),
    fremde_token_anfragen: fremd.anfragen,
    launcher_zeilen: log.split('\n').filter((z) => z.includes('[runtime-multi]')).slice(0, 20),
    log_ende: ok ? undefined : log.slice(-3000),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let o;
  try { o = leseArgumente(process.argv.slice(2)); } catch (e) { process.stdout.write(JSON.stringify({ schema: 1, fehler: String(e.message) }) + '\n'); process.exit(2); }
  zweiDaemonTest(o).then((b) => { process.stdout.write(JSON.stringify(b, null, 2) + '\n'); process.exit(b.ok ? 0 : 1); },
    (e) => { process.stdout.write(JSON.stringify({ schema: 1, fehler: String(e?.message ?? e) }) + '\n'); process.exit(2); });
}
