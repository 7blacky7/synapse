/**
 * P32-T7 (ahorn): ausloeser_identity_id - die Identitaet des Ausloesers kommt NUR aus dem authentifizierten Aufrufkontext (nie aus Argumenten) und wird im INSERT gespeichert. Fake-Datenbank, kein Docker, keine echte Datenbank. Lauf erst in der Testphase.
 *   A aktuelleBlenderAusloeserIdentitaet: ohne Kontext null; Principal mit Ausweis -> identity_id; Modus alt -> null; fremdprojekt (Principal legacy) -> Heimat-Identitaet; ungueltige ID -> null
 *   B legeBlenderAuftragAn: identity_id wird als $10 geschrieben (klein), ungueltig/fehlend -> NULL; die uebrigen Parameter bleiben an ihren Stellen (Index 0-8)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';

const A = await import(new URL('../dist/services/blender-dienst-auftrag.js', import.meta.url).href);
const K = await import(new URL('../dist/services/agent-bezug.js', import.meta.url).href);
const ID = randomUUID();
const HEIM = randomUUID();
const bezug = (modus) => ({ modus, standard: modus, quelle: 'standard', bis: null, letzter_fehler: null });
const identitaet = (id) => ({ art: 'identity', project: 'p', agent_id: 'agent-x', identity_id: id, rolle: 'subagent', modell: null, context_epoch: 0, lauf_id: null });
const im = (k, fn) => K.mitAgentAufrufKontext(k, fn);

test('A Identitaet nur aus dem authentifizierten Aufrufkontext', () => {
  assert.equal(A.aktuelleBlenderAusloeserIdentitaet(), null);
  assert.equal(im({ bezug: bezug('beide'), principal: identitaet(ID) }, () => A.aktuelleBlenderAusloeserIdentitaet()), ID);
  assert.equal(im({ bezug: bezug('neu'), principal: identitaet(ID.toUpperCase()) }, () => A.aktuelleBlenderAusloeserIdentitaet()), ID);
  assert.equal(im({ bezug: bezug('alt'), principal: identitaet(ID) }, () => A.aktuelleBlenderAusloeserIdentitaet()), null);
  assert.equal(im({ bezug: bezug('beide'), principal: null }, () => A.aktuelleBlenderAusloeserIdentitaet()), null);
  assert.equal(im({ bezug: bezug('beide'), principal: identitaet('keine-uuid') }, () => A.aktuelleBlenderAusloeserIdentitaet()), null);
  const fremd = { project: 'a', heimat: 'b', zugang: 'frei', identity_id: HEIM };
  assert.equal(im({ bezug: bezug('beide'), principal: { art: 'legacy', project: 'a', agent_id: 'agent-x' }, fremdprojekt: fremd }, () => A.aktuelleBlenderAusloeserIdentitaet()), HEIM);
  assert.equal(im({ bezug: bezug('alt'), principal: { art: 'legacy', project: 'a', agent_id: 'agent-x' }, fremdprojekt: fremd }, () => A.aktuelleBlenderAusloeserIdentitaet()), null);
  assert.equal(im({ bezug: bezug('beide'), principal: { art: 'legacy', project: 'a', agent_id: 'agent-x' } }, () => A.aktuelleBlenderAusloeserIdentitaet()), null);
});

function aufbau() {
  const inserts = []; const sqls = [];
  const db = {
    query: async (sql, w) => {
      if (sql.startsWith('INSERT INTO blender_auftraege')) { sqls.push(sql); inserts.push(w); return { rows: [{ id: w[0] }] }; }
      if (sql.includes('FROM auth_accounts a')) return { rows: [{ gesperrt: false, zugewiesen: true }] };
      if (sql.includes('SELECT count(*)')) return { rows: [{ n: 0 }] };
      if (sql.includes('FROM blender_projekt_einstellung')) return { rows: [] };
      throw new Error('unerwartete Abfrage: ' + sql.slice(0, 60));
    },
  };
  const abh = { db, schalter_an: true, installiert: { '5.1': '5.1.1' }, istProjektMitglied: async () => true, leseDateiInfo: async () => ({ revision: 4, kopf: { format: 'neu', version_zahl: 0, serie: '5.1', komprimierung: 'keine' } }) };
  const anlegen = (teil = {}) => A.legeBlenderAuftragAn(abh, { account_id: randomUUID(), project: 'p', agent: 'agent-x', operation: 'info', eingabe: { file_path: 'assets/s.blend' }, ...teil });
  return { anlegen, inserts, sqls };
}

test('B INSERT schreibt ausloeser_identity_id als $10, die uebrigen Parameter bleiben an ihrer Stelle', async () => {
  const t = aufbau();
  assert.equal((await t.anlegen({ identity_id: ID.toUpperCase() })).ok, true);
  assert.match(t.sqls[0], /ausloeser_identity_id\) SELECT/);
  assert.match(t.sqls[0], /\$10::uuid/);
  const w = t.inserts[0];
  assert.equal(w.length, 10);
  assert.equal(w[9], ID);
  assert.equal(w[1], 'p');
  assert.equal(w[3], 'agent-x');
  assert.equal(w[4], 'info');
  assert.equal(w[8], 3);
});

test('B ungueltige, fehlende oder leere Identitaet -> NULL, Auftrag wird trotzdem angelegt', async () => {
  for (const teil of [{ identity_id: 'keine-uuid' }, {}, { identity_id: null }, { identity_id: '' }]) {
    const t = aufbau();
    assert.equal((await t.anlegen(teil)).ok, true);
    assert.equal(t.inserts[0][9], null, JSON.stringify(teil));
  }
});
