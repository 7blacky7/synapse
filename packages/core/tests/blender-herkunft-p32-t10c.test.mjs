/**
 * P32-T10 (c) Plan B (ahorn 9b55a662 F3, 733d4d46 B2): schreibeBlenderAuftragHerkunft gegen eine Fake-Abfrage. Kein Docker, keine Datenbank. Lauf erst in der Testphase.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';

const S = await import(new URL('../dist/services/blender-auftrag-steuerung.js', import.meta.url).href);
const H = 'a'.repeat(64);
const fake = (zeilen = 1) => { const aufrufe = []; return { aufrufe, query: async (sql, w) => { aufrufe.push({ sql, w }); return { rows: zeilen ? [{ id: 'x' }] : [], rowCount: zeilen }; } }; };
const herkunft = (teil = {}) => ({ manifest_hash: H, blender_version: '5.1.1', knoten: 'server', eingabe_revisionen: { 'assets/a.blend': 3, 'assets/t.png': null }, ...teil });

test('Herkunft: bedingtes UPDATE nur fuer wartet/laeuft, Revisionen als JSON, keine weiteren Felder', async () => {
  const db = fake();
  const id = randomUUID();
  assert.equal(await S.schreibeBlenderAuftragHerkunft(db, id, herkunft()), true);
  const { sql, w } = db.aufrufe[0];
  assert.match(sql, /UPDATE blender_auftraege SET quelle_manifest_hash=\$2, blender_version=\$3, knoten=\$4/);
  assert.match(sql, /status IN \('wartet','laeuft'\)/);
  assert.deepEqual(w.slice(0, 4), [id, H, '5.1.1', 'server']);
  assert.deepEqual(JSON.parse(w[4]), { 'assets/a.blend': 3, 'assets/t.png': null });
});

test('Herkunft: beendeter Auftrag -> false; ungueltige Eingaben werfen', async () => {
  assert.equal(await S.schreibeBlenderAuftragHerkunft(fake(0), randomUUID(), herkunft()), false);
  await assert.rejects(S.schreibeBlenderAuftragHerkunft(fake(), 'keine-id', herkunft()), (e) => e.code === 'auftrag_id_ungueltig');
  await assert.rejects(S.schreibeBlenderAuftragHerkunft(fake(), randomUUID(), herkunft({ manifest_hash: 'zu kurz' })), (e) => e.code === 'manifest_hash_ungueltig');
  await assert.rejects(S.schreibeBlenderAuftragHerkunft(fake(), randomUUID(), herkunft({ blender_version: '' })), (e) => e.code === 'blender_version_ungueltig');
  await assert.rejects(S.schreibeBlenderAuftragHerkunft(fake(), randomUUID(), herkunft({ knoten: '' })), (e) => e.code === 'knoten_ungueltig');
});

test('Herkunft: hoechstens 500 Revisionen', async () => {
  const db = fake();
  const viele = Object.fromEntries(Array.from({ length: 700 }, (_, i) => ['assets/d' + String(i) + '.png', i]));
  await S.schreibeBlenderAuftragHerkunft(db, randomUUID(), herkunft({ eingabe_revisionen: viele }));
  assert.equal(Object.keys(JSON.parse(db.aufrufe[0].w[4])).length, 500);
});
