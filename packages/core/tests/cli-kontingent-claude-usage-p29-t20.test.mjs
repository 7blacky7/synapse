/**
 * P29-T20 (Plan 39059, Auflage ahorn): reine Logik der Claude-Kontingent-Abfrage per 'claude -p /usage'. Ohne DB, ohne Docker, ohne CLI.
 * Herkunft: packages/core/src/services/cli-kontingent.ts (baueClaudeKontingentBefehl, claudeResetZuMs, parseClaudeKontingent,
 * claudeUsageAlsModMessung, claudeUsageFaellig). Beispielausgabe nach Beleg Koordinator 14.12.2026.
 * Aufruf (nach Build von core): node packages/core/tests/cli-kontingent-claude-usage-p29-t20.test.mjs
 */
import assert from 'node:assert/strict';
const K = await import(new URL('../dist/services/cli-kontingent.js', import.meta.url).href);
let checks = 0;
const ok = (v, label, ist) => { assert.ok(v, 'P29-T20 ' + label + ' | ist=' + JSON.stringify(ist)); checks++; };
const JETZT = Date.parse('2026-12-14T13:40:00.000Z');
const AUSGABE = [
  'You are currently using your subscription to power your Claude Code usage',
  '',
  'Current week (all models): 43% used · day 3 of 7 · resets Dec 19, 5am (UTC)',
  'Current week (Fable): 0% used · resets Dec 19, 5am (UTC)',
].join('\n');

// A Befehl: fest, eigenes cwd, raeumt nur den festen Sitzungsordner auf, Exit-Code bleibt.
const b = K.baueClaudeKontingentBefehl();
ok(b[0] === 'sh' && b[1] === '-c' && b.length === 3, 'A Befehl ist sh -c mit festem Text', b);
ok(b[2].includes('cd /tmp/synapse-usage') && b[2].includes('claude -p /usage'), 'A eigenes Arbeitsverzeichnis und /usage', b[2]);
ok(b[2].includes('rm -rf /root/.claude/projects/-tmp-synapse-usage') && /rc=\$\?;.*exit \$rc$/.test(b[2]), 'A nur fester Sitzungsordner geloescht, Exit-Code bleibt', b[2]);

// B Reset: UTC, am/pm, Minuten, Jahreswechsel, unlesbar.
ok(K.claudeResetZuMs('Dec 19, 5am', JETZT) === Date.parse('2026-12-19T05:00:00.000Z'), 'B Dec 19, 5am UTC', K.claudeResetZuMs('Dec 19, 5am', JETZT));
ok(K.claudeResetZuMs('Dec 19, 5:30pm', JETZT) === Date.parse('2026-12-19T17:30:00.000Z'), 'B 5:30pm');
ok(K.claudeResetZuMs('Dec 19, 12am', JETZT) === Date.parse('2026-12-19T00:00:00.000Z'), 'B 12am = 0 Uhr');
ok(K.claudeResetZuMs('Jan 2, 5am', JETZT) === Date.parse('2027-01-02T05:00:00.000Z'), 'B Jahreswechsel');
ok(K.claudeResetZuMs('irgendwann', JETZT) === null && K.claudeResetZuMs('Foo 3, 5am', JETZT) === null, 'B unlesbar -> null');

// C Parser mit der belegten Ausgabe.
const e = K.parseClaudeKontingent(AUSGABE, JETZT, { exitCode: 0, dauerMs: 900 });
ok(e.status === 'gemessen' && e.quelle === 'usage_befehl' && e.plan === 'abo', 'C gemessen, Quelle, Abo', e);
ok(e.fenster[0].label === 'Woche' && e.fenster[0].prozent === 43 && e.fenster[0].reset_am === '2026-12-19T05:00:00.000Z' && e.fenster[0].fenster_minuten === 10080, 'C Woche 43 % mit Reset', e.fenster[0]);
ok(e.fenster[1]?.label === 'Woche (Fable)' && e.fenster[1].prozent === 0, 'C Fable-Zeile als zweites Fenster', e.fenster[1]);
ok(e.gemessen_am === new Date(JETZT).toISOString() && e.tag_geliefert === false, 'C Messzeit = jetzt');
ok(!JSON.stringify(e).includes('subscription'), 'C kein Rohtext in der Antwort', e);

// D kaputte Ausgaben: nie eine Zahl.
const leerG = (s, meta) => K.parseClaudeKontingent(s, JETZT, meta);
ok(leerG('', {}).grund === 'keine_ausgabe' && leerG('', { exitCode: 1 }).grund === 'lesen_fehlgeschlagen', 'D leer', leerG('', {}));
ok(leerG('', { fehler: 'exec_fehlgeschlagen' }).status === 'unbekannt', 'D exec-Fehler');
ok(leerG('Current week (all models): 43% used', {}).grund === 'kein_fenster', 'D ohne Reset/(UTC) kein Fenster');
ok(leerG('Current week (all models): 143% used · resets Dec 19, 5am (UTC)', {}).grund === 'kein_fenster', 'D Prozent > 100 verworfen');
ok(leerG('x'.repeat(17 * 1024), {}).grund === 'ausgabe_zu_gross', 'D zu gross');
ok(leerG('Current week (Fable): 5% used · resets Dec 19, 5am (UTC)', {}).grund === 'kein_fenster', 'D nur Modellzeile ohne all models -> keine Zahl');
const weit = leerG('Current week (all models): 10% used · resets Mar 1, 5am (UTC)', {});
ok(weit.status === 'gemessen' && weit.fenster[0].reset_am === null, 'D Reset weiter als 1 Woche -> ohne Reset', weit.fenster[0]);

// E Umformung fuer die Ablage (Form der Mod-Messung).
const m = K.claudeUsageAlsModMessung(e);
ok(m && m.gemessen_ms === JETZT && m.fenster.length === 1 && m.fenster[0].kind === 'seven_day' && m.fenster[0].prozent === 43, 'E Woche als seven_day', m);
ok(K.claudeUsageAlsModMessung(leerG('', {})) === null, 'E ohne Messung nichts zu speichern');

// F Taktregel (User-Vorgabe): aus, immer, aktiver_agent, Abstand ab Messung ODER Versuch (F1 ahorn).
const f = (x) => K.claudeUsageFaellig({ bedingung: 'aktiver_agent', abstandMin: 15, aktivMin: 15, letzteMessungMs: null, letzteAktivitaetMs: JETZT - 60_000, jetzt: JETZT, ...x });
ok(f({}) === true, 'F aktiver Agent, keine Messung -> faellig');
ok(f({ bedingung: 'aus' }) === false, 'F aus -> nie');
ok(f({ letzteAktivitaetMs: null }) === false && f({ letzteAktivitaetMs: JETZT - 16 * 60_000 }) === false, 'F Synapse nicht aktiv -> keine Abfrage');
ok(f({ bedingung: 'immer', letzteAktivitaetMs: null }) === true, 'F immer -> auch ohne Aktivitaet');
ok(f({ letzteMessungMs: JETZT - 10 * 60_000 }) === false && f({ letzteMessungMs: JETZT - 15 * 60_000 }) === true, 'F Abstand 15 min ab Messung');
ok(f({ letzterVersuchMs: JETZT - 60_000 }) === false, 'F1 Fehlschlag vor 1 min sperrt (Backoff ab Versuch)');
ok(f({ letzteMessungMs: JETZT - 60 * 60_000, letzterVersuchMs: JETZT - 20 * 60_000 }) === true, 'F1 nach Abstand wieder faellig');

console.log('TEST_GRUEN P29-T20 core checks=' + checks);
