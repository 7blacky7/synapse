/**
 * P29-T17 (Plan C): Logik der Kontingent-Anzeige je CLI (Logik per strip-types, Einbau per Quelltext). Die Browserabnahme (hell/dunkel, echte Daten)
 * macht ein Agent im KI-Browser nach dem Deploy mit eingeschaltetem Schalter cli_kontingent_anzeige.
 *   node --experimental-strip-types packages/web-ui/tests/kontingent-logik-p29-t17.test.mjs
 * Herkunft: Muster cli-terminal-p29-t15.test.mjs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const pfad = (rel) => join(repo, 'packages/web-ui/src/views/anbindungen', rel);
const L = await import(pathToFileURL(pfad('kontingent-logik.ts')).href);

const JETZT = Date.parse('2026-12-14T12:19:55.058Z'); // 3 h nach der Messung
const nv = (grund) => ({ status: 'nicht_verfuegbar', quelle: null, grund, plan: null, gemessen_am: null, fenster: [], tag_geliefert: null, erreicht_text: null });
const fenster = (extra = {}) => ({ label: 'Woche', fenster_minuten: 10080, prozent: 22, reset_am: '2026-12-19T04:24:47.000Z', abgelaufen: false, ...extra });
const eintrag = (extra = {}) => ({ status: 'gemessen', quelle: 'sitzungsdatei', grund: null, plan: 'pro', gemessen_am: '2026-12-14T09:19:55.058Z', fenster: [fenster()], tag_geliefert: false, erreicht_text: null, ...extra });
const antwort = (codex, extra = {}) => ({ schalter: { an: true, quelle: 'produkt-schalter' }, status: 'aktiv', geprueft_am: '2026-12-14T12:19:00.000Z', claude: nv('nur_ueber_mod_in_laufender_sitzung'), codex, agy: nv('vom_anbieter_nicht_geliefert'), ...extra });

// Nichts zeigen: Schalter AUS, Feld fehlt (alter Server), kein Eintrag fuer die CLI
assert.equal(L.kontingentAnsicht(undefined, 'codex', JETZT), null);
assert.equal(L.kontingentAnsicht(null, 'codex', JETZT), null);
assert.equal(L.kontingentAnsicht({ schalter: { an: false, quelle: null }, status: 'funktion_aus' }, 'codex', JETZT), null);
assert.equal(L.kontingentAnsicht({ schalter: { an: true, quelle: null }, status: 'aktiv', codex: eintrag() }, 'agy', JETZT), null);

// Codex Pro: ein Fenster, Tag nicht geliefert, Quelle + Alter immer dabei
const a = L.kontingentAnsicht(antwort(eintrag()), 'codex', JETZT);
assert.equal(a.status, 'gemessen');
assert.equal(a.ton, 'ok');
assert.equal(a.fenster.length, 1);
assert.equal(a.fenster[0].label, 'Woche');
assert.equal(a.fenster[0].prozent, 22);
assert.equal(a.fenster[0].prozentText, '22 %');
assert.equal(a.fenster[0].ton, 'ok');
assert.ok(a.fenster[0].resetText.startsWith('Reset '));
assert.equal(a.fenster[0].ariaText, 'Woche: 22 % verbraucht');
assert.equal(a.tagText, 'Tag: vom Anbieter nicht geliefert');
assert.equal(a.hinweis, null);
assert.equal(a.meta, 'Codex Pro · Stand vor 3 h (letzter Lauf)');

// Zahlenformat (Komma) und Toene: ab 80 % Warn, ab 95 % Fehler
assert.equal(L.kontingentAnsicht(antwort(eintrag({ fenster: [fenster({ prozent: 79.9 })] })), 'codex', JETZT).fenster[0].prozentText, '79,9 %');
assert.deepEqual([79.9, 80, 94.9, 95, 100].map((p) => L.fensterTon({ prozent: p, abgelaufen: false })), ['ok', 'warn', 'warn', 'fehler', 'fehler']);
assert.equal(L.fensterTon({ prozent: 99, abgelaufen: true }), 'leer');
assert.equal(L.kontingentAnsicht(antwort(eintrag({ fenster: [fenster({ prozent: 85 })] })), 'codex', JETZT).ton, 'warn');
assert.equal(L.kontingentAnsicht(antwort(eintrag({ fenster: [fenster({ prozent: 96 })] })), 'codex', JETZT).ton, 'fehler');

// zwei Fenster: der schlimmste Ton bestimmt die Zeile; Tag geliefert = kein Hinweis
const zwei = L.kontingentAnsicht(antwort(eintrag({ tag_geliefert: true, fenster: [fenster({ label: '5 h', fenster_minuten: 300, prozent: 91 }), fenster()] })), 'codex', JETZT);
assert.equal(zwei.fenster.length, 2);
assert.equal(zwei.ton, 'warn');
assert.equal(zwei.tagText, null);

// veraltet / abgelaufen / erreicht
const alt = L.kontingentAnsicht(antwort(eintrag({ status: 'veraltet' })), 'codex', JETZT);
assert.equal(alt.status, 'veraltet');
assert.equal(alt.ton, 'warn');
assert.ok(alt.meta.includes(' · veraltet'));
const vorbei = L.kontingentAnsicht(antwort(eintrag({ status: 'veraltet', fenster: [fenster({ abgelaufen: true })] })), 'codex', JETZT);
assert.equal(vorbei.fenster[0].ton, 'leer');
assert.equal(vorbei.fenster[0].resetText, 'inzwischen zurückgesetzt');
assert.ok(L.kontingentAnsicht(antwort(eintrag({ erreicht_text: 'usage_limit_reached' })), 'codex', JETZT).meta.endsWith(' · usage_limit_reached'));

// Claude/agy: nie eine Zahl, Klartext
const cl = L.kontingentAnsicht(antwort(eintrag()), 'claude', JETZT);
assert.deepEqual([cl.status, cl.ton, cl.fenster.length, cl.meta], ['nicht_verfuegbar', 'leer', 0, '']);
assert.equal(cl.hinweis, 'Nur in einer laufenden Claude-Sitzung lesbar, hier nicht verfügbar');
// P29-T20 (Plan 39055): Server-Grund der Mod-Messung wird benannt statt nur 'Nicht verfügbar'.
const ohneMessung = L.kontingentAnsicht(antwort(eintrag(), { claude: nv('noch_keine_messung_der_mod') }), 'claude', JETZT);
assert.equal(ohneMessung.hinweis, 'Noch keine Meldung aus der Claude-Sitzung (Mod in dieser Sitzung nicht aktiv oder noch keine Antwort)');
assert.notEqual(ohneMessung.hinweis, 'Nicht verfügbar');
assert.equal(L.kontingentAnsicht(antwort(eintrag()), 'agy', JETZT).hinweis, 'Vom Anbieter nicht geliefert');

// unbekannt: Grund als Klartext, unbekannter Grund = 'Stand unbekannt'
const unb = (grund) => L.kontingentAnsicht(antwort({ ...nv(grund), status: 'unbekannt', quelle: 'sitzungsdatei' }), 'codex', JETZT);
assert.equal(unb('noch_kein_lauf').hinweis, 'Noch kein Lauf, Stand unbekannt');
assert.equal(unb('container_laeuft_nicht').hinweis, 'Der Container läuft nicht');
assert.equal(unb('lesen_fehlgeschlagen').hinweis, 'Stand konnte nicht gelesen werden');
assert.equal(unb('messzeit_fehlt').hinweis, 'Stand unbekannt (Messzeit fehlt)');
assert.equal(unb('irgendwas_neues').hinweis, 'Stand unbekannt');
assert.equal(unb(null).hinweis, 'Stand unbekannt');
assert.equal(unb('noch_kein_lauf').fenster.length, 0);

// alterText / resetKurz
const T = Date.parse('2026-12-14T09:19:55.058Z');
assert.deepEqual([T + 30_000, T + 5 * 60_000, T + 3 * 3600_000, T + 47 * 3600_000, T + 49 * 3600_000].map((j) => L.alterText('2026-12-14T09:19:55.058Z', j)),
  ['gerade eben', 'vor 5 min', 'vor 3 h', 'vor 47 h', 'vor 2 Tagen']);
assert.equal(L.alterText(null, T), 'unbekannt');
assert.equal(L.alterText('kein datum', T), 'unbekannt');
assert.match(L.resetKurz('2026-12-15T04:24:47.000Z', T), /\d{2}:\d{2}/, 'nah: Wochentag + Uhrzeit');
assert.match(L.resetKurz('2027-02-15T04:24:47.000Z', T), /\d{2}\.\d{2}\./, 'fern: Datum + Uhrzeit');
assert.equal(L.resetKurz('nonsense', T), 'nonsense');
// P29-T23 Politur: 'heute'/'morgen' statt Wochentag; lokale Zeiten aufgebaut, daher unabhaengig von der Zeitzone des Testrechners
const lokal = (tag, h, m) => new Date(2026, 11, tag, h, m).getTime();
const jetztLokal = lokal(14, 16, 5);
assert.equal(L.resetKurz(new Date(lokal(14, 20, 51)).toISOString(), jetztLokal), 'heute 20:51');
assert.equal(L.resetKurz(new Date(lokal(15, 5, 44)).toISOString(), jetztLokal), 'morgen 05:44');
const spaeter = L.resetKurz(new Date(lokal(17, 5, 44)).toISOString(), jetztLokal);
assert.ok(spaeter.includes('05:44') && !/heute|morgen/.test(spaeter), 'ab dem uebernaechsten Tag Wochentag + Uhrzeit: ' + spaeter);
assert.equal(typeof L.zeitzoneText(), 'string');

// Debug-Zeile
assert.equal(L.kontingentDebugText(undefined), null);
assert.equal(L.kontingentDebugText({ schalter: { an: false, quelle: 'standard' }, status: 'funktion_aus' }), 'Debug: Schalter cli_kontingent_anzeige AUS (standard).');
const dbg = L.kontingentDebugText(antwort(eintrag({ debug: { ausgabe_bytes: 123, exit_code: 0, dauer_ms: 45, fehler: null } })));
assert.ok(dbg.includes('Schalter cli_kontingent_anzeige AN (produkt-schalter)'));
assert.ok(dbg.includes('Codex gemessen'));
assert.ok(dbg.includes('123 B, 45 ms'));
assert.ok(dbg.includes('geprüft'));
assert.ok(L.kontingentDebugText(antwort({ ...nv('noch_kein_lauf'), status: 'unbekannt' })).includes('Codex unbekannt (noch_kein_lauf)'));

// Einbau (Quelltext): nur gemeinsamer Container, drei Stellen, Vertrag, nur Theme-Variablen
const dialog = fs.readFileSync(pfad('ContainerDialog.tsx'), 'utf8');
assert.ok(dialog.includes("import { KontingentZeile } from './KontingentZeile';"));
assert.ok(dialog.includes("g.name === CLI_CONTAINER_NAME && (s.runtime === 'claude' || s.runtime === 'codex')"), 'nur gemeinsamer Container, nur Claude/Codex-Zeile');
assert.ok(dialog.includes("<KontingentZeile k={cli.antwort?.kontingent} runtime={s.runtime} debug={s.runtime === 'codex'} />"));
assert.ok(dialog.includes('<KontingentZeile k={cli.antwort.kontingent} runtime="agy" />'));
const zeileTsx = fs.readFileSync(pfad('KontingentZeile.tsx'), 'utf8');
for (const teil of ['role="progressbar"', 'aria-valuenow={f.prozent}', 'aria-label={f.ariaText}', 'data-kontingent={runtime}', 'data-kontingent-status={a.status}']) assert.ok(zeileTsx.includes(teil), teil);
assert.ok(fs.readFileSync(pfad('cli-container-logik.ts'), 'utf8').includes('kontingent?: KontingentAntwort;'));
const css = fs.readFileSync(pfad('container-dialog.css'), 'utf8');
const block = css.slice(css.indexOf('/* P29-T17: Kontingent je CLI'));
assert.ok(block.length > 100 && block.includes('var(--accent)') && block.includes('var(--warning)') && block.includes('var(--danger)'));
assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), 'nur Theme-Variablen, keine festen Farben');
assert.ok(!/animation|transition/.test(block), 'ruhige Zeile ohne Bewegung');
assert.ok(block.includes('@media (max-width:560px)'));

console.log('kontingent-logik-p29-t17: gruen.');
