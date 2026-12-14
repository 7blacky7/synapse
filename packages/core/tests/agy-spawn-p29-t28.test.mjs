/**
 * P29-T28 C3/C4 (Plan 39076): Spawn je agy-Modell. Ohne DB/Docker: Modellaufloesung (agents), Effort-Pruefung (Pruefpunkt Koordinator: agy/<id>
 * darf in pruefeSpawnEffort nicht scheitern), Quelltext-Zusicherungen fuer Spawn (Freigabe) und Daemon-Worker (Bindung).
 * Aufruf nach Build von core und agents: node packages/core/tests/agy-spawn-p29-t28.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const repo = new URL('../../../', import.meta.url);
let checks = 0;
const ok = (v, label, ist) => { assert.ok(v, 'P29-T28 ' + label + ' | ist=' + JSON.stringify(ist)); checks++; };

// A Modellaufloesung: agy/<id> -> Antigravity-Runtime, fullId nackt.
const M = await import(new URL('packages/agents/dist/models.js', repo).href);
const e = M.resolveModel('agy/gemini-4-neon-low');
ok(e && e.provider === 'antigravity' && e.fullId === 'gemini-4-neon-low' && e.alias === 'agy/gemini-4-neon-low' && e.runtimePath === '@synapse/agents-antigravity/runtime', 'A agy/<id> aufgeloest', e);
ok(M.resolveModel('agy/Bad Id') === null || M.resolveModel('agy/Bad Id')?.provider !== 'antigravity', 'A ungueltige ID nicht als agy');

// B Pruefpunkt: pruefeSpawnEffort wirft fuer agy/<id> nicht (ohne Registry-Eintrag, mit und ohne Effort).
// WICHTIG (ahorn-Wunsch 2): Bei agy wird ein uebergebener effort STILLSCHWEIGEND IGNORIERT. Der Effort steckt allein in der
// Modell-ID (z. B. ...-low/-high), die agy-Runtime (container-acp) wertet effort nicht aus. 'agy/x-low' mit effort 'high'
// laeuft also mit low. Massgeblich ist nur die ID.
const S = await import(new URL('packages/core/dist/services/specialist-spawn-args.js', repo).href);
for (const effort of [undefined, 'high', 'low']) {
  await S.pruefeSpawnEffort('agy/claude-opus-5-5-high', effort, { getModel: async () => null });
  checks++;
}
console.log('PASS P29-T28 B pruefeSpawnEffort laesst agy/<id> durch (effort wird bei agy ignoriert, Effort steckt in der ID)');

// C Quelltext: Spawn prueft die Freigabe, Worker bindet agy/<id> wie antigravity.
const ac = readFileSync(new URL('packages/core/src/services/agent-container.ts', repo), 'utf8');
ok(/AGY_MODELL_SCHLUESSEL\.test\(model\)/.test(ac) && /pruefeCliAnbindung\('agy', model\)/.test(ac), 'C Spawn erkennt agy/<id> und prueft die Freigabe');
const w = readFileSync(new URL('packages/file-watcher-daemon-ts/src/specialist-job-worker.ts', repo), 'utf8');
ok(/\^agy\\\/\[a-z0-9\._-\]\{1,80\}\$/.test(w) && /!agyModell/.test(w), 'C Worker-Bindung akzeptiert agy/<id>');

console.log('TEST_GRUEN P29-T28 C3/C4 checks=' + checks);
