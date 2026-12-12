/**
 * P30-T15 (ahorn 45203, D2 Satz D t308 Befund 2): kill() nach dem Prozessende und die onHartBeendet-Zeilen, gegen den ECHTEN execShellInProject.
 *   DATABASE_URL=...synapse_test (Port 5433) node packages/core/tests/shell-kill-nach-ende-p30-t15.test.mjs   (braucht gebautes dist/; nur POSIX)
 * Herkunft: Muster shell-t76-d.test.mjs (--native-Zweig): eigenes Testprojekt in synapse_test, Wegwerf-Ordner, fetch fuer den Sicherungs-Schalter ersetzt.
 * Faelle: (1) TERM-resistenter Job -> genau EINE hart-beendet-Meldung; (2) folgsamer Job -> keine; (3) fertiger Job, spaetes kill() -> keine Meldung, kein SIGKILL (vor dem Fix rot);
 *         (4) Hintergrundprozess eines fertigen Jobs ueberlebt ein spaetes kill() (vor dem Fix rot); (5) kill() synchron IN onStarted wirkt weiter (kein TDZ-Fehler, Abbruch nicht verloren).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

if (process.platform === 'win32') {
  console.log('SKIP shell-kill-nach-ende: Prozessgruppen-Signale gibt es nur unter POSIX (Windows: taskkill).');
  process.exit(0);
}
const url = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : null;
if (!url || url.pathname !== '/synapse_test' || url.port !== '5433') {
  console.log('SKIP shell-kill-nach-ende: braucht DATABASE_URL gegen synapse_test auf Port 5433 (Tests nie gegen andere Datenbanken).');
  process.exit(0);
}

const { createTestFixtureCleanup } = await import('./_helfer/test-fixture-cleanup.mjs');
const { getPool, closePool } = await import('../dist/db/client.js');
const { execShellInProject } = await import('../dist/services/shell-exec.js');

const cleanup = createTestFixtureCleanup();
const root = await cleanup.createRoot('synapse-p30-t15-kill-');
const project = 'test-p30-t15-kill-' + randomUUID();
const pool = getPool();
const oldFetch = globalThis.fetch;
let inserted = false;
const schlaf = ms => new Promise(r => setTimeout(r, ms));
const warte = async (bedingung, ms, was) => {
  const t0 = Date.now();
  while (!bedingung()) {
    if (Date.now() - t0 > ms) throw new Error('Zeitueberschreitung: ' + was);
    await schlaf(20);
  }
};
const lebt = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Startet einen Job; liefert Promise des Ergebnisses, die Kill-Handhabe und die gesammelten onHartBeendet-Meldungen. */
function starte(command, extra = {}) {
  const lauf = { hart: [], ctl: null };
  lauf.ergebnis = execShellInProject({
    project, command, agent_id: 'sol-2', tail_lines: 5,
    killGnadenfristMs: () => 150,
    onHartBeendet: info => lauf.hart.push(info),
    onStarted: ctl => { lauf.ctl = ctl; extra.onStarted?.(ctl); },
  });
  return lauf;
}

try {
  globalThis.fetch = async () => new Response('{"enabled":true}', { status: 200 });
  await pool.query('INSERT INTO projects(name,hostname,path)VALUES($1,$2,$3)', [project, 'test', root]);
  inserted = true;

  // (1) TERM-resistenter Job: das erste Signal wird ignoriert, nach der Gnadenfrist kommt SIGKILL, genau eine Meldung.
  {
    // ahorn 45204: erst abbrechen, wenn der trap steht. kill() ist sonst schneller als die Shell, SIGTERM beendet sie, und es gibt gar keinen SIGKILL.
    const bereit = path.join(root, 'bereit-1');
    const lauf = starte(`trap '' TERM; : > "${bereit}"; sleep 30`);
    await warte(() => lauf.ctl, 5000, 'Start (1)');
    await warte(() => fs.existsSync(bereit), 5000, 'trap steht (1)');
    lauf.ctl.kill();
    const r = await lauf.ergebnis;
    assert.equal(r.status, 'cancelled', JSON.stringify(r));
    assert.equal(lauf.hart.length, 1, 'TERM-resistenter Job: genau eine hart-beendet-Meldung: ' + JSON.stringify(lauf.hart));
    assert.equal(lauf.hart[0].grund, 'abbruch');
    assert.equal(lauf.hart[0].stream_id, r.stream_id);
    assert.ok(Number.isInteger(lauf.hart[0].pid) && lauf.hart[0].pid > 0);
  }

  // (2) folgsamer Job: SIGTERM genuegt, der SIGKILL-Timer wird geloescht, keine Meldung.
  {
    const lauf = starte('sleep 30');
    await warte(() => lauf.ctl, 5000, 'Start (2)');
    lauf.ctl.kill();
    const r = await lauf.ergebnis;
    assert.equal(r.status, 'cancelled', JSON.stringify(r));
    await schlaf(400); // laenger als die Gnadenfrist (150 ms)
    assert.equal(lauf.hart.length, 0, 'folgsamer Job: keine hart-beendet-Meldung: ' + JSON.stringify(lauf.hart));
  }

  // (3) Befund 2 (t308): normaler Job ist fertig, seine Abschlussmeldung steht noch aus, der Stopp ruft kill() trotzdem. Kein SIGKILL, keine Meldung.
  {
    const lauf = starte('printf abschlusstest');
    const r = await lauf.ergebnis;
    assert.equal(r.status, 'done', JSON.stringify(r));
    assert.ok(lauf.ctl, 'onStarted wurde gerufen');
    lauf.ctl.kill(); // spaetes kill() nach dem Ende
    await schlaf(400); // laenger als die Gnadenfrist
    assert.equal(lauf.hart.length, 0, 'fertiger Job: ein spaetes kill() darf kein hart beendet melden: ' + JSON.stringify(lauf.hart));
  }

  // (4) Ein absichtlich hinterlassener Hintergrundprozess eines FERTIGEN Jobs ueberlebt ein spaetes kill() (sonst ginge SIGTERM/SIGKILL an die alte Prozessgruppe).
  {
    const lauf = starte('sleep 60 >/dev/null 2>&1 & echo $!');
    const r = await lauf.ergebnis;
    assert.equal(r.status, 'done', JSON.stringify(r));
    const pid = Number([...(r.tail ?? [])].reverse().find(z => /^\d+$/.test(String(z).trim())));
    assert.ok(Number.isInteger(pid) && pid > 1, 'PID des Hintergrundprozesses aus der Ausgabe: ' + JSON.stringify(r.tail));
    try {
      assert.ok(lebt(pid), 'der Hintergrundprozess laeuft nach dem Ende des Jobs');
      lauf.ctl.kill(); // spaetes kill()
      await schlaf(400);
      assert.ok(lebt(pid), 'der Hintergrundprozess eines fertigen Jobs muss ein spaetes kill() ueberleben');
      assert.equal(lauf.hart.length, 0);
    } finally {
      try { process.kill(pid, 'SIGKILL'); } catch { /* schon weg */ }
    }
  }

  // (5) kill() DIREKT in onStarted (der Worker macht das beim spaeten Prozessstart): der Abbruch darf nicht verloren gehen und nicht in eine TDZ laufen.
  {
    // ahorn 45204: kill() kommt direkt nach dem Start, SIGTERM kann die Shell beenden, bevor der trap steht. Ob danach ein SIGKILL noetig war, ist offen: hart.length ist 0 oder 1.
    // Geprueft wird nur, was sicher gilt: der Abbruch geht nicht verloren (cancelled) und der Job endet zuegig.
    const t0 = Date.now();
    const lauf = starte("trap '' TERM; sleep 30", { onStarted: ctl => ctl.kill() });
    const r = await lauf.ergebnis;
    assert.equal(r.status, 'cancelled', 'kill() in onStarted wirkt: ' + JSON.stringify(r));
    assert.ok(Date.now() - t0 < 5000, 'der Job endet unter 5 s, dauerte ' + (Date.now() - t0) + ' ms');
    assert.ok(lauf.hart.length <= 1, 'hoechstens eine hart-beendet-Meldung: ' + JSON.stringify(lauf.hart));
  }

  console.log('shell-kill-nach-ende-p30-t15: 5 Faelle gruen.');
} finally {
  globalThis.fetch = oldFetch;
  try {
    if (inserted) await pool.query('DELETE FROM projects WHERE name=$1', [project]);
  } finally {
    await closePool();
    await cleanup.cleanup();
    cleanup.dispose();
  }
}
