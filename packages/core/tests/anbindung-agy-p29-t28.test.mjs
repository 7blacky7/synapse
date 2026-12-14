/**
 * P29-T28 C1 (Plan 39074): agy als dritte Abo-CLI in den Freigaben; Router lehnt agy-Stufen bis C4 ab. Ohne DB (nur reine Funktionen und Router-Validierung vor PG).
 * Herkunft: packages/core/src/services/anbindung-freigaben.ts, anbindung-router.ts. Aufruf nach Build von core: node packages/core/tests/anbindung-agy-p29-t28.test.mjs
 */
import assert from 'node:assert/strict';
const F = await import(new URL('../dist/services/anbindung-freigaben.js', import.meta.url).href);
let checks = 0;
const ok = (v, label, ist) => { assert.ok(v, 'P29-T28 ' + label + ' | ist=' + JSON.stringify(ist)); checks++; };
ok(F.ANBINDUNG_CLI_ANBIETER.includes('agy') && !F.ANBINDUNG_CLI_RUNTIMES.includes('agy') && F.ANBINDUNG_CLI_RUNTIMES.join() === 'claude,codex', 'A agy Anbieter, aber keine Driver-Runtime', F.ANBINDUNG_CLI_RUNTIMES);
ok(F.cliModellSchluessel('agy', 'gemini-4-neon-high') === 'agy/gemini-4-neon-high' && F.cliModellSchluessel('agy', 'agy/x') === 'agy/x', 'B Schluessel agy/<id>');
ok(F.cliModellSchluessel('codex', 'gpt-5') === 'codex/gpt-5' && F.cliModellSchluessel('claude', 'opus') === 'opus', 'B codex/claude unveraendert');
ok(F.AGY_MODELL_SCHLUESSEL.test('agy/claude-opus-5-5-high') && !F.AGY_MODELL_SCHLUESSEL.test('agy/Bad Id') && !F.AGY_MODELL_SCHLUESSEL.test('gemini-4-neon') && !F.AGY_MODELL_SCHLUESSEL.test('agy/' + 'a'.repeat(81)), 'C Validierung agy/<id>');
// D Router: agy-Stufe wird vor jedem PG-Zugriff abgelehnt (Rechtepruefung/Schalter kommen davor; der Fehlercode ist router_agy_noch_nicht).
const R = await import(new URL('../dist/services/anbindung-router.js', import.meta.url).href);
const quelle = (await import('node:fs')).readFileSync(new URL('../src/services/anbindung-router.ts', import.meta.url), 'utf8');
ok(/anbieter === 'agy'\) fehler\('router_agy_noch_nicht'/.test(quelle) && typeof R.setzeRouter === 'function', 'D Router lehnt agy-Stufen mit router_agy_noch_nicht ab (Quelltext)');
console.log('TEST_GRUEN P29-T28 C1 checks=' + checks);
