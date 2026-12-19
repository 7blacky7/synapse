import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { istRuntimeForkFehler, leseRuntimePids, mitRuntimePidReserve } from '../src/runtime-pids.ts';

test('P35-T30: cgroup misst Tasks und parallele Starts belegen dieselbe Reserve', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'synapse-t30-'));
  const proc = join(tmp, 'self-cgroup');
  const cg = join(tmp, 'cgroup');
  try {
    const v2 = join(cg, 'runtime');
    await mkdir(v2, { recursive: true });
    await writeFile(proc, '0::/runtime\n');
    await writeFile(join(v2,'pids.current'), '210\n');
    await writeFile(join(v2,'pids.max'), '256\n');
    const lese = () => leseRuntimePids(proc,cg);
    assert.deepEqual(await lese(), { current:210, max:256, quelle:'cgroup-v2' });
    const reservierungen = join(tmp, 'reservierungen');
    let gestartet = 0;
    const start = () => mitRuntimePidReserve(async () => { gestartet++; return { success: true }; }, lese, reservierungen);
    assert.equal((await start()).success, true);
    const abweisung = await start();
    assert.equal(abweisung.error, 'runtime_pid_reserve_fehlt');
    assert.deepEqual(abweisung.debug.pids, { current:210, max:256, quelle:'cgroup-v2' });
    assert.equal(gestartet, 1);
    await writeFile(join(v2,'pids.current'), '256\n');
    const voll = await start();
    assert.equal(voll.error, 'runtime_pids_erschoepft');
    assert.deepEqual(voll.debug.pids, { current:256, max:256, quelle:'cgroup-v2' });
    assert.equal(gestartet, 1);
    await writeFile(join(v2,'pids.current'), '210\n');

    const fehlstart = join(tmp, 'fehlstart');
    const ergebnis = { content: [{ type: 'text', text: '{"success":false}' }] };
    assert.deepEqual(await mitRuntimePidReserve(async () => ergebnis, lese, fehlstart), ergebnis);
    assert.deepEqual(await mitRuntimePidReserve(async () => ({ success:true }), lese, fehlstart), { success:true });
    const schnell = join(tmp, 'gleichzeitig');
    const r = await Promise.all([0,1,2,3].map(() => mitRuntimePidReserve(async () => ({ success:true }), lese, schnell)));
    assert.ok(r.filter(e => e.success).length <= 1);
    assert.equal((await mitRuntimePidReserve(async () => assert.fail('unbekannt darf nicht starten'), async () => null, schnell)).error,
      'runtime_pid_status_unbekannt');

    assert.equal(istRuntimeForkFehler({ code:'EAGAIN' }, ''), true);
    assert.equal(istRuntimeForkFehler({ code:1 }, 'timeout: fork system call failed: Resource temporarily unavailable'), true);
    assert.equal(istRuntimeForkFehler({ code:1 }, 'Not signed in'), false);
    const v1 = join(cg, 'pids', 'runtime');
    await mkdir(v1, { recursive: true });
    await writeFile(proc, '4:pids:/runtime\n');
    await writeFile(join(v1,'pids.current'), '29\n');
    await writeFile(join(v1,'pids.max'), 'max\n');
    assert.deepEqual(await lese(), { current:29, max:'max', quelle:'cgroup-v1' });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
