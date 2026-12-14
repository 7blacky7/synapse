/**
 * P32-T8 Schritt B (ahorn 733d4d46 c): Einhaengung der Blender-Dienst-Aktionen in den bestehenden admin-Weg. Ohne Datenbank: Registrierung, Parameter, Rechte-Vorpruefung.
 * Die Datenbanklogik (Zuweisung, Zugriff, Knoten, Version) prueft blender-dienst-admin-db-p32-t8.test.mjs (Schritt A). Lauf erst in der Testphase, Blender-Satz.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const V = await import(new URL('../dist/services/blender-dienst-verwaltung.js', import.meta.url).href);
const A = await import(new URL('../dist/services/agent-profil-admin.js', import.meta.url).href);

const AKTIONEN = ['blender_dienst_status', 'blender_dienst_zuweisen', 'blender_dienst_entziehen', 'blender_knoten_liste', 'blender_version_einstellen'];

test('Aktionen und Parameter sind im bestehenden admin-Weg registriert (kein neues Tool), Parameter nur neue Namen', () => {
  assert.deepEqual([...V.BLENDER_DIENST_ADMIN_ACTIONS], AKTIONEN);
  for (const a of AKTIONEN) { assert.equal(V.istBlenderDienstAdminAction(a), true, a); assert.ok(A.W1B_ADMIN_ACTIONS.includes(a), a); }
  assert.equal(V.istBlenderDienstAdminAction('profil_schalter_setzen'), false);
  assert.deepEqual(Object.keys(V.BLENDER_DIENST_ADMIN_PARAMETER), ['blender_account_id', 'blender_version']);
  for (const k of Object.keys(V.BLENDER_DIENST_ADMIN_PARAMETER)) assert.ok(k in A.W1B_ADMIN_PARAMETER, k);
  for (const a of AKTIONEN) assert.equal(A.W1B_ADMIN_ACTIONS.filter((x) => x === a).length, 1, 'keine Doppelung ' + a);
});

test('Ohne Akteur: recht_fehlt; ohne Projekt: project_fehlt (beides vor jedem Datenbankzugriff)', async () => {
  for (const a of AKTIONEN) {
    const r = await V.fuehreBlenderDienstAdminAus(a, { project: 'p', grund: 'Test im Test' }, null);
    assert.equal(r.success, false);
    assert.equal(r.error, 'recht_fehlt');
  }
  const p = await V.fuehreBlenderDienstAdminAus('blender_dienst_status', {}, { art: 'user' });
  assert.equal(p.success, false);
  assert.equal(p.error, 'project_fehlt');
});

const ID = 'a0000000-0000-4000-8000-000000000001';
const fakeDb = (koordinatorZeile) => ({ aufrufe: [], async query(sql, w) { this.aufrufe.push({ sql, w }); return { rows: koordinatorZeile ? [{ '?column?': 1 }] : [] }; } });

test('M1: globale Rolle = User oder aktiver Koordinator des Aufrufprojekts; Projekt-Verwalter, Main, Arbeitsagent, Daemon, Legacy nicht', async () => {
  const ident = { art: 'identitaet', principal: { identity_id: ID, agent_id: 'x', project: 'p' } };
  assert.equal(await V.darfBlenderDienstGlobalVerwalten({ art: 'user' }, 'p', fakeDb(false)), true);
  const kdb = fakeDb(true);
  assert.equal(await V.darfBlenderDienstGlobalVerwalten(ident, 'p', kdb), true);
  assert.match(kdb.aufrufe[0].sql, /status = 'aktiv' AND rolle = 'koordinator'/);
  assert.deepEqual(kdb.aufrufe[0].w, [ID, 'p']);
  assert.equal(await V.darfBlenderDienstGlobalVerwalten(ident, 'p', fakeDb(false)), false);
  assert.equal(await V.darfBlenderDienstGlobalVerwalten({ art: 'identitaet', principal: {} }, 'p', fakeDb(true)), false);
  assert.equal(await V.darfBlenderDienstGlobalVerwalten({ art: 'daemon' }, 'p', fakeDb(true)), false);
  assert.equal(await V.darfBlenderDienstGlobalVerwalten({ art: 'legacy_koordinator', agent_id: 'koordinator' }, 'p', fakeDb(true)), false);
});

test('Der Akteur kommt nie aus den Argumenten', async () => {
  const r = await V.fuehreBlenderDienstAdminAus('blender_dienst_zuweisen', { project: 'p', akteur: { art: 'user' }, art: 'user', grund: 'Versuch von aussen' }, null);
  assert.equal(r.error, 'recht_fehlt');
});
