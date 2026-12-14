/**
 * P29-T24 (Plan 39064): agy-Abfrage in rest-api cli-kontingent-probe.ts mit Fake-execCapture, ohne Docker und ohne PG.
 * Herkunft: fuehreAgyUsageAus (eine Abfrage fuer alle, Stand im Speicher), ermittleKontingent (Klick 'neu' fragt ab, sonst gespeicherter Stand),
 * fuehreAgyUsageTaktAus ohne Zugriff. Aufruf nach Build: node packages/rest-api/tests/cli-kontingent-agy-usage-p29-t24.test.mjs
 */
import assert from 'node:assert/strict';
const P = await import(new URL('../dist/services/agent-runtime/cli-kontingent-probe.js', import.meta.url).href);
let checks = 0;
const ok = (v, label, ist) => { assert.ok(v, 'P29-T24 ' + label + ' | ist=' + JSON.stringify(ist)); checks++; };
const AUSGABE = 'Gemini Models\tWeekly Limit Remaining\t80%\t\nClaude and GPT models\tFive Hour Limit Remaining\t90%\t\n';
const istAgy = (cmd) => cmd[0] === '/bin/sh' && String(cmd[2]).includes('agy usage');
const fake = (verz = 0) => { const agy = []; return { agy, async execCapture(name, cmd, env, t) {
  if (istAgy(cmd)) { agy.push({ name, cmd, env, t }); if (verz) await new Promise((r) => setTimeout(r, verz)); return { exitCode: 0, stdout: AUSGABE }; }
  return { exitCode: 0, stdout: '{}' }; } }; };

// A eine Abfrage fuer gleichzeitige Ausloeser, 15 s, Stand gespeichert
P.leereAgyUsageStand(); P.leereKontingentCache();
let z = fake(20);
const [a, b] = await Promise.all([P.fuehreAgyUsageAus(z), P.fuehreAgyUsageAus(z)]);
ok(z.agy.length === 1 && a === b && z.agy[0].t === 15000 && z.agy[0].env.length === 0, 'A eine Abfrage, 15 s, leere Env-Liste', z.agy.length);
ok(P.leseAgyStand()?.status === 'gemessen' && P.leseAgyStand().fenster.find((f) => f.label === 'Woche (Gemini)').prozent === 20, 'A Stand: Gemini Woche 20 % verbraucht', P.leseAgyStand());

// B Fehlschlag ueberschreibt den gespeicherten Stand nicht
await P.fuehreAgyUsageAus({ execCapture: async () => { throw new Error('weg'); } });
ok(P.leseAgyStand()?.status === 'gemessen', 'B Fehlschlag laesst den letzten guten Stand stehen');

// C ermittleKontingent: ohne Klick keine agy-Abfrage, gespeicherter Stand; mit Klick Abfrage; Schalter AUS nichts
P.leereAgyUsageStand(); P.leereKontingentCache();
z = fake();
const lies = (extra) => P.ermittleKontingent({ schalter: { aktiv: true, quelle: 'test' }, containerLaeuft: true, zugriff: z, ...extra });
let r = await lies({});
ok(z.agy.length === 0 && r.agy.grund === 'vom_anbieter_nicht_geliefert', 'C ohne Klick und ohne Stand: keine Abfrage, nicht geliefert', r.agy);
r = await lies({ neu: true });
ok(z.agy.length === 1 && r.agy.status === 'gemessen', 'C Klick: agy abgefragt und angezeigt', r.agy);
r = await lies({});
ok(z.agy.length === 1 && r.agy.status === 'gemessen', 'C danach ohne Klick: gespeicherter Stand, keine neue Abfrage', z.agy.length);
r = await lies({ schalter: { aktiv: false, quelle: 'test' }, neu: true });
ok(z.agy.length === 1 && r.status === 'funktion_aus', 'C Schalter AUS: keine Abfrage');

// E Hinweis 2 ahorn: alter Stand erscheint als veraltet (24 h)
ok(P.leseAgyStand(Date.now() + 25 * 3600_000)?.status === 'veraltet', 'E Stand nach 25 h veraltet', P.leseAgyStand(Date.now() + 25 * 3600_000)?.status);
ok(P.leseAgyStand()?.status === 'gemessen', 'E frischer Stand gemessen');

// D Takt ohne Zugriff
ok((await P.fuehreAgyUsageTaktAus(null)) === 'aus', 'D ohne Zugriff aus');

console.log('TEST_GRUEN P29-T24 rest-api checks=' + checks);
