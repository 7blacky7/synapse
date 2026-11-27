// P24-T22 (a)+(b): Quellen inhaltsadressiert + Schluessel aus Datei-Hashes. Reine Logik, keine DB.
// Aufruf: node --test packages/rest-api/tests/pruefknoten-quellen-cache-p24-t22.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { reduziereQuellen, typenSchluesselHashes, typenSchluessel } from '../dist/services/pruefknoten-vermittler.js';
import { loeseQuellen, quellenCacheZustandKnoten } from '../../compute-node-agent/dist/pruefknoten.js';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const nachricht = (budget, quellen) => ({ typen: { engine: 'E', diff: 'D', auftrag: { project: 'p', quellen, dateien: [{ file_path: 'a.ts', ergebnis: 'x' }], budget_ms: budget } } });
const Q = [{ file_path: 'a.ts', content: 'export const a = 1;' }, { file_path: 'b.ts', content: 'export const b = 2;' }];

test('(b) Schluessel aus Datei-Hashes: budget egal, Inhalt zaehlt, anderer Raum als der alte Schluessel nicht noetig gleich', () => {
  const h = Q.map((q) => sha(q.content));
  assert.equal(typenSchluesselHashes(nachricht(5000, Q), h), typenSchluesselHashes(nachricht(300000, Q), h));
  const Q2 = [Q[0], { file_path: 'b.ts', content: 'export const b = 3;' }];
  assert.notEqual(typenSchluesselHashes(nachricht(5000, Q), h), typenSchluesselHashes(nachricht(5000, Q2), Q2.map((q) => sha(q.content))));
  assert.match(typenSchluesselHashes(nachricht(1, Q), h), /^pruefjob:typen:[0-9a-f]{64}$/);
  assert.ok(typenSchluessel(nachricht(1, Q)));
});

test('(a) reduziere: bekannte Hashes ohne Inhalt, Original unveraendert', () => {
  const n = nachricht(1, Q);
  const h = Q.map((q) => sha(q.content));
  const r = reduziereQuellen(n, h, new Set([h[0]]));
  assert.equal(r.gesendet, 1); assert.equal(r.ausgelassen, 1);
  assert.equal(r.nachricht.typen.quellen_hash, true);
  assert.deepEqual(r.nachricht.typen.auftrag.quellen[0], { file_path: 'a.ts', sha256: h[0] });
  assert.equal(r.nachricht.typen.auftrag.quellen[1].content, Q[1].content);
  assert.equal(n.typen.auftrag.quellen[0].content, Q[0].content, 'Original unveraendert');
});

test('(a) Knoten: erst voll (merkt), dann nur Hashes (fuellt aus Cache), Luecke -> fehlend', () => {
  const h = Q.map((q) => sha(q.content));
  const z0 = quellenCacheZustandKnoten();
  const voll = reduziereQuellen(nachricht(1, Q), h, new Set()).nachricht;
  assert.deepEqual(loeseQuellen(voll), []);
  const nurHash = reduziereQuellen(nachricht(1, Q), h, new Set(h)).nachricht;
  assert.deepEqual(loeseQuellen(nurHash), []);
  assert.deepEqual(nurHash.typen.auftrag.quellen.map((q) => q.content), Q.map((q) => q.content));
  const unbekannt = { typen: { quellen_hash: true, auftrag: { quellen: [{ file_path: 'c.ts', sha256: 'f'.repeat(64) }] } } };
  assert.deepEqual(loeseQuellen(unbekannt), ['f'.repeat(64)]);
  const z = quellenCacheZustandKnoten();
  assert.equal(z.treffer - z0.treffer, 2); assert.equal(z.fehlend - z0.fehlend, 1);
  // ohne quellen_hash (Schalter AUS) bleibt alles wie bisher
  const alt = nachricht(1, Q);
  assert.deepEqual(loeseQuellen(alt), []);
  assert.equal(alt.typen.auftrag.quellen[0].content, Q[0].content);
});
