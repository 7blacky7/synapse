#!/usr/bin/env node
// P22-T341 Schritt 2/3 (claude-eiche, 26.11.2026): reine Regeln des Embedding-Auftragswegs.
// Herkunft: thought 7458fbed (node_not_usable), Fundliste f9a335d0, Regeln 842b165c (Reihenfolge, fairer Anteil).
// Laeuft gegen die gebauten dist-Dateien, ohne DB/Netz: pnpm -r build, dann node scripts/test-embedding-auftrag-p22-t341.mjs
import assert from 'node:assert/strict';

const { embeddingAnteilFrei, vektorenAusNutzlast } = await import('../packages/rest-api/dist/services/embedding-vermittler.js');

// Suche (interaktiv) immer, auch bei vollem Knoten.
assert.equal(embeddingAnteilFrei({ wissen: 99, verlauf: 99 }, 'interaktiv', 4, true), true);
// Hintergrund-Anteil: max 4 * 0.5 = 2 Plaetze.
assert.equal(embeddingAnteilFrei({ wissen: 1 }, 'wissen', 4, false, 0.5, 0.25), true);
assert.equal(embeddingAnteilFrei({ wissen: 2 }, 'wissen', 4, false, 0.5, 0.25), false);
// Verlauf/Code nur ohne laufendes Wissen ...
assert.equal(embeddingAnteilFrei({ wissen: 1 }, 'verlauf', 4, false, 0.5, 0.25), false);
// ... und ohne wartendes Wissen.
assert.equal(embeddingAnteilFrei({}, 'verlauf', 4, true, 0.5, 0.25), false);
assert.equal(embeddingAnteilFrei({}, 'verlauf', 4, false, 0.5, 0.25), true);
// Verlauf-Anteil: max 4 * 0.25 = 1 Platz.
assert.equal(embeddingAnteilFrei({ verlauf: 1 }, 'code', 4, false, 0.5, 0.25), false);
// max 0/ungueltig -> mindestens 1 Platz.
assert.equal(embeddingAnteilFrei({}, 'wissen', 0, false, 0.5, 0.25), true);

// Ausgabepruefung
assert.deepEqual(vektorenAusNutzlast({ vektoren: [[1, 2], [3, 4]] }, 2), [[1, 2], [3, 4]]);
assert.equal(vektorenAusNutzlast({ vektoren: [[1, 2]] }, 2), null);
assert.equal(vektorenAusNutzlast({ vektoren: [[1, 2], [3]] }, 2), null);
assert.equal(vektorenAusNutzlast({ vektoren: [[1, Number.NaN]] }, 1), null);
assert.equal(vektorenAusNutzlast(null, 1), null);

// Knoten-Seite: Nutzlast-Pruefung
const { texteAusNutzlast } = await import('../packages/compute-node-agent/dist/embedding-auftrag.js');
assert.deepEqual(texteAusNutzlast({ texte: ['a'], modell: 'm', zeitlimit_ms: 3000 }), { texte: ['a'], modell: 'm', zeitlimitMs: 3000 });
assert.throws(() => texteAusNutzlast({ texte: [] }));
assert.throws(() => texteAusNutzlast({ texte: [1] }));
// P22-T341 C (claude-linde, Uebergabe 56e73160): Restzeit bis deadline_ms, gedeckelt durch zeitlimit_ms, mindestens 500 ms.
assert.equal(texteAusNutzlast({ texte: ['a'], zeitlimit_ms: 3000, deadline_ms: 10_000 }, 8_000).zeitlimitMs, 2000);
assert.equal(texteAusNutzlast({ texte: ['a'], zeitlimit_ms: 3000, deadline_ms: 99_000 }, 8_000).zeitlimitMs, 3000);
assert.equal(texteAusNutzlast({ texte: ['a'], zeitlimit_ms: 3000, deadline_ms: 8_100 }, 8_000).zeitlimitMs, 500);

// P22-T341 C/G: Parallelgrenze und Such-Reserve (reine Funktion claimPlan). parallel 4, Reserve 1:
const { claimPlan } = await import('../packages/compute-node-agent/dist/embedding-auftrag.js');
assert.deepEqual(claimPlan(0, 4, 1), { limit: 3, nurInteraktiv: false }); // 3 Hintergrund-Plaetze frei
assert.deepEqual(claimPlan(2, 4, 1), { limit: 1, nurInteraktiv: false });
assert.deepEqual(claimPlan(3, 4, 1), { limit: 1, nurInteraktiv: true });  // nur noch die Such-Reserve
assert.deepEqual(claimPlan(4, 4, 1), { limit: 0, nurInteraktiv: false }); // voll
assert.deepEqual(claimPlan(9, 4, 1), { limit: 0, nurInteraktiv: false });
// Ohne Reserve: alle Plaetze fuer jede Prioritaet.
assert.deepEqual(claimPlan(3, 4, 0), { limit: 1, nurInteraktiv: false });
// Alter Server (parallel 1) bzw. Reserve >= parallel: mindestens ein normaler Platz, wie bisher seriell.
assert.deepEqual(claimPlan(0, 1, 1), { limit: 1, nurInteraktiv: false });
assert.deepEqual(claimPlan(1, 1, 0), { limit: 0, nurInteraktiv: false });
// Deckel je Aufruf 8 (Server maxClaimsPerCall 16).
assert.deepEqual(claimPlan(0, 32, 0), { limit: 8, nurInteraktiv: false });

console.log('test-embedding-auftrag-p22-t341: ok');
