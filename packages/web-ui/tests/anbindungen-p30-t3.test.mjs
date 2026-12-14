/**
 * P30-T3: Anzeige-Logik der Seite Anbindungen und Benennungsvorgabe (User 11.12.2026: nichts mit „Agent“ auf der Seite).
 *   node packages/web-ui/tests/anbindungen-p30-t3.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const lies = (p) => readFileSync(join(repo, p), 'utf8');
const L = await import(pathToFileURL(join(repo, 'packages/web-ui/src/views/anbindungen/anbindungen-logik.ts')).href);
let n = 0;
const ok = (wert, label, info) => { n++; if (!wert) console.error('DEBUG ' + label + ' | tatsaechlich: ' + JSON.stringify(info)); assert.ok(wert, label); };

ok(L.dauerText(null) === '–' && L.dauerText(90) === '1 Min' && L.dauerText(4320) === '1 Std 12 Min' && L.dauerText(273600) === '3 T 4 Std', 'P30-T3 dauerText');
ok(L.speicherText(null, null) === '–' && L.speicherText(1610612736, 8589934592) === '1,5 / 8 GB' && L.speicherAnteil(1, null) === null, 'P30-T3 speicher: fehlende Werte bleiben fehlend');
ok(L.usdText(null) === '–' && L.usdText(0) === '0 $' && L.usdText(0.4) === '0,40 $', 'P30-T3 usdText', [L.usdText(0), L.usdText(0.4)]);
const c = (x) => ({ art: 'cli', ort: 'server', rechner: 'server', status: 'running', clis: [], aktionen: [], ...x });
const z = L.kennzahlen([c({}), c({ status: 'not_created' }), c({ art: 'api' }), c({ ort: 'knoten', rechner: 'k1', status: 'stopped' })],
  [{ art: 'api', anmeldung: 'authenticated' }, { art: 'api', anmeldung: 'not_authenticated' }, { art: 'cli', anmeldung: 'authenticated' }]);
ok(z.container === 3 && z.laufen === 2 && z.rechner === 2 && z.apis === 1, 'P30-T3 kennzahlen: nicht eingerichtete Container zaehlen nicht', z);
// P29-T22: gruppiereKarten (und damit kennzahlen) darf an fehlenden Feldern clis/aktionen (aeltere Antwort, knappe Testdaten) nicht scheitern.
const ohneClis = { art: 'cli', ort: 'server', rechner: 'server', status: 'running', name: 'x', container_name: 'synapse-runtime-cli' };
ok(L.gruppiereKarten([ohneClis, { ...ohneClis, name: 'y' }]).length === 1 && L.gruppiereKarten([{ ...ohneClis, container_name: undefined }, { ...ohneClis, container_name: undefined }]).length === 2, 'P29-T22 gruppiereKarten ohne clis/aktionen wirft nicht (gleicher Container: eine Karte)');
ok(L.anbieterKosten({ modelle: [{ modell: 'a' }] }, { gesamt: { usd: 3 }, je_modell: [{ modell: 'a', usd: 1 }, { modell: 'b', usd: 2 }] }) === 1
  && L.anbieterKosten({ modelle: [] }, null) === null, 'P30-T3 anbieterKosten');
ok(L.chipAn({ frei: true, eintrag: false }, false) === false && L.chipAn({ frei: true, eintrag: false }, true) === true, 'P30-T3 chipAn: ohne Schalter zeigt der Chip den gespeicherten Eintrag');

const view = lies('packages/web-ui/src/views/anbindungen/AnbindungenView.tsx');
const sichtbar = view.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^import .*$/gm, '').replace(/AgentRuntimeControl|c\.agenten|\/api\/main-agent[^'"]*/g, '');
ok(!/agent/i.test(sichtbar), 'P30-T3 Benennung: kein sichtbarer Text mit „Agent“ auf der Seite', sichtbar.match(/.{0,40}agent.{0,40}/i)?.[0]);
ok(view.includes('+ Container hinzufügen') && view.includes('+ API hinzufügen') && view.includes('title="Anbindungen"'), 'P30-T3 Namen und Knoepfe');
ok(lies('packages/web-ui/src/components/workspace/SynapseWorkspace.tsx').includes('{anbindungenSeite && <button'), 'P30-T3 Sidebar-Eintrag nur mit Schalter');
console.log('P30-T3 Web-UI: ' + n + ' Pruefungen bestanden');
