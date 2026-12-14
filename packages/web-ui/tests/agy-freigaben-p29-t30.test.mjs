/**
 * P29-T30 (C2 der agy-dritte-CLI-Reihe): Antigravity als anklickbarer CLI-Anbieter auf der Seite Anbindungen. Quelltext-Zusicherungen (Route, Ansicht, Zustandsspeicher);
 * die Freigabe-Logik selbst (Schluessel agy/<id>, Validierung) prueft core anbindung-agy-p29-t28 (eiche, Plan 39074). Herkunft: kontingent-agy-zeile-p29-t26.test.mjs.
 * Aufruf: node packages/web-ui/tests/agy-freigaben-p29-t30.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const lies = (p) => readFileSync(join(repo, p), 'utf8');
let n = 0;
const ok = (wert, label) => { n++; assert.ok(wert, label); };

const route = lies('packages/rest-api/src/routes/anbindungen.ts');
ok(route.includes('type CliRuntime = (typeof ANBINDUNG_CLI_RUNTIMES)[number];') && route.includes('(ANBINDUNG_CLI_RUNTIMES as readonly string[]).includes(wert)'), 'P29-T30 Runtime-Validierung nur fuer CLIs mit Driver (neustart/logs lehnen agy ab)');
ok(route.includes('Promise.all(ANBINDUNG_CLI_RUNTIMES.filter(rt => !nurAnbieter || nurAnbieter === rt)') && route.includes('Promise.all(ANBINDUNG_CLI_RUNTIMES.map(async (rt) => {'), 'P29-T30 beide Driver-Schleifen (modelle, container) laufen ueber ANBINDUNG_CLI_RUNTIMES');
ok(!route.includes('Promise.all(ANBINDUNG_CLI_ANBIETER'), 'P29-T30 keine Schleife mit manager.driver ueber ANBINDUNG_CLI_ANBIETER mehr');
ok(route.includes("const modell = AGY_MODELL_PRAEFIX + m.id;") && route.includes("bewerte('agy', modell, true)") && route.includes('[...cli, ...agyListe, ...api]'), 'P29-T30 Anbieter agy mit Schluessel agy/<id> und Freigabe-Bewertung');
ok(route.includes('preis_ein: null, preis_aus: null') && route.includes('leseAgyModelleStand()') && route.includes('leseAgyAnmeldungStand()'), 'P29-T30 Modellliste und Anmeldung nur aus dem Speicher gelesen, keine Preise');
const modelle = lies('packages/rest-api/src/services/agent-runtime/cli-agy-modelle.ts');
ok(modelle.includes('export function leseAgyModelleStand()') && !/leseAgyModelleStand\(\)[^}]*execCapture/.test(modelle), 'P29-T30 leseAgyModelleStand liest nur (kein Exec)');
const zustand = lies('packages/rest-api/src/services/agent-runtime/cli-container-zustand.ts');
ok(zustand.includes('export function leseAgyAnmeldungStand(): AgyAnmeldung | null { return agyCache?.wert ?? null; }'), 'P29-T30 leseAgyAnmeldungStand liest nur den Speicher');
const view = lies('packages/web-ui/src/views/anbindungen/AnbindungenView.tsx');
ok(view.includes("agy: 'AG',"), 'P29-T30 Kuerzel AG');
ok((view.match(/<KontingentWochen k=\{kontingent\} runtime="agy" \/>/g) ?? []).length >= 2, 'P29-T30 Wochenlimits Gemini/Claude-GPT in der generischen Zeile und im Rueckfall');
ok(view.includes("{a.id === 'agy' && <small>{agyModelleHinweis(agyModelle, alterText)}</small>}"), 'P29-T30 Hinweis verwaltet die Antigravity-CLI unter den Chips');
ok(view.includes("{agyText !== null && !stand.anbieter.some((x) => x.id === 'agy') && <div className=\"an-anbieter\" data-anbieter=\"antigravity\">"), 'P29-T30 schreibgeschuetzte Sonderzeile nur als Rueckfall ohne Anbieter agy');
const sichtbar = view.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^import .*$/gm, '').replace(/AgentRuntimeControl|c\.agenten|\/api\/main-agent[^'"]*/g, '');
ok(!/agent/i.test(sichtbar), 'P29-T30 kein sichtbarer Text mit Agent auf der Seite');

console.log('TEST_GRUEN P29-T30 agy-Freigaben checks=' + n);
