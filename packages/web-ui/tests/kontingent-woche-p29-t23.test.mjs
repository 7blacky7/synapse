/**
 * P29-T23: Wochenlimit je CLI-Zeile auf der Seite Anbindungen.
 *   A kontingentWoche: kuerzestes Fenster ab 7 Tagen, Prozent/Ton (ok < 80, warn ab 80, fehler ab 95), Reset, abgelaufen, veraltet
 *   B nichts sichtbar bei unbekanntem Stand, ohne Wochenfenster, Schalter AUS, fehlendem Feld
 *   C Quelltext: Ansicht nutzt KontingentWoche, liest den vorhandenen Stand ohne 'neu' und nicht im 30-s-Takt, ohne Wort 'Agent' im sichtbaren Text
 * Herkunft: anbindungen-p30-t3.test.mjs (Ladeverfahren). Aufruf: node --experimental-strip-types packages/web-ui/tests/kontingent-woche-p29-t23.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const lies = (p) => readFileSync(join(repo, p), 'utf8');
const K = await import(pathToFileURL(join(repo, 'packages/web-ui/src/views/anbindungen/kontingent-logik.ts')).href);
let n = 0;
const ok = (wert, label, info) => { n++; if (!wert) console.error('DEBUG ' + label + ' | tatsaechlich: ' + JSON.stringify(info ?? null)); assert.ok(wert, label); };

const JETZT = Date.parse('2026-12-14T13:00:00Z');
const f = (label, minuten, prozent, extra = {}) => ({ label, fenster_minuten: minuten, prozent, reset_am: '2026-12-19T05:00:00Z', abgelaufen: false, ...extra });
const e = (fenster, extra = {}) => ({ status: 'gemessen', quelle: 'test', grund: null, plan: 'max', gemessen_am: '2026-12-14T12:00:00Z', fenster, tag_geliefert: true, erreicht_text: null, ...extra });
const k = (claude, codex) => ({ schalter: { an: true, quelle: 'test' }, status: 'aktiv', claude, codex });

// A
const a = K.kontingentWoche(k(e([f('5 h', 300, 10), f('7 Tage', 10080, 44)]), e([f('Woche', 10080, 83)])), 'claude', JETZT);
ok(a && a.label === 'Woche' && a.prozent === 44 && a.prozentText === '44 %' && a.ton === 'ok', 'P29-T23 A Claude: Woche 44 % (nicht das 5-h-Fenster)', a);
ok(a.resetText?.startsWith('Reset ') && a.ariaText === 'Woche: 44 % verbraucht' && a.meta.includes('Claude'), 'P29-T23 A Reset und Beschriftung', a);
const c = K.kontingentWoche(k(e([f('5 h', 300, 10)]), e([f('Woche', 10080, 83)])), 'codex', JETZT);
ok(c && c.prozent === 83 && c.ton === 'warn', 'P29-T23 A Codex: ab 80 % Warnton', c);
ok(K.kontingentWoche(k(e([f('Woche', 10080, 96)])), 'claude', JETZT)?.ton === 'fehler', 'P29-T23 A ab 95 % Fehlerton');
const abgelaufen = K.kontingentWoche(k(e([f('Woche', 10080, 70, { abgelaufen: true })])), 'claude', JETZT);
ok(abgelaufen?.ton === 'leer' && abgelaufen.resetText === 'inzwischen zurückgesetzt', 'P29-T23 A abgelaufenes Fenster: nur noch Vergangenheit', abgelaufen);
ok(K.kontingentWoche(k(e([f('Woche', 10080, 44)], { status: 'veraltet' })), 'claude', JETZT)?.ton === 'warn', 'P29-T23 A veralteter Stand mindestens Warnton');
ok(K.kontingentWoche(k(e([f('Woche', 10080, 44, { reset_am: null })])), 'claude', JETZT)?.resetText === null, 'P29-T23 A ohne Reset-Zeit kein Reset-Text');

// B
ok(K.kontingentWoche(k(e([f('5 h', 300, 10)])), 'claude', JETZT) === null, 'P29-T23 B ohne Wochenfenster nichts sichtbar');
ok(K.kontingentWoche(k({ ...e([]), status: 'unbekannt' }), 'claude', JETZT) === null && K.kontingentWoche(k({ ...e([]), status: 'nicht_verfuegbar' }), 'claude', JETZT) === null, 'P29-T23 B unbekannt/nicht verfuegbar: nichts');
ok(K.kontingentWoche({ schalter: { an: false, quelle: 'test' }, status: 'funktion_aus' }, 'claude', JETZT) === null && K.kontingentWoche(undefined, 'claude', JETZT) === null && K.kontingentWoche(null, 'codex', JETZT) === null, 'P29-T23 B Schalter AUS oder Feld fehlt: nichts');
ok(K.kontingentWoche(k(undefined, e([f('Woche', 10080, 5)])), 'claude', JETZT) === null, 'P29-T23 B kein Eintrag fuer diese CLI');

// C
const view = lies('packages/web-ui/src/views/anbindungen/AnbindungenView.tsx');
ok(view.includes('<KontingentWoche k={kontingent} runtime={a.id} />') && view.includes('ladeCliContainerZustand(project)') && !view.includes('ladeCliContainerZustand(project, true)'), 'P29-T23 C Ansicht liest den vorhandenen Stand ohne neu');
ok(!/setInterval\([^)]*ladeKontingent/.test(view), 'P29-T23 C kein Abruf im 30-s-Takt');
const komp = lies('packages/web-ui/src/views/anbindungen/KontingentWoche.tsx').replace(/\/\*[\s\S]*?\*\//g, '');
ok(!/agent/i.test(komp.replace(/^import .*$/gm, '')), 'P29-T23 C kein sichtbarer Text mit „Agent“');

console.log('TEST_GRUEN P29-T23 Wochenlimit checks=' + n);
