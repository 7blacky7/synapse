// P24-T20 (User 26.11.2026): warmer Pruefcontainer am Knoten. Fake-Prozess, keine DB, kein Docker.
// Aufruf: node --test packages/compute-node-agent/tests/pruefknoten-warm-p24-t20.test.mjs
// Echter Docker-Lauf (optional): PRUEFKNOTEN_ECHT=1 node --test ... (misst kalt/warm mit synapse-pruefcontainer:latest)
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { WarmerPruefContainer, pruefknotenZaehler, warmContainerArgs } from '../dist/pruefknoten.js';

function fakeProzess({ antworte = true, verzoegerung = 0 } = {}) {
  const p = new EventEmitter();
  p.stdin = new PassThrough(); p.stdout = new PassThrough(); p.stderr = new PassThrough();
  p.kill = () => { p.stdout.end(); p.emit('exit', null); return true; };
  let puffer = '';
  p.stdin.on('data', (d) => {
    puffer += d.toString();
    let i;
    while ((i = puffer.indexOf('\n')) >= 0) {
      const o = JSON.parse(puffer.slice(0, i)); puffer = puffer.slice(i + 1);
      if (antworte) setTimeout(() => p.stdout.write(JSON.stringify({ id: o.id, ok: true, echo: o.wert }) + '\n'), verzoegerung);
    }
  });
  return p;
}

test('Argumente: fester Name, --init, Sicherheitsoptionen wie bisher', () => {
  const a = warmContainerArgs('x');
  for (const s of ['--init', '--name', 'x', '--network', 'none', '--read-only', '--cap-drop', 'ALL', 'no-new-privileges', '65532:65532', '--pids-limit', '--tmpfs']) assert.ok(a.includes(s) || a.some((v) => v.includes(s)), s);
});

test('EIN Container fuer mehrere Nachrichten, id-Zuordnung, kalt/warm, verwaister Container wird vorher entfernt', async () => {
  let starts = 0; const entfernt = [];
  const w = new WarmerPruefContainer({ name: 't1', starte: () => { starts++; return fakeProzess(); }, entferne: (n) => entfernt.push(n) });
  const z0 = pruefknotenZaehler();
  const [a, b] = await Promise.all([w.sende({ wert: 'a' }, 1000), w.sende({ wert: 'b' }, 1000)]);
  const c = await w.sende({ wert: 'c' }, 1000);
  assert.deepEqual([a.echo, b.echo, c.echo], ['a', 'b', 'c']);
  assert.equal(starts, 1);
  assert.deepEqual(entfernt, ['t1']);
  const z = pruefknotenZaehler();
  assert.equal(z.starts - z0.starts, 1); assert.equal(z.kalt - z0.kalt, 1); assert.equal(z.warm - z0.warm, 2);
  w.stoppe();
});

test('Zeitlimit je Nachricht ohne Kill: Container bleibt, naechste Nachricht geht durch', async () => {
  let starts = 0, gekillt = 0;
  const w = new WarmerPruefContainer({ name: 't2', starte: () => { starts++; const p = fakeProzess({ verzoegerung: 200 }); const k = p.kill; p.kill = () => { gekillt++; return k(); }; return p; }, entferne: () => {} });
  await assert.rejects(w.sende({ wert: 'langsam' }, 50), /Zeitlimit/);
  const r = await w.sende({ wert: 'ok' }, 1000);
  assert.equal(r.echo, 'ok'); assert.equal(starts, 1); assert.equal(gekillt, 0); assert.equal(w.laeuft(), true);
  w.stoppe();
});

test('Container stirbt: offene Auftraege scheitern, naechster startet neu; >3 Starts in 5 min -> Pause, sofort Fehler', async () => {
  let t = 1_000_000; const prozesse = [];
  const w = new WarmerPruefContainer({ name: 't3', starte: () => { const p = fakeProzess({ antworte: false }); prozesse.push(p); return p; }, entferne: () => {},
    jetzt: () => t, maxStarts: 3, pauseMs: 60_000 });
  for (let i = 0; i < 3; i++) {
    const offen = w.sende({ wert: i }, 5000);
    prozesse.at(-1).emit('exit', 1);
    await assert.rejects(offen, /beendet/);
    t += 1000;
  }
  assert.equal(prozesse.length, 3);
  await assert.rejects(w.sende({ wert: 'x' }, 5000), /pausiert/);
  assert.equal(prozesse.length, 3, 'in der Pause kein Start');
  t += 61_000;
  const p = w.sende({ wert: 'nach' }, 5000);
  assert.equal(prozesse.length, 4, 'nach der Pause wieder Start');
  prozesse.at(-1).stdout.write(JSON.stringify({ id: 4, ok: true }) + '\n');
  await p; w.stoppe();
});

test('stoppe(): offene scheitern, Container wird entfernt', async () => {
  const entfernt = [];
  const w = new WarmerPruefContainer({ name: 't4', starte: () => fakeProzess({ antworte: false }), entferne: (n) => entfernt.push(n) });
  const offen = w.sende({ wert: 1 }, 5000);
  w.stoppe();
  await assert.rejects(offen, /beendet/);
  assert.deepEqual(entfernt, ['t4', 't4']);
  assert.equal(w.laeuft(), false);
});

test('ECHT: zweite Pruefung deutlich schneller als die erste', { skip: process.env.PRUEFKNOTEN_ECHT !== '1' && 'PRUEFKNOTEN_ECHT=1 fuer echten Docker-Lauf' }, async () => {
  const w = new WarmerPruefContainer({ name: 'synapse-pruefknoten-test' });
  try {
    const n = { sprache: 'python', inhalt: 'def f(:\n  pass\n', pfad: 'a.py' };
    const t1 = Date.now(); await w.sende(n, 120_000); const kalt = Date.now() - t1;
    const t2 = Date.now(); await w.sende(n, 120_000); const warm = Date.now() - t2;
    const t3 = Date.now(); await w.sende({ info: true }, 120_000); const warm2 = Date.now() - t3;
    console.log(`MESSUNG kalt=${kalt}ms warm=${warm}ms warm_info=${warm2}ms`);
    assert.ok(warm * 3 < kalt || warm < 200, `warm ${warm} ms nicht deutlich schneller als kalt ${kalt} ms`);
  } finally { w.stoppe(); }
});
