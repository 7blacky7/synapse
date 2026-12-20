import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

// Import erst im Test, damit die Ersatzmodule dieses Modul ohne TLA-Zyklus lesen.
const ladeSteuerung = () => import('../dist/runtime-agentensteuerung.js');

const meldungen = [];
const aktionen = [];
const stoppFehler = 'Prozesstod UNGEPRUEFT: Wrapper antwortet nicht';
let stoppErgebnis;

const steuerung = new URL('../dist/runtime-agentensteuerung.js', import.meta.url);
const fixture = new URL(import.meta.url);
const ersatzmodule = new Map([
  ['./daemon-jobs-api.js', `
    export { anfrage } from ${JSON.stringify(fixture.href)};
    export const DAEMON_HOST = 'synapse-runtime-claude';
    export const DAEMON_API_ID = 'daemon-fixture';
    export function heartbeatApi() { throw new Error('Heartbeat unerwartet'); }
    export function holeProjekteApi() { throw new Error('Projektabfrage unerwartet'); }
    export function schlafe() { throw new Error('Warteaufruf unerwartet'); }
  `],
  ['./specialist-job-worker.js', `
    export { dispatchSpecialistAction } from ${JSON.stringify(fixture.href)};
  `],
]);

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const quelle = context.parentURL === steuerung.href && ersatzmodule.get(specifier);
    return quelle
      ? { url: 'data:text/javascript,' + encodeURIComponent(quelle), shortCircuit: true }
      : nextResolve(specifier, context);
  },
});
after(() => hooks.deregister());

export async function anfrage(_pfad, { body }) {
  meldungen.push(body);
}

export async function dispatchSpecialistAction({ action }) {
  aktionen.push(action);
  if (action === 'stop' && stoppErgebnis === null) return {};
  const ergebnis = action === 'stop' ? stoppErgebnis : { success: true };
  return { content: [{ type: 'text', text: JSON.stringify(ergebnis) }] };
}
const auftrag = (modell) => ({
  auftrag_id: 'auftrag-fixture',
  identity_id: 'main-fixture',
  project: 'synapse-hauptagent',
  agent_id: 'hauptagent',
  art: 'modellwechsel',
  status: 'claimed',
  claim_revision: 3,
  gewuenscht: { modell },
  modell_konfiguriert: 'opus',
  versoehnen: false,
});

for (const [runtime, modell] of [['claude', 'sonnet'], ['codex', 'codex/gpt-fixture'], ['claude', 'agy/gemini-fixture']]) {
  test(`Modellwechsel zu ${modell}: abgelehnter Stopp blockiert Spawn und meldet Ursache`, async () => {
    aktionen.length = meldungen.length = 0;
    stoppErgebnis = { success: false, message: stoppFehler };
    const { fuehreRuntimeAuftragAus } = await ladeSteuerung();
    const status = await fuehreRuntimeAuftragAus(auftrag(modell), runtime);
    assert.deepEqual(aktionen, ['stop']);
    assert.equal(status, 'rejected');
    assert.deepEqual(meldungen.map(m => m.schritt), ['accepted', 'rejected']);
    assert.ok(meldungen[1].fehler.includes(stoppFehler));
    assert.equal(meldungen[1].claim_revision, 3);
  });
}

test('Modellwechsel ohne strukturierten Stoppnachweis bleibt gesperrt', async () => {
  aktionen.length = meldungen.length = 0;
  stoppErgebnis = null;
  const { fuehreRuntimeAuftragAus } = await ladeSteuerung();
  const status = await fuehreRuntimeAuftragAus(auftrag('sonnet'), 'claude');
  assert.deepEqual(aktionen, ['stop']);
  assert.equal(status, 'rejected');
  assert.equal(meldungen.at(-1).schritt, 'rejected');
  assert.match(meldungen.at(-1).fehler, /stop_alte_runtime_fehlgeschlagen/);
});

test('Modellwechsel nach bestätigtem Stopp startet und meldet das Zielmodell', async () => {
  aktionen.length = meldungen.length = 0;
  stoppErgebnis = { success: true, steps: { prozess_beendet: true } };
  const { fuehreRuntimeAuftragAus } = await ladeSteuerung();
  const status = await fuehreRuntimeAuftragAus(auftrag('agy/gemini-fixture'), 'claude');
  assert.deepEqual(aktionen, ['stop', 'spawn']);
  assert.equal(status, 'completed');
  assert.deepEqual(meldungen.map(m => m.schritt), ['accepted', 'completed']);
  assert.deepEqual(meldungen[1].tatsaechlich, { runtime: 'claude', modell: 'agy/gemini-fixture' });
});
