/**
 * P32-T7a (ahorn 30423b05 A1-A4): Auftrag anlegen und Status gegen eine Fake-Datenbank (echter Zugriffs-, Bau- und Versionscode). Kein Docker, keine echte Datenbank. Lauf erst in der Testphase.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';

const A = await import(new URL('../dist/services/blender-dienst-auftrag.js', import.meta.url).href);
const B = await import(new URL('../dist/services/blender-bruecke.js', import.meta.url).href);

const ACC = randomUUID();
const ANDERE = randomUUID();
const INST = { '5.1': '5.1.1' };
const kopf = (serie) => ({ format: 'neu', version_zahl: 0, serie, komprimierung: 'keine' });

function aufbau(teil = {}) {
  const S = { schalter: true, unbekannt: false, gesperrt: false, zugewiesen: true, offen: 0, einstellung: null, mitglied: true, datei: { revision: 4, kopf: kopf('5.1') }, zeile: null, ergebnisse: [], insertLeer: false, ...teil };
  const aufrufe = []; const inserts = []; const mitgliedAufrufe = [];
  const db = {
    query: async (sql, w) => {
      aufrufe.push(sql);
      if (sql.startsWith('INSERT INTO blender_auftraege')) { inserts.push(w); return { rows: S.insertLeer ? [] : [{ id: w[0] }] }; }
      if (sql.includes('FROM auth_accounts a')) return { rows: S.unbekannt ? [] : [{ gesperrt: S.gesperrt, zugewiesen: S.zugewiesen }] };
      if (sql.includes('SELECT count(*)')) return { rows: [{ n: S.offen }] };
      if (sql.includes('FROM blender_projekt_einstellung')) return { rows: S.einstellung ? [{ blender_version: S.einstellung }] : [] };
      if (sql.includes('FROM blender_ergebnisse')) return { rows: S.ergebnisse };
      if (sql.includes('FROM blender_auftraege WHERE id')) return { rows: S.zeile ? [S.zeile] : [] };
      throw new Error('unerwartete Abfrage: ' + sql.slice(0, 60));
    },
  };
  const abh = {
    db, schalter_an: S.schalter, installiert: INST, ...(S.kontingent ? { kontingent: S.kontingent } : {}),
    istProjektMitglied: async (a, p) => { mitgliedAufrufe.push([a, p]); return S.mitglied; },
    leseDateiInfo: async () => S.datei,
  };
  const anlegen = (teil2 = {}) => A.legeBlenderAuftragAn(abh, { account_id: ACC, project: 'p', agent: 'agent-x', operation: 'vorschau', eingabe: { file_path: 'assets/s.blend' }, ...teil2 });
  return { S, abh, anlegen, inserts, aufrufe, mitgliedAufrufe };
}

test('A1: feste Reihenfolge - Schalter AUS zuerst (ohne Datenbankzugriff), danach Zuweisung/gesperrt, Mitgliedschaft; jede Ablehnung ohne INSERT', async () => {
  const a = aufbau({ schalter: false });
  assert.equal((await a.anlegen()).code, 'blender_aus');
  assert.equal(a.aufrufe.length, 0);
  assert.equal((await aufbau({ zugewiesen: false }).anlegen()).code, 'nicht_zugewiesen');
  assert.equal((await aufbau({ gesperrt: true }).anlegen()).code, 'account_gesperrt');
  assert.equal((await aufbau({ unbekannt: true }).anlegen()).code, 'account_unbekannt');
  const m = aufbau({ mitglied: false });
  const r = await m.anlegen();
  assert.equal(r.code, 'projekt_kein_zugriff');
  assert.equal(m.inserts.length, 0);
  assert.equal(m.aufrufe.some((s) => s.includes('count(*)')), false);
});

test('A1: Auftrag bauen - nur info|vorschau|export; abhaengigkeiten ist intern; ungueltiger Pfad ohne Pfad in der Meldung', async () => {
  const a = aufbau();
  assert.equal((await a.anlegen({ operation: 'abhaengigkeiten' })).code, 'operation_unbekannt');
  assert.equal((await a.anlegen({ operation: 'skript' })).code, 'operation_unbekannt');
  const r = await a.anlegen({ eingabe: { file_path: '../../etc/passwd' } });
  assert.equal(r.ok, false);
  assert.equal(String(r.meldung).includes('passwd'), false);
  assert.equal(a.inserts.length, 0);
});

test('A1: Kontingent - Grenze erreicht ohne INSERT, Standard 3, Quelle im Ergebnis', async () => {
  const a = aufbau({ offen: 3 });
  const r = await a.anlegen();
  assert.equal(r.code, 'kontingent_erschoepft');
  assert.deepEqual(r.details, { offen: 3, max: 3, quelle: 'standard' });
  assert.equal(a.inserts.length, 0);
  const k = aufbau({ offen: 1, kontingent: { max: 1, quelle: 'einstellung' } });
  assert.equal((await k.anlegen()).details.quelle, 'einstellung');
  const h = aufbau({ offen: 2 });
  assert.equal((await h.anlegen()).ok, true);
  const wettlauf = aufbau({ offen: 2, insertLeer: true });
  assert.equal((await wettlauf.anlegen()).code, 'kontingent_erschoepft');
});

test('Version beim Anlegen: Dateikopf, Projekteinstellung, Fehler sofort; Datei fehlt', async () => {
  assert.equal((await aufbau({ datei: null }).anlegen()).code, 'datei_fehlt');
  // T7c2: nicht lesbarer Dateikopf -> Code der Versionserkennung, keine geratene Version, kein INSERT
  const kaputt = aufbau({ datei: { revision: 1, kopf: null, fehler: { code: 'kopf_unbekannt', meldung: 'Kopf unbekannt.' } } });
  assert.equal((await kaputt.anlegen()).code, 'kopf_unbekannt');
  assert.equal(kaputt.inserts.length, 0);
  const ohneRev = aufbau({ datei: { revision: null, kopf: kopf('5.1') } });
  assert.equal((await ohneRev.anlegen()).code, 'datei_ohne_revision');
  assert.equal(ohneRev.inserts.length, 0);
  assert.equal((await aufbau({ datei: { revision: undefined, kopf: null } }).anlegen()).code, 'datei_ohne_revision');
  const alt = await aufbau({ einstellung: '5.0', datei: { revision: 1, kopf: kopf('5.1') } }).anlegen();
  assert.equal(alt.code, 'einstellung_aelter_als_datei');
  const neu = await aufbau({ datei: { revision: 1, kopf: kopf('9.9') } }).anlegen();
  assert.equal(neu.code, 'datei_neuer_als_blender');
  const ok = await aufbau({ einstellung: '5.1' }).anlegen();
  assert.equal(ok.ok, true);
  assert.equal(ok.blender_version, '5.1.1');
});

test('Erfolg: sofortige Antwort mit auftrag_id, Zeile mit Status wartet-Spalten, Revision und Version gespeichert, Mitgliedschaft nur ueber den Aufrufer', async () => {
  const a = aufbau();
  const r = await a.anlegen({ eingabe: { file_path: 'assets/s.blend', breite: 640, hoehe: 360 } });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'wartet');
  assert.match(r.auftrag_id, /^[0-9a-f-]{36}$/);
  assert.equal(a.inserts.length, 1);
  const w = a.inserts[0];
  assert.deepEqual([w[0], w[1], w[2], w[3], w[4], w[5], w[7]], [r.auftrag_id, 'p', ACC, 'agent-x', 'vorschau', 'assets/s.blend', '5.1.1']);
  const p = JSON.parse(w[6]);
  assert.equal(p.eingabe_revision, 4);
  assert.equal(p.breite, 640);
  assert.equal(p.hoehe, 360);
  assert.deepEqual(a.mitgliedAufrufe, [[ACC, 'p']]);
});

const zeile = (teil = {}) => ({ id: randomUUID(), project: 'p', ausloeser_account: ACC, operation: 'vorschau', quelle_datei: 'assets/s.blend', blender_version: '5.1.1', knoten: 'server', status: 'fertig', fehler_code: null, fehler_text: null, dauer_ms: 1234, ergebnis: null, erstellt_at: '2026-12-14T08:00:00Z', gestartet_at: '2026-12-14T08:00:01Z', beendet_at: '2026-12-14T08:00:03Z', ...teil });

test('A2: Status nur fuer Ausloeser oder Projektmitglied; fremd und unbekannt sind dieselbe Antwort', async () => {
  const z = zeile();
  const eigen = aufbau({ zeile: z });
  const r = await A.leseBlenderAuftragStatus(eigen.abh, { account_id: ACC, auftrag_id: z.id });
  assert.equal(r.ok, true);
  assert.equal(r.auftrag.status, 'fertig');
  const fremd = aufbau({ zeile: z, mitglied: false });
  const rf = await A.leseBlenderAuftragStatus(fremd.abh, { account_id: ANDERE, auftrag_id: z.id });
  const ru = await A.leseBlenderAuftragStatus(aufbau().abh, { account_id: ANDERE, auftrag_id: randomUUID() });
  const rk = await A.leseBlenderAuftragStatus(aufbau().abh, { account_id: ANDERE, auftrag_id: 'kaputt' });
  assert.deepEqual(rf, ru);
  assert.deepEqual(rk, ru);
  assert.equal(ru.code, 'auftrag_unbekannt');
  const mit = await A.leseBlenderAuftragStatus(aufbau({ zeile: z, mitglied: true }).abh, { account_id: ANDERE, auftrag_id: z.id });
  assert.equal(mit.ok, true);
});

test('A4/E4: Status nennt Pfad, Groesse, sha256, Masse - nie ein Bild; info zusammengefasst; Gesamtgroesse begrenzt', async () => {
  const viele = Array.from({ length: 2000 }, (_, i) => ({ name: 'Objekt' + String(i), art: 'mesh' }));
  const z = zeile({ ergebnis: { operation: 'info', info: { objekte: viele, kameras: ['Kamera'], szene: { frames: 250, name: 'S' } }, herkunft: { version: '5.1.1', knoten: 'server', manifest_hash: 'a'.repeat(64) }, eingabe: { dateien: 2 }, hinweise: ['h1'] } });
  const t = aufbau({ zeile: z, ergebnisse: [{ art: 'vorschau', pfad: 'assets/_blender/x/vorschau.png', sha256: 'b'.repeat(64), groesse: 5, breite: 960, hoehe: 540, geteilt: false }] });
  const r = await A.leseBlenderAuftragStatus(t.abh, { account_id: ACC, auftrag_id: z.id });
  assert.equal(r.ok, true);
  assert.deepEqual(r.auftrag.dateien, [{ art: 'vorschau', pfad: 'assets/_blender/x/vorschau.png', sha256: 'b'.repeat(64), groesse: 5, masse: '960x540', geteilt: false }]);
  assert.equal(r.auftrag.info.objekte.anzahl, 2000);
  assert.equal(r.auftrag.info.objekte.beispiele.length, 10);
  assert.ok(JSON.stringify(r.auftrag).length <= B.BLENDER_LIMITS.antwortMaxBytes);
  const txt = JSON.stringify(r.auftrag);
  assert.equal(/base64|storage|data:image/i.test(txt), false);
});

test('E4: begrenzeBlenderAntwort kuerzt nacheinander und nennt es; extremer Fall bleibt unter der Grenze', () => {
  const gross = 'x'.repeat(200);
  const a = { auftrag_id: 'a', status: 'fertig', operation: 'info', info: { k: gross.repeat(20) }, verweise: { liste: [gross.repeat(10)] }, eingabe: { f: gross.repeat(10) }, hinweise: [gross] };
  const k = A.begrenzeBlenderAntwort(a, 1000);
  assert.equal(k.gekuerzt, true);
  assert.ok(JSON.stringify(k).length <= 1000);
  assert.equal('info' in k, false);
  assert.equal(JSON.stringify(A.begrenzeBlenderAntwort({ auftrag_id: 'a', status: 's', operation: 'o', x: gross.repeat(100) }, 300)).includes('gekuerzt'), true);
  assert.deepEqual(A.begrenzeBlenderAntwort({ auftrag_id: 'a' }, 1000), { auftrag_id: 'a' });
  assert.equal(B.BLENDER_LIMITS.inlineMaxBytes, undefined);
});
