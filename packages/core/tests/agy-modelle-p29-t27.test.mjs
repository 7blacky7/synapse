/**
 * P29-T27: Befehl und Parser fuer 'agy models' (core agy-modelle.ts). Ohne Docker und Datenbank.
 * Herkunft: agy-status-p29-t15.test.mjs (gleiche Whitelist). Aufruf nach Build von core: node packages/core/tests/agy-modelle-p29-t27.test.mjs
 */
import assert from 'node:assert/strict';

const repo = new URL('../../../', import.meta.url);
const M = await import(new URL('packages/core/dist/services/agy-modelle.js', repo).href);
const S = await import(new URL('packages/core/dist/services/agy-status.js', repo).href);
let n = 0;
const ok = (wert, label, info) => { n++; if (!wert) console.error('DEBUG ' + label + ' | tatsaechlich: ' + JSON.stringify(info ?? null)); assert.ok(wert, label); };

// Befehl
const b = M.baueAgyModelleBefehl();
ok(b.length === 3 && b[0] === '/bin/sh' && b[1] === '-c', 'P29-T27 Befehl: /bin/sh -c', b);
ok(b[2].includes('/usr/bin/env -i') && b[2].includes(S.AGY_STATUS_PFAD + ' models'), 'P29-T27 Befehl: env -i und agy models', b[2]);
ok(S.AGY_STATUS_ENV.every((k) => b[2].includes('${' + k + ':+"' + k + '=$' + k + '"}')), 'P29-T27 Befehl: dieselbe Env-Whitelist wie die Statusprobe', b[2]);
ok(!b[2].includes(' usage') && !b[2].includes('login'), 'P29-T27 Befehl: nur models');
ok(b[2].includes('-name "cli-*.log"') && b[2].includes('-newer "$m" -delete'), 'P29-T27 Befehl: raeumt nur neu entstandene cli-*.log auf', b[2]);

// Parser
const AUSGABE = 'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\nclaude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)\n';
const p = M.parseAgyModelle(AUSGABE);
ok(p.grund === null && p.modelle.length === 5 && p.modelle[0].id === 'gemini-4-neon-high' && p.modelle[0].name === 'Gemini 4 Neon (High)', 'P29-T27 Parser: Modelle, Kopfzeile ignoriert', p);
ok(M.parseAgyModelle('Fetching...\n').grund === 'kein_modell' && M.parseAgyModelle('   \n').grund === 'keine_ausgabe' && M.parseAgyModelle('').grund === 'keine_ausgabe', 'P29-T27 Parser: leer oder ohne Modell');
ok(M.parseAgyModelle('x'.repeat(M.AGY_MODELLE_AUSGABE_MAX + 1)).grund === 'ausgabe_zu_gross', 'P29-T27 Parser: zu grosse Ausgabe');
ok(M.parseAgyModelle('ä'.repeat(M.AGY_MODELLE_AUSGABE_MAX / 2 + 1)).grund === 'ausgabe_zu_gross', 'P29-T27 Parser: Grenze in UTF-8-Bytes');
const idGrenzen = M.parseAgyModelle(['a', 'b'.repeat(80), 'c'.repeat(81)].map(id => id + '\tName').join('\n'));
ok(idGrenzen.modelle.map(({id}) => id.length).join(',') === '1,80', 'P29-T27 Parser: gültige ID-Länge wie in der Modellauswahl');
const schlecht = ['A-gross\tName', 'ok-id\t', 'zwei\tTabs\tdrei', 'ohne-tab Name', 'steuer-id\tNa\u0007me', 'lang-id\t' + 'n'.repeat(81), '-fuehrend\tName', 'ok-modell\tOk Modell (Low)', 'ok-modell\tDoppelt'].join('\n');
const ps = M.parseAgyModelle(schlecht);
ok(ps.modelle.length === 1 && ps.modelle[0].id === 'ok-modell' && ps.modelle[0].name === 'Ok Modell (Low)', 'P29-T27 Parser: ungueltige Zeilen, Steuerzeichen, Doppelte werden ignoriert', ps);
const viele = Array.from({ length: 200 }, (_, i) => 'm' + i + '-x\tModell ' + i).join('\n');
ok(M.parseAgyModelle(viele).modelle.length === M.AGY_MODELLE_MAX, 'P29-T27 Parser: hoechstens AGY_MODELLE_MAX');
ok(M.parseAgyModelle('a-b\r\nmodell-eins\tName Eins\r\n').modelle[0]?.name === 'Name Eins', 'P29-T27 Parser: CRLF');

console.log('TEST_GRUEN P29-T27 core agy-modelle checks=' + n);
