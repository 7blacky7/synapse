/**
 * P29-T15: Login-Terminal JE CLI im Dialog 'Container hinzufuegen' (Claude Code, Codex CLI, Antigravity). Logik per strip-types, Einbau per Quelltext.
 * Die Browserabnahme (hell/dunkel, echte Terminals) macht ein Agent im KI-Browser.
 *   node --experimental-strip-types packages/web-ui/tests/cli-terminal-p29-t15.test.mjs
 * Herkunft: Muster cli-container-p29-t12.test.mjs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const L = await import(pathToFileURL(join(repo, 'packages/web-ui/src/components/cli-terminal-logik.ts')).href);
const quelle = (rel) => fs.readFileSync(join(repo, 'packages/web-ui/src', rel), 'utf8');

const cli = (runtime, installed, auth) => ({ runtime, installed, authentication: { status: auth } });
const gruppe = (name, ...clis) => ({ name, clis });
const CLI = 'synapse-runtime-cli';

// Transport und Namen: agy hat keine eigene Runtime, es laeuft ueber das claude-Terminal im selben Container
assert.deepEqual(L.TERMINAL_TRANSPORT, { claude: 'claude', codex: 'codex', agy: 'claude' });
assert.deepEqual(L.TERMINAL_NAME, { claude: 'Claude Code', codex: 'Codex CLI', agy: 'Antigravity' });

// terminalGehoert: agy nur im gemeinsamen Container
const gemeinsam = gruppe(CLI, cli('claude', true, 'authenticated'), cli('codex', true, 'not_authenticated'));
assert.equal(L.terminalGehoert(gemeinsam, 'claude'), true);
assert.equal(L.terminalGehoert(gemeinsam, 'codex'), true);
assert.equal(L.terminalGehoert(gemeinsam, 'agy'), true);
assert.equal(L.terminalGehoert(gruppe('synapse-runtime-claude', cli('claude', true, 'authenticated')), 'agy'), false, 'kein agy im Einzelcontainer');
assert.equal(L.terminalGehoert(gruppe('synapse-runtime-codex', cli('codex', true, 'authenticated')), 'claude'), false);

// Hauptknopf: Claude/Codex mit offener Anmeldung zuerst, dann agy, sonst erste installierte CLI
assert.equal(L.ersteOffeneAnmeldung(gemeinsam, 'nein'), 'codex', 'offenes Codex vor offenem agy');
assert.equal(L.ersteOffeneAnmeldung(gruppe(CLI, cli('claude', true, 'authenticated'), cli('codex', true, 'authenticated')), 'nein'), 'agy');
assert.equal(L.ersteOffeneAnmeldung(gruppe(CLI, cli('claude', true, 'authenticated'), cli('codex', true, 'authenticated')), 'ja'), 'claude', 'alles angemeldet: erste installierte');
assert.equal(L.ersteOffeneAnmeldung(gruppe(CLI, cli('claude', false, 'unknown'), cli('codex', true, 'authenticated')), undefined), 'codex');
assert.equal(L.ersteOffeneAnmeldung(gruppe('synapse-runtime-codex', cli('codex', true, 'authenticated')), 'nein'), 'codex', 'agy nie im Einzelcontainer');
assert.equal(L.ersteOffeneAnmeldung(gruppe(CLI), 'nein'), 'claude', 'leere Gruppe faellt nicht um');

// Knopf je CLI-Zeile: immer ein Terminal dieser CLI, Anmelden nur bei offener Anmeldung
assert.deepEqual(L.loginKnopf(true, 'not_authenticated', 'laeuft'), { sichtbar: true, primaer: true, text: 'Anmelden' });
assert.deepEqual(L.loginKnopf(true, 'authenticated', 'bereit'), { sichtbar: true, primaer: false, text: 'Login-Terminal' });
assert.equal(L.loginKnopf(false, 'unknown', 'laeuft').sichtbar, false, 'nicht installiert: kein Terminal');
assert.equal(L.loginKnopf(true, 'unknown', 'nicht_angelegt').sichtbar, false);

// Antigravity: Anmeldestatus und Knopf
assert.deepEqual(L.agyAnsicht('ja', 'bereit'), { text: 'angemeldet', ton: 'ok', knopf: 'Login-Terminal', primaer: false });
assert.deepEqual(L.agyAnsicht('nein', 'laeuft'), { text: 'Anmeldung offen', ton: 'warn', knopf: 'Anmelden', primaer: true });
assert.deepEqual(L.agyAnsicht('binary_fehlt', 'laeuft'), { text: 'agy fehlt im Image', ton: 'fehler', knopf: null, primaer: false });
assert.deepEqual(L.agyAnsicht('unbekannt', 'laeuft'), { text: 'nicht geprüft', ton: 'leer', knopf: 'Login-Terminal', primaer: false });
assert.equal(L.agyAnsicht(undefined, 'laeuft').text, 'nicht geprüft', 'alter Server ohne Feld');
assert.equal(L.agyAnsicht('nein', 'gestoppt').knopf, null, 'ohne laufenden Container kein Terminal');

// Einbau (Quelltext)
const term = quelle('components/CodexTerminal.tsx');
const dialog = quelle('views/anbindungen/ContainerDialog.tsx');
assert.match(term, /agy: \{\s*label: 'Antigravity'/, 'Terminal-Meta fuer Antigravity');
assert.match(term, /loginCommand: 'agy login'/);
assert.match(term, /loginCommand: 'claude auth login'/);
assert.match(term, /loginCommand: 'codex login --device-auth'/);
assert.match(term, /cli\?: TerminalCli/);
assert.match(term, /terminalMeta\[cli \?\? runtime\]/);
assert.match(term, /\}, \[runtime, cli\]\);/, 'Wechsel der CLI baut das Terminal neu auf');
assert.match(dialog, /ersteOffeneAnmeldung\(g, agyFuer\(g\)\)/);
assert.match(dialog, /<AgentRuntimeTerminal runtime=\{TERMINAL_TRANSPORT\[terminal\]\} cli=\{terminal\} \/>/);
assert.match(dialog, /<b>\{terminalTitel\(g, terminal\)\}<\/b>/, 'Titel kommt aus der Logik (gemeinsamer Container: Terminal · synapse-runtime-cli)');
assert.match(dialog, /container=\{g\.name === CLI_CONTAINER_NAME \? \{ titel: terminalTitel\(g, terminal\), logins: LOGIN_AUSWAHL, auswahl: terminal \} : undefined\}/, 'Login-Auswahl nur im gemeinsamen Container');
assert.match(dialog, /setTerminal\('agy'\)/);
assert.match(dialog, /agyAnsicht\(cli\.antwort\.agy_anmeldung, z\)/);
assert.match(dialog, /terminalGehoert\(g, terminal\)/);
assert.doesNotMatch(dialog, /offeneAnmeldung\(g\)\[0\]/, 'kein fest verdrahtetes erstes CLI mehr');
// Nachtrag: Anmeldestatus mit Zeitstempel (zwischengespeichert), Erneut pruefen liest live
assert.equal(L.geprueftText(null), null);
assert.equal(L.geprueftText('kein-datum'), null);
assert.match(L.geprueftText('2026-12-14T08:15:00Z'), /^geprüft \d{2}:\d{2}$/);
const api = quelle('api/anbindungen.ts');
assert.match(api, /'\/cli-container-zustand' \+ \(neu \? '\?neu=1' : ''\)/, 'Erneut pruefen -> ?neu=1');
assert.match(dialog, /ladeCliContainerZustand\(project \?\? '', neu\)/);
assert.match(dialog, /void ladeCli\(true\)/, 'Erneut pruefen und Terminal schliessen lesen live');
assert.match(dialog, /geprueftText\(cli\.antwort\.agy_anmeldung_geprueft_am\)/, 'Zeitstempel in der Zeile');
assert.match(dialog, /cli\.antwort\.agy\.bereit === false \? /, 'Bereitschaft (wird beim Start geprueft) verdraengt den Anmeldestatus nicht mehr');
// Nachtrag User 14.12.: ein Terminal im gemeinsamen Container, neutral beschriftet, Login je CLI als Auswahl
assert.equal(L.terminalTitel({ name: CLI }, 'agy'), 'Terminal · synapse-runtime-cli');
assert.equal(L.terminalTitel({ name: CLI }, 'claude'), 'Terminal · synapse-runtime-cli', 'nie Claude-spezifisch im gemeinsamen Container');
assert.equal(L.terminalTitel({ name: 'synapse-runtime-codex' }, 'codex'), 'Login-Terminal · Codex CLI', 'Einzelcontainer unveraendert');
assert.deepEqual(L.LOGIN_AUSWAHL.map((o) => [o.id, o.befehl]), [['claude', 'claude auth login'], ['codex', 'codex login --device-auth'], ['agy', 'agy login']]);
assert.match(term, /container\?: ContainerTerminal/);
assert.match(term, /label: container\.titel/, 'Titel aus dem Container');
assert.match(term, /container\.logins\.map\(\(l\) => <option/, 'Auswahl der Login-Vorschlaege');
assert.match(term, /sendRawInput\(loginBefehl \+ '\\r'\)/, 'Login starten sendet das gewaehlte Kommando');
assert.doesNotMatch(term, /sendRawInput\(meta\.loginCommand/, 'kein fest verdrahtetes Kommando mehr');
console.log('cli-terminal-p29-t15: gruen.');
