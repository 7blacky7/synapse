/**
 * P29-T27: Modell-Chips der Antigravity-Zeile (Gruppierung, Hinweistext) und Quelltext-Zusicherungen: nur Anzeige, keine Freigabe.
 * Herkunft: kontingent-agy-zeile-p29-t26.test.mjs. Aufruf: node --experimental-strip-types packages/web-ui/tests/agy-modelle-logik-p29-t27.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const lies = (p) => readFileSync(join(repo, p), 'utf8');
const L = await import(pathToFileURL(join(repo, 'packages/web-ui/src/views/anbindungen/agy-modelle-logik.ts')).href);
let n = 0;
const ok = (wert, label, info) => { n++; if (!wert) console.error('DEBUG ' + label + ' | tatsaechlich: ' + JSON.stringify(info ?? null)); assert.ok(wert, label); };

const m = (id, name) => ({ id, name });
const liste = [m('gemini-4-neon-high', 'Gemini 4 Neon (High)'), m('gemini-4-neon-low', 'Gemini 4 Neon (Low)'), m('gemini-4-carbon-medium', 'Gemini 4 Carbon (Medium)'),
  m('gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'), m('gemini-pro-orchestrator', 'Orchestrator (Carbon)'), m('claude-opus-5-5-low', 'Claude Opus 5.5 (Low)'), m('ohne-klammer', 'Ohne Klammer')];
const g = L.gruppiereAgyModelle(liste);
ok(g.map((x) => x.name).join('|') === 'Gemini 4 Neon|Gemini 4 Carbon|Orchestrator|Claude Opus 5.5|Ohne Klammer', 'P29-T27 ein Chip je Modellfamilie, Reihenfolge wie geliefert', g.map((x) => x.name));
ok(g[0].varianten.join(',') === 'High,Low' && g[0].ids.length === 2 && g[2].varianten.join(',') === 'Neon,Carbon' && g[4].varianten.length === 0, 'P29-T27 Varianten im Tooltip', g);
ok(L.gruppiereAgyModelle([]).length === 0, 'P29-T27 leere Liste');

const alter = (iso) => (iso ? 'vor 3 h' : 'unbekannt');
const gelesen = { status: 'gelesen', modelle: [], gelesen_am: '2026-12-14T12:00:00Z', grund: null };
ok(L.agyModelleHinweis(gelesen, alter).includes('verwaltet die Antigravity-CLI selbst') && L.agyModelleHinweis(gelesen, alter).includes('Stand vor 3 h'), 'P29-T27 Hinweis gelesen mit Alter');
ok(L.agyModelleHinweis({ ...gelesen, status: 'veraltet' }, alter).includes('veraltet'), 'P29-T27 Hinweis veraltet');
ok(L.agyModelleHinweis({ status: 'nicht_gelesen', modelle: [], gelesen_am: null, grund: 'wird_gelesen' }, alter).includes('wird gelesen'), 'P29-T27 Hinweis wird gelesen');
ok(L.agyModelleHinweis({ status: 'unbekannt', modelle: [], gelesen_am: null, grund: 'container_laeuft_nicht' }, alter).includes('Container'), 'P29-T27 Hinweis Container laeuft nicht');
ok(L.agyModelleHinweis({ status: 'nicht_gelesen', modelle: [], gelesen_am: null, grund: 'noch_nicht_gelesen' }, alter).includes('noch nicht gelesen'), 'P29-T27 Hinweis noch nicht gelesen');
ok(L.agyModelleHinweis(null, alter) === 'Die Modelle verwaltet die Antigravity-CLI selbst.' && L.agyModelleHinweis({ status: 'funktion_aus', modelle: [], gelesen_am: null, grund: null }, alter) === 'Die Modelle verwaltet die Antigravity-CLI selbst.', 'P29-T27 Hinweis ohne Feld oder Schalter AUS');

// Quelltext: nur Anzeige
const view = lies('packages/web-ui/src/views/anbindungen/AnbindungenView.tsx');
const start = view.indexOf('data-anbieter="antigravity"');
const zeile = view.slice(start, view.indexOf('</div>}', start));
ok(start > 0 && zeile.includes('className="an-chip-lesen"') && zeile.includes('gruppiereAgyModelle(agyModelle?.modelle ?? [])'), 'P29-T27 Chips in der Antigravity-Zeile');
ok(!/onClick|Switch|umschalten|setzeFreigabe|preis|Preis|Router/.test(zeile), 'P29-T27 keine Freigabe-, Preis- oder Router-Funktion in der Zeile', zeile.match(/onClick|Switch|umschalten|setzeFreigabe|preis|Preis|Router/)?.[0]);
ok(view.includes('ladeCliContainerZustand(project)') && !view.includes('ladeCliContainerZustand(project, true)'), 'P29-T27 Seite liest weiter ohne neu');
const sichtbar = zeile.replace(/data-agy-modell/g, '');
ok(!/agent/i.test(sichtbar), 'P29-T27 kein Wort Agent im sichtbaren Text');
const css = lies('packages/web-ui/src/views/anbindungen/anbindungen.css');
ok(css.includes('.an-chip-lesen{') && /an-chip-lesen\{[^}]*var\(--border\)/.test(css) && !/an-chip-lesen\{[^}]*#[0-9a-fA-F]{3,6}/.test(css), 'P29-T27 CSS nur mit Theme-Variablen');

console.log('TEST_GRUEN P29-T27 Antigravity-Modelle checks=' + n);
