/**
 * P29-T26 Layout-Fix (User-Screenshot 14.12. 16:29): (1) die rechte Spalte der Antigravity-Zeile ist buendig mit Claude und Codex, weil die Zeile statt des Freigabe-Schalters
 * einen unsichtbaren Platzhalter gleicher Breite (Klasse switch) hat; (2) der Leer-Hinweis der Hilfsassistenten verdeckt nicht mehr dauerhaft den rechten Seitenrand.
 * Quelltext-Pruefung (Layout braucht den Browser; die Abnahme folgt im KI-Browser mit Screenshots). Aufruf: node packages/web-ui/tests/anbindungen-layout-p29-t26.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const lies = (p) => readFileSync(join(repo, p), 'utf8');
let n = 0;
const ok = (wert, label) => { n++; assert.ok(wert, label); };

const view = lies('packages/web-ui/src/views/anbindungen/AnbindungenView.tsx');
const start = view.indexOf('data-anbieter="antigravity"');
const zeile = view.slice(start, view.indexOf('</div>}', start));
ok(start > 0 && zeile.trimEnd().endsWith('<span className="switch an-schalter-platz" aria-hidden="true" />'), 'P29-T26 letzte Spalte der Antigravity-Zeile ist der Platzhalter mit der Breite des Schalters');
ok(!/<span \/>\s*$/.test(zeile), 'P29-T26 kein leeres span mehr als letzte Spalte (waere 0 px breit)');
const css = lies('packages/web-ui/src/views/anbindungen/anbindungen.css');
ok(css.includes('.an-schalter-platz{visibility:hidden}'), 'P29-T26 Platzhalter unsichtbar, aber mit Platz (visibility statt display)');
ok(/\.an-anbieter\{display:grid;grid-template-columns:34px 200px minmax\(0,1fr\) 220px auto/.test(css), 'P29-T26 Raster unveraendert: letzte Spalte auto = Breite des Schalters');
const dock = lies('packages/web-ui/src/components/main-agent-assistant-dock.css');
ok(dock.includes('.main-assistant-rail .dock-empty{display:none}') && dock.includes('.main-assistant-rail:hover .dock-empty,.main-assistant-rail:focus-within .dock-empty{display:block}'), 'P29-T26 Leer-Hinweis nur beim Zeigen/Fokus des Griffs');
const tsx = lies('packages/web-ui/src/components/MainAgentAssistantDock.tsx');
ok(tsx.includes('Keine Hilfsassistenten') && tsx.includes('className="main-assistant-rail-handle"'), 'P29-T26 Text und Griff bleiben im Bestand (ehrlicher Leerzustand erreichbar)');

console.log('TEST_GRUEN P29-T26 Layout checks=' + n);
