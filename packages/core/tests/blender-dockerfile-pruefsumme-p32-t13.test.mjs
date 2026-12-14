/**
 * P32-T13 (K2, ahorn 01c4dfac): die Pruefsumme des Blender-Archivs ist PFLICHT und ein Fehler bricht den Bau ab. Statischer Test des Dockerfiles (docker/synapse-blender/Dockerfile), ohne Docker, ohne Netz, ohne Datenbank.
 * Der echte Bauabbruch (falsche Summe -> Exit != 0) wird erst beim Image-Bau (T12) gemessen, dafuer braucht es ein eigenes GO. Hier wird die Struktur abgesichert, aus der der Abbruch folgt:
 *   A BLENDER_SHA256 ist ein Build-Arg OHNE Standardwert (sonst gaebe es eine stillschweigende Summe)
 *   B die Form-Pruefung (64 Hex) steht VOR dem Download, die Kette bricht mit exit 1 ab
 *   C sha256sum -c steht NACH dem Download und VOR dem Entpacken, in derselben &&-Kette (kein ; und kein || true dazwischen)
 *   D das Archiv kommt nur von download.blender.org, ueber https, ohne -k/--insecure
 *   E die Laufzeit-Stufe laeuft als Nicht-root und das Archiv der Lade-Stufe wird nicht im Endimage gelassen
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';

const text = fs.readFileSync(new URL('../../../docker/synapse-blender/Dockerfile', import.meta.url), 'utf8');
/** Zeilen ohne Kommentare; Zeilenfortsetzungen (\\ am Ende) zu einer Anweisung verbunden. */
const anweisungen = text.split('\n').filter((z) => !/^\s*#/.test(z)).join('\n').replace(/\\\n/g, ' ').split('\n').map((z) => z.trim()).filter(Boolean);
const lade = anweisungen.find((a) => a.startsWith('RUN ') && a.includes('sha256sum'));

test('A BLENDER_SHA256 ist ein Build-Arg ohne Standardwert', () => {
  const args = anweisungen.filter((a) => /^ARG BLENDER_SHA256\b/.test(a));
  assert.ok(args.length >= 1);
  for (const a of args) assert.equal(a.includes('='), false, a);
});

test('B Formpruefung (64 Hex) vor dem Download, Abbruch mit exit 1', () => {
  assert.ok(lade, 'RUN mit sha256sum fehlt');
  const form = lade.indexOf('^[0-9a-f]{64}$');
  const curl = lade.indexOf('curl ');
  assert.ok(form >= 0 && curl > form, 'Formpruefung muss vor curl stehen');
  assert.match(lade, /\|\|\s*\{[^}]*exit 1;?\s*\}/);
});

test('C sha256sum -c nach dem Download und vor dem Entpacken, ohne Aufweichung der &&-Kette', () => {
  const curl = lade.indexOf('curl ');
  const summe = lade.indexOf('sha256sum -c');
  const entpacken = lade.indexOf('tar -x');
  assert.ok(curl >= 0 && summe > curl && entpacken > summe, 'Reihenfolge curl -> sha256sum -c -> tar');
  const zwischen = lade.slice(curl, entpacken);
  assert.equal(/;|\|\|\s*true|\|\|\s*:/.test(zwischen.replace(/"[^"]*"/g, '')), false, 'zwischen Download und Entpacken darf nichts den Fehler verschlucken: ' + zwischen);
  assert.equal(/set \+e/.test(lade), false);
});

test('D Archiv nur von download.blender.org ueber https, ohne unsichere Schalter', () => {
  const urls = lade.match(/https?:\/\/[^\s"]+/g) ?? [];
  assert.ok(urls.length >= 1);
  for (const u of urls) assert.match(u, /^https:\/\/download\.blender\.org\/release\//, u);
  assert.equal(/\s(-k|--insecure)\b/.test(lade), false);
});

test('E Endimage laeuft als Nicht-root, das Archiv bleibt in der Lade-Stufe', () => {
  const user = anweisungen.filter((a) => a.startsWith('USER '));
  assert.ok(user.length >= 1);
  assert.match(user[user.length - 1], /^USER (10001|blender)$/);
  assert.equal(anweisungen.some((a) => /^COPY\s+(?!--from=)/.test(a) && /blender[^\s]*\.tar/.test(a)), false);
  assert.ok(anweisungen.some((a) => /^COPY --from=laden \/opt\/blender \/opt\/blender/.test(a)));
  assert.match(lade, /rm -f \/tmp\/blender\.tar\.xz/);
});
