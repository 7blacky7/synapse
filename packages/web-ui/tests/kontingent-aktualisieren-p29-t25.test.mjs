/**
 * P29-T25: Container-Dialog, Knopf 'Aktualisieren' je CLI (Claude Code, Codex CLI) fuer das Kontingent.
 * Quelltext-Pruefung (die Komponente braucht React/DOM): der Knopf steht in der CLI-Zeile des gemeinsamen Containers, nur bei aktiver Kontingent-Anzeige,
 * ruft die vorhandene Probe mit neu (ladeCli(true)) und ist waehrend einer Abfrage gesperrt. Herkunft: anbindungen-p30-t3.test.mjs (Ladeverfahren).
 * Aufruf: node packages/web-ui/tests/kontingent-aktualisieren-p29-t25.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const quelle = readFileSync(join(repo, 'packages/web-ui/src/views/anbindungen/ContainerDialog.tsx'), 'utf8');
let n = 0;
const ok = (wert, label) => { n++; assert.ok(wert, label); };

const i = quelle.indexOf('data-aktualisieren={s.runtime}');
ok(i > 0, 'P29-T25 Knopf je CLI vorhanden (data-aktualisieren)');
const knopf = quelle.slice(quelle.lastIndexOf('{g.name === CLI_CONTAINER_NAME', i), quelle.indexOf('</button>', i));
ok(knopf.includes("(s.runtime === 'claude' || s.runtime === 'codex')"), 'P29-T25 nur fuer Claude Code und Codex CLI (Antigravity hat seinen eigenen Knopf)');
ok(knopf.includes("cli.antwort?.kontingent?.status === 'aktiv'"), 'P29-T25 nur bei aktiver Kontingent-Anzeige (sonst waere der Knopf wirkungslos)');
ok(knopf.includes('onClick={() => void ladeCli(true)}'), 'P29-T25 ruft die vorhandene Probe mit neu');
ok(knopf.includes('disabled={!!arbeitet || cli.laedt}'), 'P29-T25 gesperrt waehrend einer Abfrage oder Aktion');
ok(!/agent/i.test(knopf.replace(/data-aktualisieren/g, '')), 'P29-T25 kein Wort Agent im sichtbaren Text');
ok(knopf.includes("aria-label={'Kontingent für ' + CLI_NAME[s.runtime]"), 'P29-T25 Bedienelement benennt die jeweilige CLI');
ok(quelle.includes('if (anfrage.current !== abruf) return;'), 'P29-T25 überholter Poll darf die Benutzerprobe nicht überschreiben');
ok(quelle.includes('manuellFehlgeschlagen') && quelle.includes('Kontingent konnte nicht aktualisiert werden.'), 'P29-T25 UI meldet fehlgeschlagene Benutzerprobe');

console.log('TEST_GRUEN P29-T25 Aktualisieren-Knopf checks=' + n);
