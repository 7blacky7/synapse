'use strict';

const { existsSync, readFileSync, realpathSync } = require('node:fs');
const { basename, dirname, isAbsolute, relative, resolve, sep } = require('node:path');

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

if (process.argv[2] === '--build-sperre') {
  const [roherAufruf, rohePolicy] = readFileSync(0, 'utf8').split('\0');
  const aufruf = JSON.parse(roherAufruf);
  const policy = JSON.parse(rohePolicy).shell_build_lokal;
  if (aufruf.tool_name === 'Bash' && policy?.muster?.some(m =>
    new RegExp(m.regex, 'iu').test(String(aufruf.tool_input?.command ?? '')))) {
    process.stdout.write(policy.message);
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
