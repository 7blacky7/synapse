/**
 * P29-T12 (M1, ahorn c4673b3c / astra 47129): Setup des gemeinsamen CLI-Containers zieht NIE ein Image und legt bei fehlendem/unbestaetigtem Image nichts an.
 *   S1 Image 404 am Zielhost -> image_fehlt, 0 Pulls, 0 Anlegeversuche (Claude- und Codex-Driver)
 *   S2 inspect mit 403 -> image_unbekannt, 0 Pulls, 0 Anlegeversuche
 *   S3 Knoten-Zielhost (kein lokaler Docker) -> image_unbekannt, stelleImageSicher wird NICHT gerufen, 0 Anlegeversuche
 *   S4 Image nach dem Lesen entfernt (erst da, dann weg) -> Abbruch, 0 Pulls, 0 Anlegeversuche
 *   S5 Einzelcontainer bleiben unveraendert: inspect-Fehler -> genau ein Pull (bisheriges Verhalten)
 *   S6 pruefeCliImageOhnePull direkt: vorhanden -> kein Fehler, kein Pull
 * Fake-Docker, kein Socket, keine Datenbank. Herkunft: runtime-zugriff-p24-t23.test.mjs.
 * AUFRUF: pnpm --filter @synapse/rest-api build && node --test packages/rest-api/tests/cli-container-setup-ohne-pull-p29-t12.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { LokalDockerZugriff, CliImageFehler, pruefeCliImageOhnePull } from '../dist/services/agent-runtime/container-zugriff.js';
import { CodexRuntimeDriver } from '../dist/services/agent-runtime/codex-driver.js';
import { ClaudeRuntimeDriver } from '../dist/services/agent-runtime/claude-driver.js';
import { CLI_CONTAINER_NAME } from '../dist/services/agent-runtime/runtime-container-spez.js';

const IMAGE = 'synapse-agent-runtime:p29t12';

/** imageVerlauf: je inspect-Aufruf ein Ergebnis ('ok' | statusCode); der letzte Eintrag gilt weiter. */
function fakeDocker(imageVerlauf) {
  const z = { pulls: 0, erzeugt: 0, inspects: 0 };
  const docker = {
    async ping() {},
    getImage: () => ({
      async inspect() {
        const r = imageVerlauf[Math.min(z.inspects++, imageVerlauf.length - 1)];
        if (r === 'ok') return {};
        throw Object.assign(new Error('docker: ' + r), { statusCode: r });
      },
    }),
    async pull() { z.pulls++; return {}; },
    getContainer: () => ({ async inspect() { throw new Error('no such container'); } }),
    async createContainer() { z.erzeugt++; throw new Error('Anlegen nicht erwartet'); },
    modem: { followProgress(_s, cb) { cb(null); }, demuxStream() {} },
  };
  return { docker, z };
}

function treiber(Driver, runtime, containerName, zugriff) {
  const root = `/mnt/z/dockdata/synapse-agent-runtime/${runtime}`;
  const config = { runtime, rootPath: root, image: IMAGE, containerName, model: null, assignedToMain: false };
  const beobachtet = [];
  const repository = { async ensureCodex() { return config; }, async ensureClaude() { return config; }, async get() { return config; },
    async updateObserved(_r, o) { beobachtet.push(o); }, async clearContainer() {}, async configure() {} };
  return { d: new Driver(repository, undefined, zugriff), beobachtet };
}

async function setupFehler(d) {
  try { await d.setup(); return null; } catch (e) { return e; }
}

for (const [runtime, Driver] of [['claude', ClaudeRuntimeDriver], ['codex', CodexRuntimeDriver]]) {
  test(`${runtime} S1: Image 404 -> image_fehlt, 0 Pulls, 0 Anlegeversuche`, async () => {
    const f = fakeDocker([404]);
    const { d, beobachtet } = treiber(Driver, runtime, CLI_CONTAINER_NAME, new LokalDockerZugriff(f.docker));
    const e = await setupFehler(d);
    assert.match(String(e?.message ?? '') + JSON.stringify(beobachtet), /image_fehlt/);
    assert.deepEqual([f.z.pulls, f.z.erzeugt, f.z.inspects], [0, 0, 1]);
  });

  test(`${runtime} S2: inspect 403 -> image_unbekannt, 0 Pulls, 0 Anlegeversuche`, async () => {
    const f = fakeDocker([403]);
    const { d, beobachtet } = treiber(Driver, runtime, CLI_CONTAINER_NAME, new LokalDockerZugriff(f.docker));
    const e = await setupFehler(d);
    assert.match(String(e?.message ?? '') + JSON.stringify(beobachtet), /image_unbekannt/);
    assert.deepEqual([f.z.pulls, f.z.erzeugt], [0, 0]);
  });

  test(`${runtime} S3: Knoten-Zielhost -> image_unbekannt, kein stelleImageSicher, kein Anlegen`, async () => {
    const aufrufe = [];
    const zugriff = {
      art: 'knoten', lokalerDocker: () => null,
      async ping() {}, async inspiziere() { aufrufe.push('inspiziere'); throw new Error('no such container'); },
      async stelleImageSicher() { aufrufe.push('stelleImageSicher'); }, async legeAn() { aufrufe.push('legeAn'); return { id: 'x' }; },
      async pruefeRootPersistenz() {},
    };
    const { d, beobachtet } = treiber(Driver, runtime, CLI_CONTAINER_NAME, zugriff);
    const e = await setupFehler(d);
    assert.match(String(e?.message ?? '') + JSON.stringify(beobachtet), /image_unbekannt/);
    assert.equal(aufrufe.includes('stelleImageSicher') || aufrufe.includes('legeAn'), false, JSON.stringify(aufrufe));
  });

  test(`${runtime} S4: Image nach dem Lesen entfernt -> Abbruch ohne Pull und Anlegen`, async () => {
    const f = fakeDocker(['ok', 404]);
    // 1. Lesen (Dialog/Route): vorhanden
    await pruefeCliImageOhnePull(new LokalDockerZugriff(f.docker), IMAGE);
    // 2. Klick auf Anlegen: Image ist inzwischen weg
    const { d, beobachtet } = treiber(Driver, runtime, CLI_CONTAINER_NAME, new LokalDockerZugriff(f.docker));
    const e = await setupFehler(d);
    assert.match(String(e?.message ?? '') + JSON.stringify(beobachtet), /image_fehlt/);
    assert.deepEqual([f.z.pulls, f.z.erzeugt], [0, 0]);
  });

  test(`${runtime} S5: Einzelcontainer unveraendert - inspect-Fehler loest genau einen Pull aus`, async () => {
    const f = fakeDocker([404]);
    const { d } = treiber(Driver, runtime, `synapse-runtime-${runtime}`, new LokalDockerZugriff(f.docker));
    await setupFehler(d);
    assert.equal(f.z.pulls, 1);
  });
}

test('S6 pruefeCliImageOhnePull: vorhanden -> kein Fehler und kein Pull; Fehlercodes sind CliImageFehler', async () => {
  const f = fakeDocker(['ok']);
  await pruefeCliImageOhnePull(new LokalDockerZugriff(f.docker), IMAGE);
  assert.deepEqual([f.z.pulls, f.z.erzeugt], [0, 0]);
  for (const [code, erwartet] of [[404, 'image_fehlt'], [403, 'image_unbekannt'], [500, 'image_unbekannt'], [undefined, 'image_unbekannt']]) {
    const g = fakeDocker([code ?? 'netz']);
    await assert.rejects(() => pruefeCliImageOhnePull(new LokalDockerZugriff(g.docker), IMAGE), (e) => e instanceof CliImageFehler && e.code === erwartet && e.message.includes(IMAGE));
    assert.equal(g.z.pulls, 0);
  }
  await assert.rejects(() => pruefeCliImageOhnePull({ art: 'knoten', lokalerDocker: () => null }, IMAGE), (e) => e.code === 'image_unbekannt');
});
