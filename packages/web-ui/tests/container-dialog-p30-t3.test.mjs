/** Container-Dialog (Schalter anbindungen_container_ansicht): Gruppierung, Zustaende, Aktionen. node --experimental-strip-types packages/web-ui/tests/container-dialog-p30-t3.test.mjs */
import assert from 'node:assert/strict';
import { aktionen, cliStatusText, containerZustand, gruppiereContainer, hauptAktiv, zuweisungAktiv, zustandsblock, ZUSTAND_TEXT } from '../src/views/anbindungen/container-dialog-logik.ts';

const st = (runtime, o = {}) => ({
  runtime, role: 'main', configured: true, installed: true, rootPath: '/r/cli', image: 'img:1',
  container: { name: 'synapse-runtime-cli', id: null, status: 'running' }, authentication: { status: 'authenticated' }, assignedToMain: false, ...o,
});
const gem = (a = {}, b = {}) => gruppiereContainer([st('codex', b), st('claude', a)]);

// Gemeinsamer Container = EINE Karte, feste Reihenfolge claude, codex
let g = gem();
assert.equal(g.length, 1);
assert.deepEqual(g[0].clis.map((s) => s.runtime), ['claude', 'codex']);
// Getrennte Container (vor dem Umzug) = zwei Karten
assert.equal(gruppiereContainer([st('claude', { container: { name: 'synapse-runtime-claude', id: null, status: 'running' } }), st('codex', { container: { name: 'synapse-runtime-codex', id: null, status: 'running' } })]).length, 2);
assert.equal(gruppiereContainer([null, null]).length, 0);

// Zustaende deutsch, nie roh
const nc = { container: { name: 'synapse-runtime-cli', id: null, status: 'not_created' }, installed: false, authentication: { status: 'unknown' } };
assert.equal(ZUSTAND_TEXT[containerZustand(gem(nc, nc)[0])], 'Nicht angelegt');
assert.equal(containerZustand(gem()[0]), 'bereit');
assert.equal(containerZustand(gem({}, { authentication: { status: 'not_authenticated' } })[0]), 'laeuft');
assert.equal(containerZustand(gem({ container: { name: 'synapse-runtime-cli', id: null, status: 'stopped' } }, { container: { name: 'synapse-runtime-cli', id: null, status: 'stopped' } })[0]), 'gestoppt');
assert.equal(containerZustand(gem({ lastError: 'kaputt' })[0]), 'fehler');
for (const t of Object.values(ZUSTAND_TEXT)) assert.doesNotMatch(t, /NOT_CREATED|not_created|running/);

// Hauptaktion je Zustand, genau eine
assert.equal(aktionen(gem(nc, nc)[0]).haupt, 'einrichten');
assert.equal(aktionen(gem({ container: { name: 'synapse-runtime-cli', id: null, status: 'created' } }, { container: { name: 'synapse-runtime-cli', id: null, status: 'created' } })[0]).haupt, 'starten');
assert.equal(aktionen(gem({}, { installed: false })[0]).haupt, 'installieren');
assert.equal(aktionen(gem({}, { authentication: { status: 'not_authenticated' } })[0]).haupt, 'anmelden');
assert.equal(aktionen(gem()[0]).haupt, null);

// Stoppen/Neu starten nur bei laufendem Container; nicht angelegt: nichts davon
const a0 = aktionen(gem(nc, nc)[0]);
assert.equal(a0.stoppen, false); assert.equal(a0.neustart, false); assert.equal(a0.terminal, false);
const a1 = aktionen(gem()[0]);
assert.equal(a1.stoppen, true); assert.equal(a1.neustart, true); assert.equal(a1.terminal, true);
assert.equal(aktionen(gem()[0], true).stoppen, false);

// Hauptknopf: Einrichten braucht Pfad, Diagnose sperrt
assert.equal(hauptAktiv(gem(nc, nc)[0], false, false), false);
assert.equal(hauptAktiv(gem(nc, nc)[0], false, true), true);
assert.equal(hauptAktiv(gem(nc, nc)[0], true, true), false);
assert.equal(hauptAktiv(gem({ ...nc, diagnostic: { code: 'pid_limit', message: 'x' } }, nc)[0], false, true), false);

// Zustandsblock: ein Satz je Zustand
assert.match(zustandsblock(gem({}, { authentication: { status: 'not_authenticated' } })[0]).titel, /1 Anmeldung offen/);
assert.equal(zustandsblock(gem()[0]).ton, 'ok');
assert.equal(zustandsblock(gem(nc, nc)[0]).ton, 'leer');

// Zuweisung und CLI-Status
assert.equal(zuweisungAktiv(st('claude'), false), true);
assert.equal(zuweisungAktiv(st('claude', { authentication: { status: 'not_authenticated' } }), false), false);
assert.equal(zuweisungAktiv(st('claude', { assignedToMain: true, authentication: { status: 'not_authenticated' } }), false), true);
assert.equal(cliStatusText(st('codex', { authentication: { status: 'not_authenticated' } })).ton, 'warn');
console.log('P30-T3 Container-Dialog UI-Logik: ok');
