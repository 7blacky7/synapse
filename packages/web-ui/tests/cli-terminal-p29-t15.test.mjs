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
assert.deepEqual(L.loginKnopf(true, 'not_authenticated', 'laeuft'), { sichtbar: true, aktiv: true, primaer: true, text: 'Anmelden', hinweis: null });
assert.deepEqual(L.loginKnopf(true, 'authenticated', 'bereit'), { sichtbar: true, aktiv: true, primaer: false, text: 'Terminal öffnen', hinweis: null }, 'F2: nicht Login-Terminal bei angemeldeter CLI');
// F1: bei gestopptem/angelegtem Container sichtbar, aber gesperrt mit Hinweis
for (const z of ['gestoppt', 'angelegt', 'unbekannt']) assert.deepEqual(L.loginKnopf(true, 'authenticated', z), { sichtbar: true, aktiv: false, primaer: false, text: 'Terminal öffnen', hinweis: 'Container zuerst starten' }, z);
assert.equal(L.loginKnopf(false, 'unknown', 'laeuft').sichtbar, false, 'nicht installiert: kein Terminal');
assert.equal(L.loginKnopf(true, 'unknown', 'nicht_angelegt').sichtbar, false);

// Antigravity: Anmeldestatus und Knopf
assert.deepEqual(L.agyAnsicht('ja', 'bereit'), { text: 'angemeldet', ton: 'ok', knopf: 'Terminal öffnen', primaer: false, aktiv: true, hinweis: null });
assert.deepEqual(L.agyAnsicht('nein', 'laeuft'), { text: 'Anmeldung offen', ton: 'warn', knopf: 'Anmelden', primaer: true, aktiv: true, hinweis: null });
assert.deepEqual(L.agyAnsicht('binary_fehlt', 'laeuft'), { text: 'agy fehlt im Image', ton: 'fehler', knopf: null, primaer: false, aktiv: true, hinweis: null });
assert.deepEqual(L.agyAnsicht('unbekannt', 'laeuft'), { text: 'Status unbekannt', ton: 'leer', knopf: 'Terminal öffnen', primaer: false, aktiv: true, hinweis: null }, 'F4: Status unbekannt statt nicht geprüft');
assert.equal(L.agyAnsicht(undefined, 'laeuft').text, 'Status unbekannt', 'alter Server ohne Feld');
// F4: Schalter AUS -> 'Funktion aus', kein Knopf
assert.deepEqual(L.agyAnsicht('nein', 'laeuft', false), { text: 'Funktion aus', ton: 'leer', knopf: null, primaer: false, aktiv: false, hinweis: 'Schalter cli_container_gemeinsam ist AUS' });
assert.deepEqual([L.agyAnsicht('nein', 'gestoppt').knopf, L.agyAnsicht('nein', 'gestoppt').aktiv, L.agyAnsicht('nein', 'gestoppt').hinweis], ['Anmelden', false, 'Container zuerst starten'], 'F1: sichtbar, aber gesperrt');

// Einbau (Quelltext)
const term = quelle('components/CodexTerminal.tsx');
const dialog = quelle('views/anbindungen/ContainerDialog.tsx');
assert.match(term, /agy: \{\s*label: 'Antigravity'/, 'Terminal-Meta fuer Antigravity');
assert.match(term, /loginCommand: 'agy login'/);
assert.match(term, /loginCommand: 'claude auth login'/);
assert.match(term, /loginCommand: 'codex login --device-auth'/);
assert.match(term, /cli\?: TerminalCli/);
assert.match(term, /terminalMeta\[cli \?\? runtime\]/);
// 39005: gemeinsamer Container -> Titel ist Teil der Abhaengigkeiten (Wechsel Einzel-/Gemeinsam-Container baut neu auf), die Login-Auswahl (loginWahl) baut NICHT neu auf.
assert.match(term, /\}, \[runtime, cli, container\?\.titel\]\);/, 'Wechsel der CLI bzw. des Container-Titels baut das Terminal neu auf');
assert.match(dialog, /ersteOffeneAnmeldung\(g, agyFuer\(g\)\)/);
// 39005: weitere Props (container=...) folgen, deshalb ohne festes Ende; die Prop container prueft der Assert 'Login-Auswahl nur im gemeinsamen Container' weiter unten.
assert.match(dialog, /<AgentRuntimeTerminal runtime=\{TERMINAL_TRANSPORT\[terminal\]\} cli=\{terminal\}/);
assert.match(dialog, /<b title=\{g\.name\}>\{terminalTitel\(g, terminal\)\}<\/b>/, 'Titel aus der Logik, technischer Name als Tooltip (F3)');
assert.match(dialog, /container=\{g\.name === CLI_CONTAINER_NAME \? \{ titel: terminalTitel\(g, terminal\), logins: LOGIN_AUSWAHL, auswahl: terminal, name: g\.name \} : undefined\}/, 'Login-Auswahl nur im gemeinsamen Container');
assert.match(dialog, /disabled=\{!!arbeitet \|\| !lk\.aktiv \|\|/, 'F1: Knopf gesperrt, solange der Container nicht laeuft');
assert.match(dialog, /title=\{lk\.hinweis \?\? undefined\}/, 'F1: Hinweis am gesperrten Knopf');
assert.match(dialog, /title=\{ag\.hinweis \?\? undefined\}/);
assert.match(dialog, /setTerminal\('agy'\)/);
assert.match(dialog, /agyAnsicht\(cli\.antwort\.agy_anmeldung, z, cli\.antwort\.schalter\.an\)/, 'F4: Schalter AUS -> Funktion aus');
assert.match(term, /<strong title=\{container\?\.name\}>\{meta\.label\}<\/strong>/, 'F3: technischer Containername als Tooltip');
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
assert.equal(L.terminalTitel({ name: CLI }, 'agy'), 'Terminal · Gemeinsamer CLI-Container', 'F3: Anzeigename statt technischem Namen');
assert.equal(L.terminalTitel({ name: CLI }, 'claude'), 'Terminal · Gemeinsamer CLI-Container', 'nie Claude-spezifisch im gemeinsamen Container');
assert.equal(L.terminalTitel({ name: 'synapse-runtime-codex' }, 'codex'), 'Login-Terminal · Codex CLI', 'Einzelcontainer unveraendert');
assert.deepEqual(L.LOGIN_AUSWAHL.map((o) => [o.id, o.befehl]), [['claude', 'claude auth login'], ['codex', 'codex login --device-auth'], ['agy', 'agy login']], 'F5/P29-T19: Auswahl ohne Gemini CLI');
assert.match(L.LOGIN_AUSWAHL.find((o) => o.id === 'agy').label, /Keyring/, 'P29-T19: agy mit Keyring-Hinweis im Text');
assert.match(term, /container\?: ContainerTerminal/);
assert.match(term, /label: container\.titel/, 'Titel aus dem Container');
assert.match(term, /container\.logins\.map\(\(l\) => <option/, 'Auswahl der Login-Vorschlaege');
assert.match(term, /sendRawInput\(loginBefehl \+ '\\r'\)/, 'Login starten sendet das gewaehlte Kommando');
assert.doesNotMatch(term, /sendRawInput\(meta\.loginCommand/, 'kein fest verdrahtetes Kommando mehr');
console.log('cli-terminal-p29-t15: gruen.');
