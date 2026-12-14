/**
 * P29-T17 Teil D3: Route /kontingent der Wrapper-Bruecke (echter Unix-Socket, Fake-Dienste, kein Docker, keine Datenbank, kein LLM). Lauf erst in der Testphase.
 * Setzt voraus: core und agents gebaut (core exportiert normalisiereModKontingent, Teil D1).
 *   A GET: fremde Sitzung 409; vor der Laufbindung nicht aktiv; mit Lauf und Freigabe aktiv + generation; Freigabe AUS -> nicht aktiv
 *   B POST: gueltig -> gekuerzte Zahlen an meldeKontingent (fremde Schluessel und spend_limit weg), Lauf und Sitzung aus der Bindung
 *   C POST abgewiesen: alte Generation / falsche Sitzung 409, kaputtes JSON und ungueltige Messung 400, zu gross 413, Freigabe AUS angenommen:false - jeweils OHNE Meldung
 *   D Fehler des Dienstes -> 503 ohne Absturz; ohne kontingent-Dienste ist die Route AUS; die Cache-Route und unbekannte Routen sind unveraendert
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request } from 'node:http';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const B = await import(pathToFileURL(join(root, 'packages/agents/dist/cache-waechter-mod-bruecke.js')).href);
const dir = await mkdtemp(join(tmpdir(), 'p29-t17-bruecke-'));
let checks = 0;
const ok = (v, label, ist = v) => { assert.ok(v, 'P29-T17 D3 ' + label + ' | erwartet=true | ist=' + JSON.stringify(ist)); checks++; };
const http = (socket, method, path, body, roh) => new Promise((res, rej) => {
  const req = request({ socketPath: socket, method, path, headers: { 'content-type': 'application/json' } }, (r) => {
    let text = ''; r.setEncoding('utf8'); r.on('data', (s) => { text += s; }); r.on('end', () => res({ status: r.statusCode, body: text ? JSON.parse(text) : null }));
  });
  req.on('error', rej); req.end(roh ?? (body ? JSON.stringify(body) : undefined));
});

const SID = '12345678-1234-4234-8234-123456789001';
const LAUF = '12345678-1234-4234-8234-123456789002';
const jetzt = Date.now();
const messung = { gemessen_ms: jetzt - 5000, fenster: [
  { kind: 'five_hour', prozent: 7.04, reset_am: new Date(jetzt + 2 * 3_600_000).toISOString(), token: 'sk-geheim', konto: 'acc-1' },
  { kind: 'spend_limit', prozent: 55, reset_am: null },
  { kind: 'seven_day', prozent: 22, reset_am: new Date(jetzt + 5 * 86_400_000).toISOString() },
], konto: 'acc-1', token: 'sk-geheim' };
const bruecken = [];
try {
  let bindung = { sitzung: SID, lauf_id: null, ab_ms: 100 };
  let frei = true; let wirf = false;
  const meldungen = [];
  const socket = join(dir, 'k.sock');
  const b = await B.starteCacheModBruecke(socket, {
    bindung: () => bindung, freigabe: async () => ({ aktiv: true }), melden: async () => ({ success: true, angenommen: true }),
    kontingentFreigabe: async () => ({ aktiv: frei }),
    meldeKontingent: async (m) => { if (wirf) throw new Error('api weg'); meldungen.push(m); return { success: true, angenommen: true, grund: null }; },
    log: () => {},
  });
  bruecken.push(b);

  // A
  ok((await http(socket, 'GET', '/kontingent?sitzung=fremd')).status === 409, 'A fremde Sitzung abgewiesen');
  let a = await http(socket, 'GET', '/kontingent?sitzung=' + SID);
  ok(a.status === 200 && a.body.aktiv === false && a.body.generation === null && a.body.grund === 'kontingent_laufbindung_fehlt', 'A vor der Laufbindung nicht aktiv', a);
  bindung = { sitzung: SID, lauf_id: LAUF, ab_ms: 100 };
  a = await http(socket, 'GET', '/kontingent?sitzung=' + SID);
  ok(a.body.aktiv === true && a.body.generation === LAUF, 'A mit Lauf und Freigabe aktiv, generation = Lauf', a);
  frei = false;
  a = await http(socket, 'GET', '/kontingent?sitzung=' + SID);
  ok(a.body.aktiv === false && a.body.generation === LAUF, 'A Freigabe AUS: nicht aktiv', a);
  frei = true;

  // B
  const post = { sitzung: SID, generation: LAUF, messung };
  const r = await http(socket, 'POST', '/kontingent', post);
  ok(r.status === 200 && r.body.angenommen === true && meldungen.length === 1, 'B gueltiger POST wird gemeldet', r);
  ok(meldungen[0].lauf_id === LAUF && meldungen[0].sitzung === SID, 'B Lauf und Sitzung aus der Bindung', meldungen[0]);
  ok(JSON.stringify(meldungen[0].messung.fenster.map((f) => f.kind)) === '["five_hour","seven_day"]', 'B spend_limit verworfen, sortiert', meldungen[0].messung);
  ok(!/geheim|acc-1|token|konto|spend/i.test(JSON.stringify(meldungen[0])), 'B keine fremden Schluessel in der Meldung', meldungen[0]);
  ok(meldungen[0].messung.fenster[0].prozent === 7 && meldungen[0].messung.gemessen_ms === messung.gemessen_ms, 'B Zahlen gerundet, Messzeit unveraendert', meldungen[0].messung);

  // C
  const n0 = meldungen.length;
  ok((await http(socket, 'POST', '/kontingent', { ...post, generation: 'alt' })).status === 409, 'C alte Generation 409');
  ok((await http(socket, 'POST', '/kontingent', { ...post, sitzung: 'fremd' })).status === 409, 'C falsche Sitzung 409');
  ok((await http(socket, 'POST', '/kontingent', undefined, '{kaputt')).status === 400, 'C kaputtes JSON 400');
  ok((await http(socket, 'POST', '/kontingent', undefined, 'null')).status === 400, 'C null 400');
  ok((await http(socket, 'POST', '/kontingent', { ...post, messung: { gemessen_ms: jetzt, fenster: [{ kind: 'spend_limit', prozent: 1 }] } })).status === 400, 'C nur spend_limit -> ungueltig 400');
  ok((await http(socket, 'POST', '/kontingent', { ...post, messung: { gemessen_ms: jetzt + 3_600_000, fenster: messung.fenster } })).status === 400, 'C Messzeit in der Zukunft 400');
  ok((await http(socket, 'POST', '/kontingent', { ...post, messung: { ...messung, extra: 'x'.repeat(9000) } })).status === 413, 'C zu gross 413');
  frei = false;
  const aus = await http(socket, 'POST', '/kontingent', post);
  ok(aus.status === 200 && aus.body.angenommen === false && aus.body.grund === 'schalter_aus', 'C Freigabe AUS: angenommen false', aus);
  frei = true;
  ok(meldungen.length === n0, 'C keine der abgewiesenen Anfragen hat gemeldet', meldungen.length);
  ok((await http(socket, 'PUT', '/kontingent', post)).status === 405, 'C Methode PUT 405');

  // D
  wirf = true;
  ok((await http(socket, 'POST', '/kontingent', post)).status === 503, 'D Fehler des Dienstes -> 503');
  wirf = false;
  ok((await http(socket, 'POST', '/kontingent', { ...post, messung: { ...messung, gemessen_ms: jetzt - 1000 } })).body.angenommen === true, 'D danach geht es weiter (kein Absturz)');
  ok((await http(socket, 'GET', '/cache-waechter?sitzung=' + SID)).body.aktiv === true, 'D Cache-Route unveraendert');
  ok((await http(socket, 'GET', '/unbekannt')).status === 404, 'D unbekannte Route 404');
  const socket2 = join(dir, 'k2.sock');
  bruecken.push(await B.starteCacheModBruecke(socket2, { bindung: () => bindung, freigabe: async () => ({ aktiv: true }), melden: async () => ({}), log: () => {} }));
  const alt = await http(socket2, 'GET', '/kontingent?sitzung=' + SID);
  ok(alt.status === 200 && alt.body.aktiv === false, 'D ohne kontingent-Dienste ist die Route AUS', alt);
  const altPost = await http(socket2, 'POST', '/kontingent', post);
  ok(altPost.status === 200 && altPost.body.angenommen === false, 'D ohne kontingent-Dienste wird nichts angenommen', altPost);
  console.log('BESTANDEN ' + checks + ' P29-T17 D3 Kontingent-Bruecke (echter Socket, ohne LLM/Container/DB)');
} finally {
  for (const b of bruecken) await b.stop().catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
}
