#!/usr/bin/env node
/**
 * P29-T3 S1-Rest: Probelauf fuer Katalog-CLIs im WEGWERF-Container (Koordinator-Entscheidung 44566 Punkt 2: echter Download ja,
 * im Wegwerf-Container, nacheinander, nicht bei hoher Unraid-Last). Misst statt zu glauben: ersetzt die Web-/Modellwissen-Angaben
 * (Beleg W/K) des Katalogs durch Messwerte und liefert sie als EIN JSON-Bericht auf stdout (kein DB-Zugang, kein Schreiben ausserhalb
 * der eigenen Wegwerf-Verzeichnisse unter os.tmpdir()).
 *
 * Je CLI aus der Daemon-Allow-List (cli-katalog-allowlist.js, nur art 'npm' wird installiert):
 *   1. `synapse-runtime cli update <cli> <ziel>` in einem eigenen Wegwerf-HOME (derselbe Installer wie im Betrieb)
 *   2. installierte Version, Einstieg, Launcher, Groesse auf der Platte, Installationszeit
 *   3. `<einstieg> --version` und `--help` (nur Anfang), daraus Hinweise auf einen nicht-interaktiven Modus (-p, --print, exec, run ...)
 *   4. Aufraeumen (rm -rf nur des eigenen mkdtemp-Verzeichnisses), ausser --behalten
 * KEIN Login, KEIN Modellaufruf, keine Schluessel.
 *
 * Aufruf (im Wegwerf-Container des NEUEN Images, z. B. docker run --rm --read-only --tmpfs /tmp:size=2g,exec --memory 2g ...):
 *   node /opt/synapse/probelauf-cli.mjs [--nur opencode,qwen] [--ziel latest|x.y.z] [--timeout-min 15] [--behalten]
 * Umgebung (nur Tests): SYNAPSE_RUNTIME_CLI_JS, SYNAPSE_KATALOG_ALLOWLIST_JS.
 * Ergebnis je CLI: status ok|fehler|uebersprungen; ok heisst Installation + --version erfolgreich. Der Katalogstatus 'geprueft'
 * wird NICHT hier gesetzt (Koordinator/Deploy uebernimmt den Bericht).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HEADLESS_MUSTER = [
  ['-p', /(^|\s)-p[,\s=]/m], ['--print', /--print\b/], ['--prompt', /--prompt\b/], ['exec', /(^|\s)exec\s/m], ['run', /(^|\s)run\s/m],
  ['--message', /--message\b/], ['-x', /(^|\s)-x[,\s=]/m], ['--output-format', /--output-format\b/], ['stream-json', /stream-json/], ['acp', /(^|\s)acp\s/m],
  ['serve', /(^|\s)serve\s/m], ['login', /(^|\s)login\b/m],
];

/** Hinweise auf nicht-interaktiven Modus und Anmeldung aus dem Hilfetext (nur Heuristik, ersetzt keine Pruefung der Doku). */
export function headlessHinweise(hilfe) {
  const t = String(hilfe ?? '');
  return HEADLESS_MUSTER.filter(([, re]) => re.test(t)).map(([name]) => name);
}

export function leseArgumente(argv) {
  const o = { nur: null, ziel: 'latest', timeoutMin: 15, behalten: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--behalten') o.behalten = true;
    else if (a === '--nur') o.nur = String(argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--ziel') o.ziel = String(argv[++i] ?? 'latest');
    else if (a === '--timeout-min') { const n = Number(argv[++i]); if (!Number.isFinite(n) || n < 1 || n > 120) throw new Error('--timeout-min muss 1..120 sein'); o.timeoutMin = n; }
    else throw new Error('Unbekanntes Argument: ' + a);
  }
  if (!/^(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?|[A-Za-z][A-Za-z0-9._-]{0,63})$/.test(o.ziel)) throw new Error('--ziel muss eine exakte Version oder ein dist-tag sein');
  return o;
}

function lauf(befehl, args, { env, timeoutMs }) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let kind;
    try { kind = spawn(befehl, args, { env, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ code: 127, stdout: '', stderr: String(e), ms: 0 }); return; }
    let stdout = '', stderr = '';
    kind.stdout.on('data', (d) => { stdout = (stdout + d).slice(-200_000); });
    kind.stderr.on('data', (d) => { stderr = (stderr + d).slice(-200_000); });
    const uhr = setTimeout(() => { try { kind.kill('SIGKILL'); } catch { /* weg */ } }, timeoutMs);
    kind.on('error', (e) => { clearTimeout(uhr); resolve({ code: 127, stdout, stderr: stderr + String(e), ms: Date.now() - t0 }); });
    kind.on('close', (code) => { clearTimeout(uhr); resolve({ code, stdout, stderr, ms: Date.now() - t0 }); });
  });
}

function verzeichnisGroesse(wurzel) {
  let summe = 0;
  const stapel = [wurzel];
  while (stapel.length) {
    const d = stapel.pop();
    let eintraege = [];
    try { eintraege = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of eintraege) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stapel.push(p);
      else { try { summe += fs.lstatSync(p).size; } catch { /* weg */ } }
    }
  }
  return summe;
}

function json(text) { try { return JSON.parse(text); } catch { return null; } }

export async function probiere(cli, spez, o, umgebung) {
  const basisErgebnis = { cli, bin: spez?.bin ?? null, paket: spez?.paket ?? null, quelle: spez?.quelle ?? null };
  if (!spez) return { ...basisErgebnis, status: 'uebersprungen', grund: 'nicht_in_allowlist' };
  if (spez.art !== 'npm') return { ...basisErgebnis, status: 'uebersprungen', grund: 'installer_art_' + spez.art };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'probelauf-' + cli + '-'));
  const basis = path.join(tmp, 'basis'), launcher = path.join(tmp, 'bin');
  const env = { ...process.env, HOME: tmp, SYNAPSE_CLI_PNPM_STORE: path.join(tmp, 'store'), CI: '1', DISABLE_AUTOUPDATER: '1' };
  const layoutArgs = ['--basis', basis, '--launcher-dir', launcher];
  const timeoutMs = o.timeoutMin * 60_000;
  try {
    const inst = await lauf(process.execPath, [umgebung.runtimeCli, 'cli', 'update', cli, o.ziel, ...layoutArgs, '--akteur', 'probelauf'], { env, timeoutMs });
    const instJson = json(inst.stdout);
    if (inst.code !== 0 || instJson?.success === false) {
      return { ...basisErgebnis, status: 'fehler', phase: 'installation', install_ms: inst.ms, fehler: String(instJson?.message ?? (inst.stderr || inst.stdout)).slice(-600) };
    }
    const liste = await lauf(process.execPath, [umgebung.runtimeCli, 'cli', 'list', cli, ...layoutArgs], { env, timeoutMs: 60_000 });
    const inv = json(liste.stdout)?.ergebnis;
    const meta = inv?.installiert?.[0];
    if (!meta) return { ...basisErgebnis, status: 'fehler', phase: 'inventar', install_ms: inst.ms, fehler: 'Nach der Installation ist keine Version installiert' };
    const einstieg = path.join(basis, cli, 'versions', meta.version, meta.einstieg);
    const v = await lauf(einstieg, ['--version'], { env, timeoutMs: 60_000 });
    const h = await lauf(einstieg, ['--help'], { env, timeoutMs: 60_000 });
    const hilfe = (h.stdout + '\n' + h.stderr).slice(0, 20_000);
    const launcherDa = fs.existsSync(path.join(launcher, cli));
    const ok = v.code === 0;
    return {
      ...basisErgebnis, status: ok ? 'ok' : 'fehler', phase: ok ? 'fertig' : 'version', version: meta.version, einstieg: meta.einstieg,
      versionsausgabe: (v.stdout || v.stderr).trim().split('\n')[0]?.slice(0, 200) ?? '', launcher_vorhanden: launcherDa,
      install_ms: inst.ms, groesse_bytes: verzeichnisGroesse(basis), help_exit: h.code, headless_hinweise: headlessHinweise(hilfe),
      hilfe_anfang: hilfe.split('\n').slice(0, 12).join('\n').slice(0, 1200), fehler: ok ? null : String(v.stderr || v.stdout).slice(-300),
    };
  } finally {
    if (!o.behalten) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export async function hauptlauf(argv, env = process.env) {
  const o = leseArgumente(argv);
  const runtimeCli = env.SYNAPSE_RUNTIME_CLI_JS || '/opt/synapse/current/dist/runtime-cli.js';
  const allowJs = env.SYNAPSE_KATALOG_ALLOWLIST_JS || '/opt/synapse/current/dist/cli-katalog-allowlist.js';
  const { KATALOG_ALLOWLIST } = await import(pathToFileURL(allowJs).href);
  const namen = o.nur ?? Object.keys(KATALOG_ALLOWLIST).filter((n) => n !== 'codex');
  const ergebnisse = [];
  for (const cli of namen) ergebnisse.push(await probiere(cli, KATALOG_ALLOWLIST[cli], o, { runtimeCli }));
  let revision = null;
  try { revision = fs.readFileSync('/opt/synapse/REVISION', 'utf8').trim(); } catch { /* ausserhalb des Images */ }
  return {
    schema: 1, erzeugt_am: new Date().toISOString(), node: process.version, image_revision: revision, ziel: o.ziel,
    zusammenfassung: { ok: ergebnisse.filter((e) => e.status === 'ok').length, fehler: ergebnisse.filter((e) => e.status === 'fehler').length, uebersprungen: ergebnisse.filter((e) => e.status === 'uebersprungen').length },
    ergebnisse,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  hauptlauf(process.argv.slice(2)).then(
    (bericht) => { process.stdout.write(JSON.stringify(bericht, null, 2) + '\n'); },
    (err) => { process.stdout.write(JSON.stringify({ schema: 1, fehler: String(err?.message ?? err) }) + '\n'); process.exitCode = 2; },
  );
}
