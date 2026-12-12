'use strict';

const { normalisiereShellKommando } = require('./shell-sicherung-parser.cjs');

const PAKETMANAGER = new Set(['pnpm', 'npm', 'yarn', 'bun']);
const TYPWERKZEUGE = new Set(['tsc', 'vue-tsc', 'svelte-check', 'vitest', 'jest', 'pytest', 'mypy', 'pyright', 'eslint', 'unit-test']);
const FRONTEND = new Set(['vite', 'next', 'astro', 'webpack']);
const SKRIPTE = new Set(['build', 'test', 'typecheck', 'type-check', 'lint']);
const PAKET_OPTIONEN = new Set(['-C', '-F', '--cwd', '--dir', '--filter', '--prefix', '--workspace']);
const NODE_OPTIONEN = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader']);
const DIREKTE_AKTIONEN = new Map([
  ['cargo', new Set(['build', 'check', 'test', 'clippy'])],
  ['go', new Set(['build', 'test', 'vet'])],
  ['make', new Set(['build', 'test', 'check', 'lint'])],
  ['dotnet', new Set(['build', 'test'])],
]);

function programm(wort = '') {
  return wort.split(/[\\/]/).at(-1).toLowerCase().replace(/\.exe$/, '');
}

function nachOptionen(woerter, i, mitWert) {
  while (woerter[i]?.startsWith('-') && woerter[i] !== '-') {
    const option = woerter[i++];
    if (option === '--') break;
    if (mitWert?.has(option) && i < woerter.length) i++;
  }
  return i;
}

function standardTreffer(woerter, i) {
  while (i < woerter.length) {
    let name = programm(woerter[i]);
    let arg = i + 1;
    if (PAKETMANAGER.has(name)) {
      arg = nachOptionen(woerter, arg, PAKET_OPTIONEN);
      const aktion = woerter[arg]?.toLowerCase();
      if (aktion === 'exec' || aktion === 'dlx' || (name === 'bun' && aktion === 'x')) {
        i = nachOptionen(woerter, arg + 1, PAKET_OPTIONEN);
        continue;
      }
      if (aktion === 'run' || aktion === 'run-script') arg = nachOptionen(woerter, arg + 1, PAKET_OPTIONEN);
      name = programm(woerter[arg++]);
      if (SKRIPTE.has(name.split(':', 1)[0])) return 'Paketmanager: Build, Test, Typprüfung oder Lint';
    } else if (name === 'npx' || (name === 'uv' && woerter[arg] === 'run')) {
      i = nachOptionen(woerter, arg + (name === 'uv' ? 1 : 0), PAKET_OPTIONEN);
      continue;
    }

    if (name === 'mise' || name === 'mr' || name === 'mise-run') {
      if (name === 'mise' && !['run', 'r'].includes(woerter[arg++] ?? '')) return null;
      const aufgabe = woerter[nachOptionen(woerter, arg)] ?? '';
      if (/^(?:build|test|typecheck|type-check|lint|check)[\w:-]*$/i.test(aufgabe)) return 'mise: Build, Test oder Prüfung';
    }
    const aktion = woerter[arg]?.toLowerCase();
    if (TYPWERKZEUGE.has(name)) return 'Typprüfer oder Test-Runner';
    if (FRONTEND.has(name) && ['build', 'typecheck', 'check'].includes(aktion)) return 'Frontend-Build';
    if (DIREKTE_AKTIONEN.get(name)?.has(aktion)) return 'Cargo, Go, Make oder Dotnet';
    if (/^python3?$/.test(name) && aktion === '-m' &&
      ['pytest', 'unittest', 'mypy', 'build'].includes(woerter[arg + 1])) return 'Python-Test oder Build';
    if (name === 'node') {
      const skriptIndex = nachOptionen(woerter, arg, NODE_OPTIONEN);
      if (woerter.slice(arg, skriptIndex).some(option => /^--test(?:-|$)/.test(option))) return 'Node-Test';
      const skript = woerter[skriptIndex] ?? '';
      if (/(?:^|\/)typescript\/bin\/tsc(?:\.js)?$/i.test(skript)) return 'Typprüfer oder Test-Runner';
      if (skript.startsWith('tests/') || skript.includes('/tests/') ||
        /^test-|\.test\.[cm]?[jt]s$/.test(programm(skript))) return 'Direkter Node-Testlauf';
    }
    return null;
  }
  return null;
}

function globPasst(text, teile) {
  if (!text.startsWith(teile[0])) return false;
  const endePasst = i => i === text.length || text[i] === ' ' || text[i] === ':';
  let pos = teile[0].length;
  if (teile.length === 1) return endePasst(pos);
  // Je Stern nur vorwärts zum nächsten festen Teil. Der letzte Teil muss
  // an einer Wort- oder Aufgabengrenze enden.
  for (let i = 1; i < teile.length; i++) {
    const teil = teile[i];
    const letzter = i === teile.length - 1;
    if (!teil) { if (letzter) return true; continue; }
    let fund = text.indexOf(teil, pos);
    while (letzter && fund !== -1 && !endePasst(fund + teil.length)) fund = text.indexOf(teil, fund + 1);
    if (fund === -1) return false;
    pos = fund + teil.length;
  }
  return true;
}

/**
 * @param {readonly import('./shell-sicherung-parser.js').ShellTextKommando[]} kommandos
 * @param {readonly string[] | null} [befehlsmuster]
 * @returns {string | null}
 */
function findeShellBuildTreffer(kommandos, befehlsmuster = null) {
  const eigene = befehlsmuster?.map(name => ({
    name, teile: name.trim().toLowerCase().split(/\s+/).join(' ').split('*'),
  }));
  for (const kommando of kommandos) {
    const { argv } = normalisiereShellKommando(kommando, true);
    if (!argv.length || argv[0].dynamisch) continue;
    const woerter = argv.map(wort => wort.text);
    if (eigene) {
      const original = woerter.join(' ').toLowerCase();
      woerter[0] = programm(woerter[0]);
      const ohnePfad = woerter.join(' ').toLowerCase();
      const treffer = eigene.find(m => globPasst(original, m.teile) || globPasst(ohnePfad, m.teile));
      if (treffer) return treffer.name;
    } else {
      const treffer = standardTreffer(woerter, 0);
      if (treffer) return treffer;
    }
  }
  return null;
}

exports.findeShellBuildTreffer = findeShellBuildTreffer;
