/**
 * P29-T22: Anbindungen zeigt den gemeinsamen CLI-Container (synapse-runtime-cli) als EINE Karte statt je CLI eine (Claude Code, Codex CLI).
 *   A gruppiereKarten: Runtimes mit gleichem container_name/ort/rechner -> eine Karte, CLIs als Zeilen, Summe der Belegung, Containername als Titel
 *   B Einzelcontainer, fehlender container_name (aelterer Server), anderer Ort und die API-Karte bleiben getrennt; Eingabe unveraendert
 *   C kennzahlen zaehlt Karten statt Runtime-Eintraege
 *   D Quelltext: Route liefert container_name, Ansicht nutzt gruppiereKarten und zeigt 'Gemeinsamer CLI-Container'
 * Herkunft: anbindungen-p30-t3.test.mjs (gleiches Ladeverfahren). Aufruf: node --experimental-strip-types packages/web-ui/tests/anbindungen-karten-p29-t22.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const lies = (p) => readFileSync(join(repo, p), 'utf8');
const L = await import(pathToFileURL(join(repo, 'packages/web-ui/src/views/anbindungen/anbindungen-logik.ts')).href);
let n = 0;
const ok = (wert, label, info) => { n++; if (!wert) console.error('DEBUG ' + label + ' | tatsaechlich: ' + JSON.stringify(info ?? null)); assert.ok(wert, label); };

const cli = (rt, name, extra = {}) => ({
  art: 'cli', runtime: rt, name, ort: 'server', rechner: 'server', status: 'running', image: 'synapse-agent-runtime:t343', gestartet_am: '2026-12-14T10:00:00Z',
  laufzeit_s: 100, ram_bytes: 1000, ram_grenze_bytes: 4000, messung_grund: null, agenten: 1, container_name: 'synapse-runtime-cli',
  clis: [{ runtime: rt, name, anmeldung: 'authenticated', version: '1.0' }], aktionen: ['neustart', 'logs'], ...extra,
});
const api = { art: 'api', runtime: null, name: 'synapse-api', ort: 'server', rechner: 'server', status: 'running', image: null, gestartet_am: null, laufzeit_s: 5, ram_bytes: 1, ram_grenze_bytes: null, messung_grund: null, agenten: 0, clis: [], aktionen: [] };

// A gemeinsamer Container = eine Karte
const eingabe = [cli('claude', 'Claude Code'), cli('codex', 'Codex CLI', { agenten: 2 }), api];
const vorher = JSON.stringify(eingabe);
const karten = L.gruppiereKarten(eingabe);
ok(karten.length === 2 && karten[0].art === 'cli' && karten[1].art === 'api', 'P29-T22 A zwei CLI-Eintraege im selben Container -> eine Karte (+ API-Karte)', karten.map((k) => k.name));
ok(karten[0].name === 'synapse-runtime-cli' && karten[0].geteilt === true, 'P29-T22 A Titel = Containername, als geteilt markiert', karten[0]);
ok(JSON.stringify(karten[0].runtimes) === '["claude","codex"]' && karten[0].clis.map((x) => x.name).join('|') === 'Claude Code|Codex CLI', 'P29-T22 A beide CLIs als Zeilen mit eigener Anmeldung', karten[0].clis);
ok(karten[0].agenten === 3 && karten[0].image === 'synapse-agent-runtime:t343' && karten[0].ram_bytes === 1000, 'P29-T22 A Belegung summiert, Image/RAM einmal', karten[0]);
ok(JSON.stringify(eingabe) === vorher, 'P29-T22 B Eingabe bleibt unveraendert');

// B nichts zusammenlegen, was nicht zusammengehoert
const getrennt = L.gruppiereKarten([cli('claude', 'Claude Code', { container_name: 'synapse-runtime-claude' }), cli('codex', 'Codex CLI', { container_name: 'synapse-runtime-codex' })]);
ok(getrennt.length === 2 && getrennt.every((k) => !k.geteilt) && getrennt[0].name === 'Claude Code', 'P29-T22 B Einzelcontainer bleiben getrennt (Name unveraendert)', getrennt);
const ohneName = L.gruppiereKarten([cli('claude', 'Claude Code', { container_name: undefined }), cli('codex', 'Codex CLI', { container_name: null })]);
ok(ohneName.length === 2 && ohneName.every((k) => !k.geteilt), 'P29-T22 B ohne container_name (aelterer Server) bleibt wie heute', ohneName);
const anderer = L.gruppiereKarten([cli('claude', 'Claude Code'), cli('codex', 'Codex CLI', { ort: 'knoten', rechner: 'k1' })]);
ok(anderer.length === 2, 'P29-T22 B gleicher Name auf anderem Rechner ist ein anderer Container', anderer);

// C Kennzahlen zaehlen Karten
const z = L.kennzahlen(eingabe, []);
ok(z.container === 2 && z.laufen === 2, 'P29-T22 C kennzahlen: ein gemeinsamer Container + API = 2', z);

// D Quelltext
const route = lies('packages/rest-api/src/routes/anbindungen.ts');
const view = lies('packages/web-ui/src/views/anbindungen/AnbindungenView.tsx');
ok(route.includes('container_name: s?.container.name ?? null'), 'P29-T22 D Route liefert container_name je CLI-Eintrag');
ok(view.includes('gruppiereKarten(stand.container.filter(eingerichtet))') && view.includes('Gemeinsamer CLI-Container'), 'P29-T22 D Ansicht gruppiert und benennt den gemeinsamen Container');

console.log('TEST_GRUEN P29-T22 Anbindungen-Karten checks=' + n);
