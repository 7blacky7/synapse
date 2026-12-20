/**
 * P29-T21: Quelltextvertrag der Neustart-Aktion im Hauptagent-Chat.
 * Startbedingungen, beobachtete Prozessgeneration und Deduplizierung prüft
 * zusätzlich die Core-Suite hauptagent-lauf-p22-t6.test.mjs.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const view = read('../src/views/hauptagent/MainAgentView.tsx');
const api = read('../src/api/agent-runtime.ts');

const hint = view.match(/\{mainContainerWechsel && !mainApi && !thinking && !chatCollapsed && \([\s\S]*?data-main-container-wechsel[\s\S]*?<\/div>\s*\)\}/)?.[0];
assert.ok(hint, 'Neustart-Hinweis erscheint im geöffneten CLI-Chat beim erkannten Containerwechsel');
assert.match(hint, /role="status"/);
assert.match(hint, /Der Hauptagent läuft nicht/);
assert.match(hint, /disabled=\{!mainNeustartBereit \|\| mainNeustartLaeuft\}/);
assert.match(hint, /onClick=\{\(\) => void mainNeuStarten\(\)\}/);
assert.match(hint, /mainNeustartLaeuft \? 'Neustart wird beauftragt …' : 'Hauptagent neu starten'/);
assert.match(hint, /!mainNeustartBereit && ' Prüfe die CLI-Anmeldung und die Verbindung des Runtime-Daemons\.'/);
assert.match(view, /starteMainAgentNachContainerwechsel\(runtime, mainContainerWechsel\)/);
assert.match(api, /'\/api\/main-agent\/runtime\/neu-starten', \{\s*method: 'POST'/);
assert.match(api, /container_gestartet_am: wechsel\.container_gestartet_am/);
assert.match(api, /wrapper_zuletzt_aktiv: wechsel\.wrapper_zuletzt_aktiv/);

console.log('P29-T21 Neustart-Hinweis und API-Vertrag grün');
