/**
 * P29-T24 (Plan 39064): Antigravity-Kontingent per 'agy usage'. Reine Logik, ohne DB, Docker, CLI.
 * Herkunft: packages/core/src/services/cli-kontingent.ts (baueAgyKontingentBefehl, parseAgyKontingent, baueKontingentAntwort agy).
 * Beispiel = belegte TAB-Ausgabe (Koordinator 14.12.2026). Aufruf nach Build von core: node packages/core/tests/cli-kontingent-agy-usage-p29-t24.test.mjs
 */
import assert from 'node:assert/strict';
const K = await import(new URL('../dist/services/cli-kontingent.js', import.meta.url).href);
let checks = 0;
const ok = (v, label, ist) => { assert.ok(v, 'P29-T24 ' + label + ' | ist=' + JSON.stringify(ist)); checks++; };
const JETZT = Date.parse('2026-12-14T14:00:00.000Z');
const AUSGABE = [
  'Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-20T02:41:06Z',
  'Gemini Models\tFive Hour Limit Remaining\t70%\t2026-12-14T18:59:25Z',
  'Claude and GPT models\tWeekly Limit Remaining\t100%\t',
  'Claude and GPT models\tFive Hour Limit Remaining\t95.5%\t',
].join('\n');

// A Befehl: Env-Whitelist, agy usage, nur neue cli-*.log loeschen, Exit-Code bleibt.
const b = K.baueAgyKontingentBefehl();
ok(b[0] === '/bin/sh' && b[1] === '-c' && b.length === 3, 'A sh -c fester Text', b);
ok(b[2].includes('/usr/bin/env -i') && b[2].includes('/usr/local/bin/agy usage') && b[2].includes('HOME=$HOME'), 'A Env-Whitelist und agy usage', b[2]);
ok(/-name "cli-\*\.log" -newer "\$m" -delete/.test(b[2]) && /rc=\$\?;.*exit \$rc$/.test(b[2]), 'A nur neue Logs, Exit-Code bleibt', b[2]);

// B Parser: Verbrauch = 100 - Remaining, Gruppen und Fenster, Reset.
const e = K.parseAgyKontingent(AUSGABE, JETZT, { exitCode: 0, dauerMs: 3000 });
ok(e.status === 'gemessen' && e.quelle === 'usage_befehl' && e.fenster.length === 4 && e.tag_geliefert === true, 'B gemessen, 4 Fenster', e);
const f = (l) => e.fenster.find((x) => x.label === l);
ok(f('Woche (Gemini)')?.prozent === 0 && f('Woche (Gemini)').reset_am === '2026-12-20T02:41:06.000Z', 'B Gemini Woche 0 % verbraucht, Reset', f('Woche (Gemini)'));
ok(f('5 h (Gemini)')?.prozent === 30 && f('5 h (Gemini)').fenster_minuten === 300, 'B Gemini 5 h: 100-70 = 30 %', f('5 h (Gemini)'));
ok(f('Woche (Claude/GPT)')?.prozent === 0 && f('Woche (Claude/GPT)').reset_am === null, 'B Claude/GPT Woche ohne Reset', f('Woche (Claude/GPT)'));
ok(f('5 h (Claude/GPT)')?.prozent === 4.5, 'B Nachkommastelle 100-95.5', f('5 h (Claude/GPT)'));
ok(e.fenster[0].label.includes('Gemini'), 'B Gemini zuerst', e.fenster.map((x) => x.label));

// C kaputte Ausgaben: nie eine Zahl.
const p = (s, meta = {}) => K.parseAgyKontingent(s, JETZT, meta);
ok(p('').grund === 'keine_ausgabe' && p('', { exitCode: 2 }).grund === 'lesen_fehlgeschlagen' && p('', { fehler: 'x' }).status === 'unbekannt', 'C leer / Fehler');
ok(p('Unbekannte Gruppe\tWeekly Limit Remaining\t50%\t').grund === 'kein_fenster', 'C unbekannte Gruppe');
ok(p('Gemini Models\tDaily Limit Remaining\t50%\t').grund === 'kein_fenster', 'C unbekanntes Fenster');
ok(p('Gemini Models\tWeekly Limit Remaining\t150%\t').grund === 'kein_fenster', 'C Prozent > 100');
ok(p('x'.repeat(17 * 1024)).grund === 'ausgabe_zu_gross', 'C zu gross');
const weit = p('Gemini Models\tFive Hour Limit Remaining\t50%\t2026-12-20T00:00:00Z');
ok(weit.fenster[0].reset_am === null, 'C Reset weiter als Fenster -> ohne Reset', weit.fenster[0]);

// D Antwort: agy aus 'agy usage', ohne Wert wie bisher 'nicht geliefert'.
const schalter = { aktiv: true, quelle: 'test' };
ok(K.baueKontingentAntwort({ schalter, codex: null, agy: e, geprueftAm: null, containerLaeuft: true }).agy.status === 'gemessen', 'D agy in der Antwort');
ok(K.baueKontingentAntwort({ schalter, codex: null, geprueftAm: null, containerLaeuft: true }).agy.grund === 'vom_anbieter_nicht_geliefert', 'D ohne agy wie bisher');

console.log('TEST_GRUEN P29-T24 core checks=' + checks);
