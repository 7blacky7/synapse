'use strict';

const { randomUUID } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { basename, dirname, isAbsolute, join, relative, resolve, sep } = require('node:path');

const LeseBefehle = new Set(['cat', 'head', 'tail', 'less', 'ls', 'pwd', 'rg', 'grep', 'stat', 'wc', 'diff', 'realpath', 'jq']);
const GitLesen = new Set(['diff', 'status', 'log', 'show', 'ls-files', 'rev-parse']);
const Trennzeichen = /^(?:&&|\|\||[;|&\n()])$/;
const ShellToken = /"(?:\\.|[^"\\])*"|'[^']*'|&&|\|\||(?:\d+)?(?:>>?|<)&(?:\d+|-)|&>>?|(?:\d+)?(?:>>|>\||>|<)|[;|&\n()]|(?:\\.|[^\\\s"'<>|&;()])+/g;
const DeskriptorUmleitung = /^\d*(?:>>?|<)&(?:\d+|-)$/;
const AusgabeUmleitung = /^(?:\d*|&)(?:>>|>\||>)$/;

function physischerPfad(pfad) {
  if (existsSync(pfad)) return realpathSync(pfad);
  const eltern = dirname(pfad);
  return eltern === pfad ? pfad : resolve(physischerPfad(eltern), basename(pfad));
}

function projektPfad(root, cwd, pfad) {
  if (typeof pfad !== 'string' || !pfad || /[\x00-\x1f]/.test(pfad)) return null;
  try {
    const rel = relative(root, physischerPfad(resolve(cwd, pfad)));
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) return null;
    return rel.split(sep).join('/');
  } catch {
    return null;
  }
}

function woertlich(token) {
  if (token.startsWith("'")) return token.slice(1, -1);
  if (token.startsWith('"')) return token.slice(1, -1).replace(/\\(["\\])/g, '$1');
  return token.replace(/\\(.)/g, '$1');
}

// Bash liefert einen Befehl, keine Dateiliste. Nur statisch erkennbare Projektpfade weitergeben,
// nie den Befehl selbst. Relative Pfade nach einem expliziten cd werden mit erfasst.
function bashPfade(root, start, command) {
  const pfade = new Set();
  let cwd = start;
  let schreibt = false;
  let befehl = [];
  function merke(pfad) {
    const rel = projektPfad(root, cwd, pfad);
    if (rel && existsSync(resolve(root, rel.split('/')[0]))) pfade.add(rel);
  }
  function abschnitt() {
    if (!befehl.length) return;
    const kommando = basename(befehl[0]);
    merke(cwd);
    const args = [];
    let dateiAusgabe = false;
    for (let i = 1; i < befehl.length; i++) {
      const token = befehl[i];
      if (DeskriptorUmleitung.test(token)) continue;
      if (AusgabeUmleitung.test(token)) {
        const ziel = befehl[++i];
        if (ziel && ziel !== '/dev/null') {
          merke(ziel);
          dateiAusgabe = true;
        }
        continue;
      }
      args.push(token);
      const arg = token.startsWith('--') ? token.split('=').slice(1).join('=') : token;
      if (!arg || arg.startsWith('-') || arg.includes('://')) continue;
      const dynamisch = arg.search(/[$*?{\[]/);
      if (dynamisch >= 0) {
        const prefix = arg.slice(0, dynamisch);
        const ordner = prefix.slice(0, prefix.lastIndexOf('/') + 1);
        if (ordner) merke(ordner);
      } else if (arg.includes('/') || existsSync(resolve(cwd, arg))) merke(arg);
    }
    const liest = (LeseBefehle.has(kommando) && !(kommando === 'rg' && args.some(a => a.startsWith('--pre'))))
      || (kommando === 'sed' && args.some(a => a === '-n' || a === '--quiet' || a === '--silent') &&
        !args.some(a => /^-i|^--in-place|^-[a-zA-Z]*i/.test(a)))
      || (kommando === 'find' && !args.some(a => /^(?:-delete|-exec|-execdir|-ok|-okdir|-fprint|-fprint0|-fprintf)$/.test(a)))
      || (kommando === 'git' && GitLesen.has(args[0]) && !args.some(a => a === '--output' || a.startsWith('--output=')));
    if (kommando === 'cd' && args.length === 1 && !dateiAusgabe) cwd = resolve(cwd, args[0]);
    else if (!liest || dateiAusgabe) schreibt = true;
    befehl = [];
  }
  for (const token of command.match(ShellToken) ?? []) {
    if (Trennzeichen.test(token)) abschnitt();
    else befehl.push(woertlich(token));
  }
  abschnitt();
  return { pfade: [...pfade].slice(0, 40), schreibt };
}

const ANMELDE_TOOL = /^mcp__(synapse(-direkt)?|synapsen[-_]api)__chat$/;
const AUSWEIS_MUSTER = /^sai_[A-Za-z0-9_-]+$/;

function erfolgreicheAntwort(antwort) {
  if (typeof antwort === 'string') {
    try { return erfolgreicheAntwort(JSON.parse(antwort)); } catch { return false; }
  }
  if (Array.isArray(antwort)) return antwort.some(erfolgreicheAntwort);
  if (!antwort || typeof antwort !== 'object' || antwort.isError || antwort.is_error) return false;
  if (typeof antwort.success === 'boolean') return antwort.success;
  if (antwort.type === 'text') return erfolgreicheAntwort(antwort.text);
  return erfolgreicheAntwort(antwort.structuredContent ?? antwort.content);
}

function sitzungsAnmeldung(modus, input) {
  const sitzung = input.session_id;
  if (typeof sitzung !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sitzung)) return;
  const agent = input.agent_id;
  if (agent != null && (typeof agent !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(agent))) return;
  const konfig = process.env.SYNAPSE_KONFIG_DIR || join(homedir(), '.synapse');
  const ordner = join(konfig, 'sitzungen');
  const datei = join(ordner, 'claude-' + sitzung + (agent ? '.agent-' + agent : '') + '.json');
  if (modus === '--anmeldung-lesen') {
    try {
      const { agent_kennung: kennung } = JSON.parse(readFileSync(datei, 'utf8'));
      if (typeof kennung === 'string' && AUSWEIS_MUSTER.test(kennung)) process.stdout.write(kennung);
    } catch { /* Sitzung hat keinen gespeicherten Ausweis */ }
    return;
  }
  const kennung = input.tool_input?.agent_kennung ?? input.tool_input?.token;
  if (input.hook_event_name !== 'PostToolUse' || !ANMELDE_TOOL.test(input.tool_name ?? '') ||
    input.tool_input?.action !== 'anmelden' || typeof kennung !== 'string' || !AUSWEIS_MUSTER.test(kennung) ||
    !erfolgreicheAntwort(input.tool_response)) return;
  mkdirSync(ordner, { recursive: true, mode: 0o700 });
  const zwischenstand = join(ordner, '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(zwischenstand, JSON.stringify({ agent_kennung: kennung }), { mode: 0o600, flag: 'wx' });
    renameSync(zwischenstand, datei);
  } finally {
    rmSync(zwischenstand, { force: true });
  }
}

if (process.argv[2] === '--anmeldung-lesen' || process.argv[2] === '--anmeldung-merken') {
  sitzungsAnmeldung(process.argv[2], JSON.parse(readFileSync(0, 'utf8')));
  return;
}

if (process.argv[2] === '--build-sperre') {
  const [roherAufruf, rohePolicy] = readFileSync(0, 'utf8').split('\0');
  const aufruf = JSON.parse(roherAufruf);
  const policy = JSON.parse(rohePolicy).shell_build_lokal;
  if (aufruf.tool_name === 'Bash' && policy) {
    if (policy.version !== 2) throw new Error('Unbekannte Version der Build-Sperre');
    const { findeShellBuildTreffer } = require('../../core/src/services/shell-build-befehle.cjs');
    const { parseShellText } = require('../../core/src/services/shell-sicherung-parser.cjs');
    const baum = parseShellText(String(aufruf.tool_input?.command ?? ''), 'bash');
    if (baum.ungeklart.includes('parser_grenze') || findeShellBuildTreffer(baum.kommandos, policy.befehlsmuster)) {
      process.stdout.write(policy.message);
    }
  }
  return;
}

const input = JSON.parse(readFileSync(0, 'utf8'));
const root = realpathSync(process.argv[2]);
const cwd = typeof input.cwd === 'string' && isAbsolute(input.cwd) ? input.cwd : root;
const werkzeug = input.tool_name;
const args = input.tool_input ?? {};
if (werkzeug === 'Bash') {
  process.stdout.write(JSON.stringify({ werkzeug, ...bashPfade(root, cwd, String(args.command ?? '')) }));
} else if (['Read', 'Write', 'Edit'].includes(werkzeug)) {
  const pfad = projektPfad(root, cwd, args.file_path ?? args.path);
  if (pfad) process.stdout.write(JSON.stringify({ werkzeug, pfade: [pfad] }));
}
