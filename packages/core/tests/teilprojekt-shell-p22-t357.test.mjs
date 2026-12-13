/**
 * P22-T357 V5 (d63bb859). shell-lage.ts ermittleShellLage und
 * shell-start-sicherung.ts pruefeShellStart mit nachgebildeter Rechnerprobe.
 * Keine Befehlsausführung, kein echtes Home, keine DB, kein Browser.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {ermittleShellLage} from '../dist/services/shell-lage.js';
import {pruefeShellStart} from '../dist/services/shell-start-sicherung.js';
import {SHELL_SICHERUNG_SEED} from '../dist/services/shell-sicherung-seed.js';

const root = '/home/fixture/synapse-teile';
const id = '11111111-2222-4333-8444-555555555555';
const auszug = root + '/projekt/' + id;
const ziel = auszug + '/inhalt/build';
const projekt = '/projekte/fixture';
// Die Probe liefert absichtlich auch für den Nachbarordner den Wurzelwert.
// So prüft der Test die zweite, segmentgenaue Prüfung unabhängig vom Daemon.
for (const [fall, pfad, info, erlaubt] of [
  ['Nachfahre', ziel, {}, true],
  // M1 aus 897a539e: Auch ein positiver nativer Wurzelnachweis erlaubt keine Verwaltungsziele.
  ['Inventar', auszug + '/inventar.json', {}, false],
  ['Sperre', root + '/projekt/.sperre-' + id + '-abc', {}, false],
  ['Staging', root + '/projekt/.auszug-' + id + '-abcdef/daten/inhalt/build', {}, false],
  ['Entfernung', root + '/projekt/.entfernt-' + id + '-abcdef/daten', {}, false],
  ['Inhaltswurzel', auszug + '/inhalt', {}, false],
  ['falsche ID', root + '/projekt/auszug/inhalt/build', {}, false],
  ['verstecktes Projekt', root + '/.intern/' + id + '/inhalt/build', {}, false],
  ['Rücksprung in den Inhalt', auszug + '/inhalt/x/../build', {}, false],
  ['Wurzel selbst', root, {}, false],
  ['Nachbar', root + '-privat/log', {}, false],
  ['ohne Nachweis', ziel, {teilprojekt_wurzel: undefined}, false],
  ['Link im Pfad', ziel, {links: [{pfad: ziel, ziel: '/opt/fremd'}]}, false],
  ['anderes Ziel', ziel, {kanonisch: '/opt/fremd'}, false],
  ['nicht lesbar', ziel, {fehler: 'EACCES'}, false],
  ['Rücksprung', root + '/anderes/../daten', {}, false],
]) {
  const label = 'P22-T357 shell-lage.ts / shell-start-sicherung.ts pruefeShellStart ' + fall;
  test(label, async () => {
    const command = 'rm -rf ' + pfad;
    const probe = async ({pfade = []}) => ({
      os: 'linux', cwd: projekt, env: {},
      pfade: pfade.map(p => ({pfad: p, kanonisch: p, links: [], teilprojekt_wurzel: root, ...info})),
    });
    const lage = await ermittleShellLage(command, {cwd: projekt, project_root: projekt, shell: 'sh',
      os: 'linux', env: {HOME: '/home/fixture'}, env_vollstaendig: true, probe});
    const r = await pruefeShellStart({project: 'fixture', command, lage, agent_id: 'fixture'}, SHELL_SICHERUNG_SEED);
    assert.equal(r.darf_starten, erlaubt, label + ' pfad=' + pfad + ' erwartet=' + erlaubt + ' tatsächlich=' + r.darf_starten);
  });
}

// H1 (86e01be9): Der feste Job muss auch unter den normalen Regeln ohne Rückfrage starten.
test('P22-T357 H1 shell-start-sicherung.ts pruefeShellStart Paketkennung', async () => {
  const command = 'synapse-teilprojekt holen';
  const lage = await ermittleShellLage(command, {cwd:projekt,project_root:projekt,shell:'sh',
    os:'linux',env:{HOME:'/home/fixture'},env_vollstaendig:true,
    probe:async()=>({os:'linux',cwd:projekt,env:{},pfade:[]})});
  const r = await pruefeShellStart({project:'fixture',command,lage,agent_id:'fixture'},SHELL_SICHERUNG_SEED);
  assert.equal(r.darf_starten,true,'P22-T357 H1 shell-start-sicherung.ts ohne Rückfrage, Stufe '+r.stufe);
});

// V5: Nur der native Benutzer bestimmt die Wurzel. Die Probe im temporären
// Home muss auch bei einem noch fehlenden Kind einen Link erkennen.
test('P22-T357 shell-lage-probe.ts probeShellLage Wurzel, Nachbar und Link', async t => {
  const {default: os} = await import('node:os');
  const {syncBuiltinESMExports} = await import('node:module');
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const {probeShellLage} = await import('../dist/services/shell-lage-probe.js');
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'p22-t357-')));
  const basis = path.join(home, 'synapse-teile');
  const nachbar = basis + '-alt';
  const user = os.userInfo();
  try {
    t.mock.method(os, 'userInfo', () => ({...user, homedir: home}));
    syncBuiltinESMExports();
    const ziel = path.join(basis, 'projekt', 'neu');
    const nachweis = async pfad => (await probeShellLage({pfade: [pfad]})).pfade[0].teilprojekt_wurzel;
    assert.equal(await nachweis(ziel), undefined);
    await fs.mkdir(basis, {mode: 0o700});
    await fs.mkdir(nachbar);
    assert.equal(await nachweis(ziel), basis);
    assert.equal(await nachweis(basis), undefined);
    assert.equal(await nachweis(path.join(nachbar, 'neu')), undefined);
    await fs.symlink(nachbar, path.join(basis, 'projekt'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal(await nachweis(ziel), undefined);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await fs.rm(home, {recursive: true, force: true});
  }
});
