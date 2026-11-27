// P22-T328: doppelte Zustellung nach Wake-Timeout (koordinator-opus/nsl-leitbridge, inbox:2046-2048, 09.11.2026) - reine Teile.
//   pnpm --filter @synapse/core build && node packages/core/tests/zustellung-verlauf-beleg-p22-t328.test.mjs
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const imp = p => import(pathToFileURL(path.join(root, p)).href);
const Z = await imp('packages/core/dist/services/hauptagent-zustellung.js');
const S = await imp('packages/core/dist/services/agent-profil-schalter.js');
let fail = 0;
const check = (ok, msg, extra) => { console.log((ok ? 'OK   ' : 'FAIL ') + msg); if (!ok) { fail++; if (extra !== undefined) console.log('     ', JSON.stringify(extra)); } };

check(Z.ZUSTELLUNG_VERLAUF_BELEG_FUNKTION === 'zustellung_verlauf_beleg', 'Schaltername');
check(S.PROFIL_PRODUKT_FUNKTIONEN.includes('zustellung_verlauf_beleg') && S.NUR_AUSDRUECKLICH.includes('zustellung_verlauf_beleg')
  && S.NICHT_FREIGEGEBEN.includes('zustellung_verlauf_beleg') && !S.STANDARD_EIN.includes('zustellung_verlauf_beleg'), 'Schalter: Katalog, nur ausdruecklich, Std AUS');
check(Z.zustellKennung({ weg: 'inbox', message_id: 2046 }) === 'ID: inbox:2046', 'Kennung inbox (Zahl)');
check(Z.zustellKennung({ weg: 'channel', message_id: '37752' }) === 'ID: channel:37752', 'Kennung channel (Text)');
check(Z.zustellKennung({ weg: 'chat', message_id: 7 }) === 'ID: chat:7', 'Kennung chat');
check(Z.zustellKennung({ weg: 'event', message_id: 1 }) === null, 'event ohne Kennung -> kein Beleg, normale Zustellung');
check(Z.zustellKennung({ weg: 'inbox', message_id: 'x1' }) === null && Z.zustellKennung({ weg: 'inbox', message_id: null }) === null, 'ungueltige ID -> null');
// Der echte Turn-Text aus hauptagent_verlauf 324851 enthaelt die Kennzeile mit Zeilenende (Praefixschutz inbox:2046 vs inbox:20461).
const text = '[Synapse-Nachricht]\nWeg: Inbox\nVon: user, Projekt nsl-leitbridge\nAn: koordinator-opus\nID: inbox:2046\nZeit: 2026-11-09T14:39:46.321Z\n';
check(text.includes(Z.zustellKennung({ weg: 'inbox', message_id: 2046 }) + '\n'), 'Kennzeile im echten Turn-Text');
check(!text.includes(Z.zustellKennung({ weg: 'inbox', message_id: 204 }) + '\n'), 'kein Praefix-Treffer (inbox:204)');

console.log(fail ? `FEHLER: ${fail}` : 'OK zustellung-verlauf-beleg-p22-t328');
process.exit(fail ? 1 : 0);
