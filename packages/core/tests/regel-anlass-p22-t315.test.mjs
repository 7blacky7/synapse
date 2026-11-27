/**
 * P22-T315 (User-Idee afbd9682 Punkt a; claude-birke 26.11.2026): reine Funktionen ohne DB.
 *   A normalisiereAnlass: String/Liste, bei:-Praefix, Klammer-/Doppelpunkt-Schreibweise, ungueltige Marken
 *   B pruefeRegelAnlass: Nicht-Regel unveraendert; anlass -> bei:-Tags; Pflicht ohne Marke -> regel_anlass_fehlt;
 *     vorhandene bei:-Marke erfuellt die Pflicht; nur ungueltige Marken -> regel_anlass_ungueltig; anlass_text als ANLASS-Zeile
 *   C regelKurzfassungen: pflicht-kurz-Tag vor Textanfang, Kuerzung, unbekannte Namen fehlen
 *   node packages/core/tests/regel-anlass-p22-t315.test.mjs  (nach Build von packages/core)
 */
import assert from 'node:assert/strict';
const { normalisiereAnlass, pruefeRegelAnlass } = await import('../dist/services/regel-anlass.js');
const { regelKurzfassungen, REGEL_KURZ_ZEICHEN } = await import('../dist/services/regel-kurzinhalt.js');
let n = 0;
const ok = (c, label) => { assert.ok(c, label); n++; };

// A
ok(JSON.stringify(normalisiereAnlass('files.plan, shell.exec').marken) === '["files.plan","shell.exec"]', 'A1 Kommaliste');
ok(JSON.stringify(normalisiereAnlass(['bei:Files.Plan', 'memory(write)', 'shell:exec']).marken) === '["files.plan","memory.write","shell.exec"]', 'A2 Praefix/Schreibweisen');
ok(normalisiereAnlass('9x !!').ungueltig.length === 2, 'A3 ungueltig');
ok(normalisiereAnlass(undefined).marken.length === 0, 'A4 leer');

// B
const basis = { tags: ['pflicht'], content: 'Regeltext' };
let r = pruefeRegelAnlass({ ...basis, category: 'note', anlass: 'files.plan', pflicht: true });
ok(r.ok && r.tags.length === 1, 'B1 Nicht-Regel unveraendert');
r = pruefeRegelAnlass({ ...basis, category: 'rules', anlass: 'files.plan', pflicht: true });
ok(r.ok && r.tags.includes('bei:files.plan') && r.neu_verknuepft[0] === 'files.plan', 'B2 bei:-Tag ergaenzt');
r = pruefeRegelAnlass({ ...basis, category: 'rules', pflicht: true });
ok(!r.ok && r.fehler === 'regel_anlass_fehlt', 'B3 Pflicht ohne Anlass abgewiesen');
r = pruefeRegelAnlass({ ...basis, category: 'rules', pflicht: false });
ok(r.ok && r.marken.length === 0, 'B4 Schalter AUS: ohne Anlass erlaubt');
r = pruefeRegelAnlass({ tags: ['bei:shell.exec'], content: 'x', category: 'rules', pflicht: true });
ok(r.ok && r.neu_verknuepft.length === 0, 'B5 vorhandene bei:-Marke erfuellt Pflicht');
r = pruefeRegelAnlass({ ...basis, category: 'rules', anlass: '!!', pflicht: false });
ok(!r.ok && r.fehler === 'regel_anlass_ungueltig', 'B6 nur ungueltige Marke');
r = pruefeRegelAnlass({ ...basis, category: 'rules', anlass: 'shell.exec', anlass_text: 'grep auf Projektdateien', pflicht: true });
ok(r.ok && r.content.endsWith('ANLASS: grep auf Projektdateien'), 'B7 anlass_text angehaengt');
r = pruefeRegelAnlass({ tags: ['bei:shell.exec'], content: 'x\nANLASS: a', category: 'rules', anlass_text: 'a', pflicht: false });
ok(r.content === 'x\nANLASS: a', 'B8 ANLASS-Zeile nicht doppelt');

// C
const mem = [
  { name: 'r1', content: 'lang '.repeat(100), category: 'rules', tags: [] },
  { name: 'r2', content: 'egal', category: 'rules', tags: ['pflicht-kurz:Kurzer Text'] },
];
const k = regelKurzfassungen(['r2', 'r1', 'fehlt'], mem);
ok(k.regeln_kurz.length === 2 && k.regeln_kurz[0].kurz === 'Kurzer Text', 'C1 Tag vor Text, Reihenfolge');
ok(k.regeln_kurz[1].kurz.length <= REGEL_KURZ_ZEICHEN + 2 && k.regeln_kurz[1].kurz.endsWith('…'), 'C2 gekuerzt');
ok(k.aus_tag === 1 && k.aus_text === 1, 'C3 Zaehler');

console.log(`P22-T315 OK: ${n} Pruefungen`);
