/**
 * P29-T26: Antigravity-Zeile unter 'Modelle in den CLI-Containern' (Anmeldestatus, Wochenlimit je Gruppe).
 *   A kontingentWochen: alle Wochenfenster (ab 7 Tagen) mit eigenem Namen, in gelieferter Reihenfolge; Ton, Reset, veraltet
 *   B nichts bei unbekanntem Stand, ohne Wochenfenster, Schalter AUS, fehlendem Feld
 *   C agyAnmeldungText
 *   D Quelltext: Ansicht zeigt die Zeile nur mit geladenem Stand, ohne neue Abfrage, ohne Wort 'Agent' im sichtbaren Text
 * Herkunft: kontingent-woche-p29-t23.test.mjs. Aufruf: node --experimental-strip-types packages/web-ui/tests/kontingent-agy-zeile-p29-t26.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const lies = (p) => readFileSync(join(repo, p), 'utf8');
const K = await import(pathToFileURL(join(repo, 'packages/web-ui/src/views/anbindungen/kontingent-logik.ts')).href);
const A = await import(pathToFileURL(join(repo, 'packages/web-ui/src/views/anbindungen/anbindungen-logik.ts')).href);
let n = 0;
const ok = (wert, label, info) => { n++; if (!wert) console.error('DEBUG ' + label + ' | tatsaechlich: ' + JSON.stringify(info ?? null)); assert.ok(wert, label); };

const JETZT = Date.parse('2026-12-14T13:00:00Z');
const f = (label, minuten, prozent, extra = {}) => ({ label, fenster_minuten: minuten, prozent, reset_am: '2026-12-19T05:00:00Z', abgelaufen: false, ...extra });
const e = (fenster, extra = {}) => ({ status: 'gemessen', quelle: 'test', grund: null, plan: null, gemessen_am: '2026-12-14T12:00:00Z', fenster, tag_geliefert: true, erreicht_text: null, ...extra });
const k = (agy) => ({ schalter: { an: true, quelle: 'test' }, status: 'aktiv', agy });

// A
const agy = e([f('5 h (Gemini)', 300, 0), f('Woche (Gemini)', 10080, 12), f('5 h (Claude/GPT)', 300, 0), f('Woche (Claude/GPT)', 10080, 83)]);
const w = K.kontingentWochen(k(agy), 'agy', JETZT);
ok(w.length === 2 && w[0].label === 'Woche (Gemini)' && w[1].label === 'Woche (Claude/GPT)', 'P29-T26 A beide Wochenfenster, Reihenfolge wie geliefert, 5-h-Fenster nicht dabei', w.map((x) => x.label));
ok(w[0].prozentText === '12 %' && w[0].ton === 'ok' && w[1].prozentText === '83 %' && w[1].ton === 'warn', 'P29-T26 A Prozent und Ton je Gruppe (ab 80 % Warnton)', w);
ok(w[0].resetText?.startsWith('Reset ') && w[0].ariaText === 'Woche (Gemini): 12 % verbraucht' && w[0].meta.includes('Antigravity'), 'P29-T26 A Reset, Beschriftung, Anbieter im Tooltip', w[0]);
ok(K.kontingentWochen(k({ ...agy, status: 'veraltet' }), 'agy', JETZT).every((x) => x.ton === 'warn' || x.ton === 'fehler'), 'P29-T26 A veralteter Stand mindestens Warnton');
ok(K.kontingentWochen(k(e([f('Woche (Gemini)', 10080, 5, { abgelaufen: true })])), 'agy', JETZT)[0].resetText === 'inzwischen zurückgesetzt', 'P29-T26 A abgelaufenes Fenster: nur noch Vergangenheit');

// B
ok(K.kontingentWochen(k(e([f('5 h (Gemini)', 300, 1)])), 'agy', JETZT).length === 0, 'P29-T26 B ohne Wochenfenster nichts');
ok(K.kontingentWochen(k({ ...e([]), status: 'unbekannt' }), 'agy', JETZT).length === 0 && K.kontingentWochen(k({ ...e([]), status: 'nicht_verfuegbar' }), 'agy', JETZT).length === 0, 'P29-T26 B unbekannt/nicht verfuegbar: nichts');
ok(K.kontingentWochen({ schalter: { an: false, quelle: 'test' }, status: 'funktion_aus' }, 'agy', JETZT).length === 0 && K.kontingentWochen(undefined, 'agy', JETZT).length === 0 && K.kontingentWochen(k(undefined), 'agy', JETZT).length === 0, 'P29-T26 B Schalter AUS, Feld oder Eintrag fehlt: nichts');

// C
ok(A.agyAnmeldungText('ja') === 'angemeldet' && A.agyAnmeldungText('nein') === 'nicht angemeldet' && A.agyAnmeldungText('binary_fehlt') === 'nicht installiert' && A.agyAnmeldungText('unbekannt') === 'nicht geprüft' && A.agyAnmeldungText(undefined) === 'nicht geprüft', 'P29-T26 C agyAnmeldungText');

// D
const view = lies('packages/web-ui/src/views/anbindungen/AnbindungenView.tsx');
ok(view.includes('{agyText !== null && <div className="an-anbieter" data-anbieter="antigravity">') && view.includes('<KontingentWochen k={kontingent} runtime="agy" />'), 'P29-T26 D Zeile nur mit geladenem Stand, zeigt beide Wochenfenster');
ok(view.includes('ladeCliContainerZustand(project)') && !view.includes('ladeCliContainerZustand(project, true)'), 'P29-T26 D weiter ohne neu (keine neue Messung)');
const komp = lies('packages/web-ui/src/views/anbindungen/KontingentWochen.tsx').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^import .*$/gm, '');
ok(!/agent/i.test(komp), 'P29-T26 D kein sichtbarer Text mit „Agent“ in der Komponente');

console.log('TEST_GRUEN P29-T26 Antigravity-Zeile checks=' + n);
