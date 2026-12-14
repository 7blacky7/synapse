/**
 * P29-T20 (Plan 39059, Auflage ahorn): Ablauf der /usage-Abfrage in rest-api cli-kontingent-probe.ts ohne Docker und ohne Speichern in PG.
 * Herkunft: fuehreClaudeUsageAus (eine Abfrage fuer alle, Speichern ueber uebergebene Funktion), ermittleKontingent (Klick 'neu' fragt immer ab,
 * sonst nur gespeicherter Wert). Die Taktfunktion selbst liest PG (Schalter, Werte, Lage) und ist Teil der Live-Abnahme.
 * Aufruf (nach Build von core und rest-api): node packages/rest-api/tests/cli-kontingent-claude-usage-takt-p29-t20.test.mjs
 */
import assert from 'node:assert/strict';
const P = await import(new URL('../dist/services/agent-runtime/cli-kontingent-probe.js', import.meta.url).href);
let checks = 0;
const ok = (v, label, ist) => { assert.ok(v, 'P29-T20 ' + label + ' | ist=' + JSON.stringify(ist)); checks++; };
const AUSGABE = 'You are currently using your subscription\nCurrent week (all models): 43% used · day 3 of 7 · resets Dec 19, 5am (UTC)\n';
const fake = (stdout, verz = 0) => { const aufrufe = []; return { aufrufe, execCapture: async (name, cmd, env, t) => { aufrufe.push({ name, cmd, env, t }); if (verz) await new Promise(r => setTimeout(r, verz)); return { exitCode: 0, stdout }; } }; };

// A eine Abfrage, Befehl fest, Zeitlimit 15 s, Speichern in Mod-Form
P.leereClaudeUsageStand(); P.leereKontingentCache();
let z = fake(AUSGABE, 20); const gespeichert = [];
const [a1, a2] = await Promise.all([P.fuehreClaudeUsageAus(z, async (m) => gespeichert.push(m)), P.fuehreClaudeUsageAus(z, async (m) => gespeichert.push(m))]);
ok(z.aufrufe.length === 1 && a1 === a2, 'A gleichzeitige Ausloeser teilen eine Abfrage', z.aufrufe.length);
ok(z.aufrufe[0].cmd[0] === 'sh' && z.aufrufe[0].cmd[2].includes('claude -p /usage') && z.aufrufe[0].t === 15000 && z.aufrufe[0].env.length === 0, 'A fester Befehl, 15 s, leere Env-Liste', z.aufrufe[0]);
ok(a1.status === 'gemessen' && gespeichert.length === 1 && gespeichert[0].fenster[0].kind === 'seven_day' && gespeichert[0].fenster[0].prozent === 43, 'A Messung gespeichert (seven_day 43)', gespeichert);

// B Fehlschlag: nichts gespeichert, kein Wurf
z = { execCapture: async () => { throw new Error('container weg'); } }; gespeichert.length = 0;
const b = await P.fuehreClaudeUsageAus(z, async (m) => gespeichert.push(m));
ok(b.status === 'unbekannt' && gespeichert.length === 0, 'B exec-Fehler: unbekannt, nichts gespeichert', b);

// C ermittleKontingent: ohne Klick keine Abfrage, nur gespeicherter Wert; mit Klick Abfrage
const gespeicherterWert = { status: 'gemessen', quelle: 'mod', grund: null, plan: null, gemessen_am: '2026-12-14T13:00:00.000Z', fenster: [], tag_geliefert: false, erreicht_text: null };
P.leereKontingentCache();
z = fake(AUSGABE);
const codexFake = { execCapture: async (name, cmd, env, t) => (cmd[2] && cmd[2].includes('claude -p /usage') ? z.execCapture(name, cmd, env, t) : { exitCode: 0, stdout: '{}' }) };
let r = await P.ermittleKontingent({ schalter: { aktiv: true, quelle: 'test' }, containerLaeuft: true, zugriff: codexFake, leseClaude: async () => gespeicherterWert });
ok(z.aufrufe.length === 0 && r.claude.quelle === 'mod', 'C ohne Klick: keine /usage-Abfrage, gespeicherter Wert', r.claude);
r = await P.ermittleKontingent({ schalter: { aktiv: true, quelle: 'test' }, containerLaeuft: true, zugriff: codexFake, neu: true, leseClaude: async () => gespeicherterWert });
ok(z.aufrufe.length === 1, 'C Klick (neu): /usage wird abgefragt', z.aufrufe.length);
r = await P.ermittleKontingent({ schalter: { aktiv: false, quelle: 'test' }, containerLaeuft: true, zugriff: codexFake, neu: true, leseClaude: async () => gespeicherterWert });
ok(z.aufrufe.length === 1 && r.status === 'funktion_aus', 'C Schalter AUS: keine Abfrage, auch nicht per Klick', r);

// D Taktschritt ohne Zugriff -> aus (ohne PG-Zugriff pruefbar)
ok((await P.fuehreClaudeUsageTaktAus(null)) === 'aus', 'D ohne Zugriff: aus');

console.log('TEST_GRUEN P29-T20 rest-api checks=' + checks);
