/**
 * P22-T368 (M1, Koordinator): der Produkt-Schalter ignore_nachlesen muss registriert sein wie teilprojekt_auszug, sonst laesst er sich nie einschalten.
 *   R1 Positivliste (PROFIL_PRODUKT_FUNKTIONEN), R2 nur ausdruecklich, R3 nicht freigegeben (Standard AUS), R4 nicht in STANDARD_EIN,
 *   R5 Katalogeintrag mit Text und ohne Standard-Projekte.
 * Keine Datenbank: DATABASE_URL zeigt auf 127.0.0.1:9. Herkunft: agenten-anlage-hilfen-p22-t334.test.mjs (A), modellwechsel-rezept-p22-t326.test.mjs.
 * AUFRUF: pnpm --filter @synapse/core build && node --test packages/core/tests/ignore-nachlesen-schalter-p22-t368.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

process.env.DATABASE_URL = 'postgresql://niemand:nichts@127.0.0.1:9/keine';
process.env.SYNAPSE_SKIP_EMBEDDINGS = '1';

const hier = dirname(fileURLToPath(import.meta.url));
const S = await import(pathToFileURL(join(hier, '..', 'dist', 'services', 'agent-profil-schalter.js')).href);
const NAME = 'ignore_nachlesen';

test('R1 bis R5: ignore_nachlesen ist registriert, nur ausdruecklich, Standard AUS, mit Katalogtext', () => {
  assert.ok(S.PROFIL_PRODUKT_FUNKTIONEN.includes(NAME), 'R1 Positivliste');
  assert.ok(S.NUR_AUSDRUECKLICH.includes(NAME), 'R2 nur ausdruecklich (alle schaltet ihn nicht mit)');
  assert.ok(S.NICHT_FREIGEGEBEN.includes(NAME), 'R3 nicht freigegeben');
  assert.equal(S.STANDARD_EIN.includes(NAME), false, 'R4 nicht Standard EIN');
  const k = S.schalterKatalogEintrag(NAME);
  assert.ok(k, 'R5 Katalogeintrag vorhanden');
  assert.equal(Boolean(k.standard_aktive_projekte), false, 'R5 nicht in aktiven Projekten vorbelegt');
  assert.match(JSON.stringify(k), /nachlesen|Regeländerung/, 'R5 Katalogtext nennt den Zweck');
});
