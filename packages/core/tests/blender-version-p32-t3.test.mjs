// P32-T3 (ahorn 38938/V1): Versionserkennung. Reine Funktionen und Kopf-Lesen, kein Blender, keine Datenbank. Lauf in der Testphase (T13).
import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import * as zlib from 'node:zlib';
import { randomBytes } from 'node:crypto';
import {
  leseBlenderDateiKopf, parseBlenderDateiKopf, waehleBlenderVersion, pruefeBlenderVersionEinstellung, pruefeBlendAusgabe, vergleicheBlenderSerie,
} from '../dist/services/blender-version.js';

const neu = (v) => Buffer.from('BLENDER17-01v' + v);
const alt = (v) => Buffer.from('BLENDER_v' + v);
const quelle = (buf) => ({ size: buf.length, readRange: async (o, l) => buf.subarray(o, o + l) });
const zstd = typeof zlib.zstdCompressSync === 'function';

test('Kopf: neu 5.1, alt 4.5 und 2.93, Serie wird aus der Versionszahl gebildet', () => {
  assert.equal(parseBlenderDateiKopf(neu('0501')).kopf.serie, '5.1');
  assert.equal(parseBlenderDateiKopf(alt('405')).kopf.serie, '4.5');
  assert.equal(parseBlenderDateiKopf(alt('293')).kopf.serie, '2.93');
});

test('Kopf: kein BLENDER, unbekannte Formatversion, kaputte Ziffern -> Fehler statt Raten', () => {
  assert.equal(parseBlenderDateiKopf(Buffer.from('PK\u0003\u0004 kein blend 12345')).code, 'kein_blend_kopf');
  assert.equal(parseBlenderDateiKopf(Buffer.from('BLENDER17-02v0501')).code, 'kopf_unbekannt');
  assert.equal(parseBlenderDateiKopf(Buffer.from('BLENDER17-01v05x1')).code, 'kopf_unbekannt');
  assert.equal(parseBlenderDateiKopf(Buffer.from('BLENDER_x405')).code, 'kopf_unbekannt');
});

test('Version: Datei 4.5 ok (5.1.1), Datei 5.1 ok, Datei 5.2 Fehler, Datei ohne Kopf -> Standard', () => {
  const k = (s) => ({ format: 'neu', version_zahl: 0, serie: s, komprimierung: 'keine' });
  assert.deepEqual(waehleBlenderVersion({ kopf: k('4.5') }), { ok: true, version: '5.1.1', serie: '5.1', datei_serie: '4.5', quelle: 'dateikopf' });
  assert.equal(waehleBlenderVersion({ kopf: k('5.1') }).ok, true);
  assert.equal(waehleBlenderVersion({ kopf: k('5.2') }).code, 'datei_neuer_als_blender');
  assert.equal(waehleBlenderVersion({}).quelle, 'standard');
});

test('Einstellung: aelter als die Datei abgelehnt, ungueltig, nicht installiert; beim Setzen und beim Auftrag', () => {
  const k = (s) => ({ format: 'neu', version_zahl: 0, serie: s, komprimierung: 'keine' });
  assert.equal(waehleBlenderVersion({ einstellung: '4.5', kopf: k('5.1') }).code, 'einstellung_aelter_als_datei');
  assert.equal(waehleBlenderVersion({ einstellung: 'neueste' }).code, 'einstellung_ungueltig');
  assert.equal(waehleBlenderVersion({ einstellung: '4.5', kopf: k('4.0') }).code, 'version_nicht_installiert');
  assert.equal(waehleBlenderVersion({ einstellung: '5.1', kopf: k('4.5') }).quelle, 'einstellung');
  assert.equal(pruefeBlenderVersionEinstellung('4.5', '5.1').code, 'einstellung_aelter_als_datei');
  assert.equal(pruefeBlenderVersionEinstellung('5.1', '4.5').ok, true);
  assert.equal(pruefeBlenderVersionEinstellung('5.1', null).ok, true);
});

test('C6: keine .blend-Ausgabe in S1', () => {
  assert.equal(pruefeBlendAusgabe('5.1', '4.5').erlaubt, false);
  assert.equal(pruefeBlendAusgabe('5.1', null).code, 'blend_ausgabe_gesperrt');
  assert.ok(vergleicheBlenderSerie('5.1', '5.2') < 0 && vergleicheBlenderSerie('5.10', '5.9') > 0 && Number.isNaN(vergleicheBlenderSerie('x', '5.1')));
});

test('Kopf lesen: unkomprimiert und gzip', async () => {
  const roh = Buffer.concat([neu('0501'), randomBytes(4096)]);
  assert.equal((await leseBlenderDateiKopf(quelle(roh))).kopf.serie, '5.1');
  const gz = zlib.gzipSync(Buffer.concat([alt('293'), randomBytes(4096)]));
  const r = await leseBlenderDateiKopf(quelle(gz));
  assert.equal(r.kopf.serie, '2.93');
  assert.equal(r.kopf.komprimierung, 'gzip');
});

test('V1 Fixture 1: zstd mit erstem Frame ueber 256 KiB KOMPRIMIERT (unkomprimierbarer Inhalt)', { skip: !zstd }, async () => {
  const frame = zlib.zstdCompressSync(Buffer.concat([neu('0501'), randomBytes(600 * 1024)]));
  assert.ok(frame.length > 256 * 1024, 'Fixture muss ueber 256 KiB komprimiert sein: ' + frame.length);
  const r = await leseBlenderDateiKopf(quelle(frame));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.kopf.serie, r.kopf.komprimierung], ['5.1', 'zstd']);
});

test('V1 Fixture 2: zstd mit erstem Frame ueber 1 MiB ENTPACKT (Nullen)', { skip: !zstd }, async () => {
  const frame = zlib.zstdCompressSync(Buffer.concat([neu('0501'), Buffer.alloc(3 * 1024 * 1024)]));
  const r = await leseBlenderDateiKopf(quelle(frame));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.kopf.serie, '5.1');
});

test('V1: gzip mit grossem Inhalt wird ebenfalls nach 17 Byte beendet; abgeschnittene/kaputte Daten -> Fehler', async () => {
  const gz = zlib.gzipSync(Buffer.concat([neu('0501'), Buffer.alloc(3 * 1024 * 1024)]));
  assert.equal((await leseBlenderDateiKopf(quelle(gz))).kopf.serie, '5.1');
  const kaputt = Buffer.concat([Buffer.from([0x1f, 0x8b, 8, 0]), randomBytes(200)]);
  assert.equal((await leseBlenderDateiKopf(quelle(kaputt))).code, 'entpacken_fehlgeschlagen');
});
