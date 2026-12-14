/**
 * P32-T7b (ahorn 30423b05 a): Action 'blender' im asset_intel-Dispatcher: Schema-Budget, Beschreibung, nur API, ohne Anbindung funktion_aus, Anlegen und Status ueber eine Fake-Anbindung (echter T7a-Code, Fake-DB).
 * Kein Docker, keine Datenbank. Lauf erst in der Testphase.
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { randomUUID } from 'node:crypto';

const T = await import(new URL('../dist/services/asset-intel-tool.js', import.meta.url).href);
const N = await import(new URL('../dist/services/blender-asset-intel-anbindung.js', import.meta.url).href);
after(() => N.setzeBlenderAssetIntelAnbindung(null));

const ACC = randomUUID();
const api = { apiAusfuehrung: true, agentId: 'agent-x' };
const basis = { action: 'blender', project: 'p32t7b', operation: 'vorschau', file_path: 'assets/s.blend' };

function fakeAbh(teil = {}) {
  const S = { schalter: true, zugewiesen: true, mitglied: true, offen: 0, zeile: null, ...teil };
  const inserts = [];
  return {
    inserts,
    abh: {
      schalter_an: S.schalter, installiert: { '5.1': '5.1.1' },
      istProjektMitglied: async () => S.mitglied,
      leseDateiInfo: async () => ({ revision: 3, kopf: { format: 'neu', version_zahl: 0, serie: '5.1', komprimierung: 'keine' } }),
      db: {
        query: async (sql, w) => {
          if (sql.startsWith('INSERT INTO blender_auftraege')) { inserts.push(w); return { rows: [{ id: w[0] }] }; }
          if (sql.includes('FROM auth_accounts a')) return { rows: [{ gesperrt: false, zugewiesen: S.zugewiesen }] };
          if (sql.includes('SELECT count(*)')) return { rows: [{ n: S.offen }] };
          if (sql.includes('FROM blender_projekt_einstellung')) return { rows: [] };
          if (sql.includes('FROM blender_auftraege WHERE id')) return { rows: S.zeile ? [S.zeile] : [] };
          throw new Error('unerwartet: ' + sql.slice(0, 50));
        },
      },
    },
  };
}
const anbindung = (f, extra = {}) => ({ kontext: async () => ({ abh: f.abh, account_id: ACC }), ...extra });

test('Schema: Action blender, neue Parameter, Budget <= 4800 Zeichen, ehrliche Beschreibung', () => {
  const D = T.ASSET_INTEL_DEFINITION;
  assert.ok(T.ASSET_INTEL_ACTIONS.includes('blender'));
  assert.deepEqual(D.inputSchema.properties.operation.enum, ['info', 'vorschau', 'export', 'status']);
  assert.ok(D.inputSchema.properties.auftrag_id);
  // D2 Runde 2: keine Render-Parameter in Stufe 1 (Schema-Budget), nur Standardwerte
  for (const k of ['kamera', 'breite', 'hoehe', 'samples']) assert.equal(D.inputSchema.properties[k], undefined, k);
  assert.ok(JSON.stringify({ name: D.name, description: D.description, inputSchema: D.inputSchema }).length <= 4800);
  assert.ok(D.description.includes('assets/_blender'));
  assert.equal(D.description.includes('nur lesend,'), false);
  assert.equal(D.inputSchema.properties.operation.enum.includes('abhaengigkeiten'), false);
});

test('Nur API; ohne Anbindung funktion_aus; unbekannte Operation wird vom Anlegen abgewiesen', async () => {
  N.setzeBlenderAssetIntelAnbindung(null);
  assert.equal((await T.fuehreAssetIntelAus(basis, {})).fehler, 'api_erforderlich');
  const aus = await T.fuehreAssetIntelAus(basis, api);
  assert.equal(aus.success, false);
  assert.equal(aus.fehler, 'funktion_aus');
  const f = fakeAbh();
  N.setzeBlenderAssetIntelAnbindung(anbindung(f));
  assert.equal((await T.fuehreAssetIntelAus({ ...basis, operation: 'abhaengigkeiten' }, api)).fehler, 'operation_unbekannt');
  assert.equal((await T.fuehreAssetIntelAus({ action: 'blender', project: 'p32t7b' }, api)).fehler, 'parameter_fehlt');
  assert.equal((await T.fuehreAssetIntelAus({ ...basis, file_path: undefined }, api)).fehler, 'parameter_fehlt');
  N.setzeBlenderAssetIntelAnbindung({ kontext: async () => null });
  assert.equal((await T.fuehreAssetIntelAus(basis, api)).fehler, 'funktion_aus');
  // T7c1 (A4): erzwungene Konten ohne Zugang -> recht_fehlt, nicht funktion_aus
  N.setzeBlenderAssetIntelAnbindung({ kontext: async () => 'recht_fehlt' });
  assert.equal((await T.fuehreAssetIntelAus(basis, api)).fehler, 'recht_fehlt');
});

test('Anlegen: sofortige Antwort mit auftrag_id, Anstoss genau einmal, Ablehnungen als fehler-Code ohne INSERT', async () => {
  const f = fakeAbh();
  const angestossen = [];
  N.setzeBlenderAssetIntelAnbindung(anbindung(f, { nachAnlegen: (id) => { angestossen.push(id); } }));
  const r = await T.fuehreAssetIntelAus({ ...basis }, api);
  assert.equal(r.success, true);
  assert.equal(r.blender, 'angelegt');
  assert.equal(r.status, 'wartet');
  assert.equal(r.blender_version, '5.1.1');
  assert.deepEqual(angestossen, [r.auftrag_id]);
  assert.match(r.hinweis, /operation:"status"/);
  assert.equal(JSON.parse(f.inserts[0][6]).breite, 960);
  const aus = fakeAbh({ schalter: false });
  N.setzeBlenderAssetIntelAnbindung(anbindung(aus));
  const ra = await T.fuehreAssetIntelAus(basis, api);
  assert.equal(ra.success, false);
  assert.equal(ra.fehler, 'blender_aus');
  assert.equal(aus.inserts.length, 0);
  const wirft = fakeAbh();
  N.setzeBlenderAssetIntelAnbindung(anbindung(wirft, { nachAnlegen: () => { throw new Error('kaputt'); } }));
  assert.equal((await T.fuehreAssetIntelAus(basis, api)).success, true);
  // M1: async werfendes nachAnlegen -> keine unhandled rejection, Aufruf bleibt erfolgreich
  const unhandled = [];
  const h = (e) => unhandled.push(e);
  process.on('unhandledRejection', h);
  N.setzeBlenderAssetIntelAnbindung(anbindung(fakeAbh(), { nachAnlegen: async () => { throw new Error('async kaputt'); } }));
  const rAsync = await T.fuehreAssetIntelAus(basis, api);
  await new Promise((res) => setTimeout(res, 30));
  process.off('unhandledRejection', h);
  assert.equal(rAsync.success, true);
  assert.deepEqual(unhandled, []);
});

test('Status: unbekannt/fremd dieselbe Antwort, eigener Auftrag schlank; nicht verwendete Parameter werden gemeldet', async () => {
  const id = randomUUID();
  const zeile = { id, project: 'p32t7b', ausloeser_account: ACC, operation: 'info', quelle_datei: 'assets/s.blend', blender_version: '5.1.1', knoten: 'server', status: 'laeuft', fehler_code: null, fehler_text: null, dauer_ms: null, ergebnis: null, erstellt_at: '2026-12-14T08:00:00Z', gestartet_at: null, beendet_at: null };
  N.setzeBlenderAssetIntelAnbindung(anbindung(fakeAbh({ zeile })));
  const ok = await T.fuehreAssetIntelAus({ action: 'blender', project: 'p32t7b', operation: 'status', auftrag_id: id }, api);
  assert.equal(ok.success, true);
  assert.equal(ok.blender, 'status');
  assert.equal(ok.status, 'laeuft');
  N.setzeBlenderAssetIntelAnbindung(anbindung(fakeAbh()));
  const u = await T.fuehreAssetIntelAus({ action: 'blender', project: 'p32t7b', operation: 'status', auftrag_id: randomUUID() }, api);
  assert.equal(u.fehler, 'auftrag_unbekannt');
  assert.equal((await T.fuehreAssetIntelAus({ action: 'blender', project: 'p32t7b', operation: 'status' }, api)).fehler, 'parameter_fehlt');
  N.setzeBlenderAssetIntelAnbindung(anbindung(fakeAbh()));
  const nv = await T.fuehreAssetIntelAus({ ...basis, query: 'x' }, api);
  assert.ok(JSON.stringify(nv).includes('nicht_verwendet'));
});
