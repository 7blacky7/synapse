// P32-T4 Teil 2 (ahorn-Pruefung 5c2f5595, R1-R10): Runner und Tar-Hilfen gegen einen FAKE-Docker. Der Fake verhaelt sich wie der echte docker-modem:
// demuxStream ruft nur write() auf, beendet aus/err NICHT und beachtet keinen Rueckstau; ein beendeter Container schliesst den attach-Strom, spaetere
// Schreibzugriffe auf stdin scheitern mit EPIPE. Kein Docker, kein Blender, keine Datenbank. Lauf erst in der Testphase (gebuendelt).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { Duplex, Readable } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as tar from 'tar-stream';
import { baueBlenderAuftrag, BLENDER_LIMITS } from '@synapse/core';
import {
  blenderContainerOptionen, fuehreBlenderAuftragAus, raeumeBlenderAltlastenAuf, BLENDER_CONTAINER_LABEL, BLENDER_INSTANZ_LABEL,
} from '../dist/services/blender-bruecke-lauf.js';
import { baueEingabeTar, leseErgebnisTar } from '../dist/services/blender-tar.js';

const IMAGE = 'synapse-blender:5.1.1';
const JOB = 'a1b2c3d4-0000-4000-8000-000000000001';
const MIB = 1024 * 1024;
const arbeit = await mkdtemp(path.join(tmpdir(), 'synapse-t4-lauf-'));
test.after(async () => { await rm(arbeit, { recursive: true, force: true }); });

const sha = (b) => createHash('sha256').update(b).digest('hex');
const auftrag = (teil = {}) => ({ ...baueBlenderAuftrag({ operation: 'info', file_path: 'assets/szene/modell.blend' }, JOB), ...teil });
const rahmen = (typ, buf) => { const h = Buffer.alloc(8); h[0] = typ; h.writeUInt32BE(buf.length, 4); return Buffer.concat([h, buf]); };

/** Eingabedatei; die Quelle laesst sich nicht selbst aufraeumen (autoDestroy aus), damit der Test sieht, ob der Runner sie schliesst. */
function datei(pfad, inhalt, shaAbweichend) {
  const buf = Buffer.isBuffer(inhalt) ? inhalt : Buffer.from(inhalt);
  const d = { pfad, groesse: buf.length, sha256: shaAbweichend ?? sha(buf), quellen: [] };
  d.oeffne = () => {
    const q = new Readable({ autoDestroy: false, read() { this.push(buf); this.push(null); } });
    d.quellen.push(q);
    return q;
  };
  return d;
}

async function tarBytes(eintraege) {
  const pack = tar.pack();
  const stuecke = [];
  const gelesen = (async () => { for await (const c of pack) stuecke.push(c); })();
  for (const e of eintraege) {
    await new Promise((res, rej) => pack.entry({ name: e.name, type: e.type ?? 'file', linkname: e.linkname, mode: 0o644 }, e.inhalt ?? Buffer.alloc(0), (err) => (err ? rej(err) : res())));
  }
  pack.finalize();
  await gelesen;
  return Buffer.concat(stuecke);
}

async function liesTar(buf) {
  const m = new Map();
  const ex = tar.extract();
  ex.on('entry', (h, s, next) => { const cs = []; s.on('data', (c) => cs.push(c)); s.on('end', () => { m.set(h.name, Buffer.concat(cs)); next(); }); });
  await new Promise((res, rej) => { ex.on('finish', res); ex.on('error', rej); ex.end(buf); });
  return m;
}

class FakeStrom extends Duplex {
  constructor(c) { super(); this.c = c; this.pausen = 0; this.eingabe = []; }
  _read() { /* Daten kommen per push() */ }
  _write(chunk, _e, cb) {
    if (this.c.beendet) return cb(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    this.eingabe.push(chunk); cb();
  }
  _final(cb) { this.c.stdinEnde(Buffer.concat(this.eingabe)); cb(); }
  pause() { this.pausen++; return super.pause(); }
}

/**
 * Fake-Docker. skript(ctx) laeuft nach start(): ctx.eingabe() liefert das komplette stdin-Tar (erst nach Ende von stdin), ctx.stdout/stderr schreiben
 * Docker-Rahmen (8-Byte-Kopf), ctx.ende(code) beendet den Container und schliesst den Strom (end), ohne dass demuxStream aus/err beendet.
 */
function fakeDocker(skript, opt = {}) {
  const log = { optionen: null, erzeugt: 0, entfernt: 0, getoetet: 0, blenderGestartet: false, eingabeDateien: [], filter: null, strom: null };
  const c = { beendet: false, strom: null };
  const stdinPromise = new Promise((r) => { c.stdinEnde = r; });
  let endeAufloesen;
  const endet = new Promise((r) => { endeAufloesen = r; });
  const beende = (code) => { if (c.beendet) return; c.beendet = true; c.strom?.push(null); endeAufloesen({ StatusCode: code }); };
  const schreibe = (typ) => (buf) => { for (let i = 0; i < buf.length || i === 0; i += 32768) { if (c.beendet) return; c.strom.push(rahmen(typ, buf.subarray(i, i + 32768))); if (buf.length === 0) break; } };
  const ctx = { log, eingabe: () => stdinPromise, stdout: schreibe(1), stderr: schreibe(2), ende: beende };
  const container = {
    async attach() { if (opt.attachFehler) throw new Error('attach kaputt'); c.strom = new FakeStrom(c); log.strom = c.strom; return c.strom; },
    async start() { setImmediate(() => { Promise.resolve(skript(ctx)).catch(() => beende(99)); }); },
    async wait() { return opt.waitHaengt ? new Promise(() => undefined) : endet; },
    async kill() { log.getoetet++; if (!opt.killIgnorieren) beende(137); },
    async remove() { log.entfernt++; },
  };
  const docker = {
    modem: {
      demuxStream(strom, out, err) {
        let rest = Buffer.alloc(0);
        strom.on('data', (chunk) => {
          rest = Buffer.concat([rest, chunk]);
          while (rest.length >= 8) {
            const n = rest.readUInt32BE(4);
            if (rest.length < 8 + n) break;
            (rest[0] === 1 ? out : err).write(rest.subarray(8, 8 + n));
            rest = rest.subarray(8 + n);
          }
        });
      },
    },
    async createContainer(o) { log.optionen = o; log.erzeugt++; return container; },
    async listContainers(o) { log.filter = o; return [{ Id: 'abc123def456abc789' }]; },
    getContainer() { return { remove: async () => { log.entfernt++; } }; },
  };
  return { docker, log };
}

/** Wie lauf.sh: erst das ganze stdin-Tar lesen; ohne .auftrag.json kein Blender (Exit 65); dann Ergebnis-Tar auf stdout. */
const blender = (ergebnis, code = 0, haengt = false) => async (ctx) => {
  const dateien = await liesTar(await ctx.eingabe());
  if (!dateien.has('.auftrag.json')) { ctx.stderr(Buffer.from('lauf.sh: .auftrag.json fehlt\n')); return ctx.ende(65); }
  ctx.log.blenderGestartet = true;
  ctx.log.eingabeDateien = [...dateien.keys()];
  ctx.stderr(Buffer.from('Blender 5.1.1\n'));
  ctx.stdout(await tarBytes(ergebnis));
  if (!haengt) ctx.ende(code);
};
const OK_JSON = { name: 'ergebnis.json', inhalt: Buffer.from('{"ok":true}') };
const lauf = (a, dateien, docker, extra = {}) => fuehreBlenderAuftragAus(a, dateien, { image: IMAGE, docker, arbeitsVerz: arbeit, ...extra });

test('R1/R3 Erfolg: Datei mit sha256, Projektpfade + Auftrag zuletzt im Eingabe-Tar, kein Warten auf die Ausgabefrist, Container entfernt', async () => {
  const png = Buffer.from('PNG-BYTES');
  const { docker, log } = fakeDocker(blender([OK_JSON, { name: './vorschau.png', inhalt: png }]));
  const r = await lauf(auftrag(), [datei('assets/szene/modell.blend', 'BLEND'), datei('assets/texturen/a.png', 'x')], docker);
  try {
    assert.equal(r.ok, true, r.fehler ?? '');
    assert.equal(r.exitCode, 0);
    assert.ok(r.dauer_ms < 5000, 'ohne Ende der Ausgabestroeme (R1) wuerde die 10-s-Frist abwarten: ' + r.dauer_ms);
    const v = r.dateien.find((d) => d.pfad === 'vorschau.png');
    assert.equal(v.sha256, sha(png));
    assert.deepEqual(await readFile(v.datei), png);
    assert.match(r.stderr, /Blender 5\.1\.1/);
    assert.deepEqual(log.eingabeDateien, ['assets/szene/modell.blend', 'assets/texturen/a.png', '.auftrag.json']);
    assert.ok(log.entfernt >= 1);
  } finally { await r.aufraeumen(); }
});

test('R3 falsche Eingabe-sha256: Blender startet nicht, Quelle geschlossen (R5), Container entfernt', async () => {
  const { docker, log } = fakeDocker(blender([OK_JSON]));
  const schlecht = datei('assets/szene/modell.blend', 'BLEND', sha('etwas anderes'));
  const r = await lauf(auftrag(), [schlecht, datei('assets/b.png', 'b')], docker);
  try {
    assert.equal(r.ok, false);
    assert.match(r.fehler, /^eingabe: sha256_abweichend/);
    assert.equal(log.blenderGestartet, false);
    assert.ok(log.getoetet >= 1);
    assert.ok(log.entfernt >= 1);
    assert.ok(schlecht.quellen.every((q) => q.destroyed), 'Quelle (Share-Datei) muss geschlossen sein');
  } finally { await r.aufraeumen(); }
});

test('R3/R10 Zeitlimit: Container wird beendet, abbruch=zeit, entfernt', async () => {
  const { docker, log } = fakeDocker(blender([OK_JSON], 0, true));
  const r = await lauf(auftrag({ sekunden: 0.3 }), [datei('assets/szene/modell.blend', 'B')], docker);
  try {
    assert.equal(r.ok, false);
    assert.equal(r.abbruch, 'zeit');
    assert.ok(log.getoetet >= 1 && log.entfernt >= 1);
  } finally { await r.aufraeumen(); }
});

test('R3 Abbruch ueber Signal: abbruch=abbruch, entfernt', async () => {
  const { docker, log } = fakeDocker(blender([OK_JSON], 0, true));
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 150);
  const r = await lauf(auftrag(), [datei('assets/szene/modell.blend', 'B')], docker, { signal: ac.signal });
  try {
    assert.equal(r.ok, false);
    assert.equal(r.abbruch, 'abbruch');
    assert.ok(log.entfernt >= 1);
  } finally { await r.aufraeumen(); }
});

test('R3/R6 Ergebnis mit Link: Lauf scheitert und der Container wird SOFORT beendet (nicht erst zum Zeitlimit)', async () => {
  const { docker, log } = fakeDocker(blender([OK_JSON, { name: 'x', type: 'symlink', linkname: '/etc/passwd' }], 0, true));
  const r = await lauf(auftrag(), [datei('assets/szene/modell.blend', 'B')], docker);
  try {
    assert.equal(r.ok, false);
    assert.match(r.fehler, /^ergebnis: .*Nur Dateien und Verzeichnisse/);
    assert.ok(r.dauer_ms < 5000);
    assert.ok(log.getoetet >= 1 && log.entfernt >= 1);
  } finally { await r.aufraeumen(); }
});

test('R3 Ergebnis mit ../ im Namen wird abgewiesen', async () => {
  const { docker } = fakeDocker(blender([OK_JSON, { name: '../evil.txt', inhalt: Buffer.from('x') }], 0, true));
  const r = await lauf(auftrag(), [datei('assets/szene/modell.blend', 'B')], docker);
  try {
    assert.equal(r.ok, false);
    assert.match(r.fehler, /^ergebnis: .*\.\./);
    assert.equal(r.dateien.length, 0);
  } finally { await r.aufraeumen(); }
});

test('R3 zu viele Ergebnisdateien werden abgewiesen', async () => {
  const viele = [OK_JSON];
  for (let i = 0; i <= BLENDER_LIMITS.ausgabeMaxDateien; i++) viele.push({ name: 'f' + i + '.txt', inhalt: Buffer.from('x') });
  const { docker } = fakeDocker(blender(viele, 0, true));
  const r = await lauf(auftrag(), [datei('assets/szene/modell.blend', 'B')], docker);
  try {
    assert.equal(r.ok, false);
    assert.match(r.fehler, /Zu viele Ergebnisdateien/);
  } finally { await r.aufraeumen(); }
});

test('R3 Container endet frueh, waehrend noch Eingabe laeuft (EPIPE auf stdin): kein Absturz, kein Haengen, Container entfernt', async () => {
  const { docker, log } = fakeDocker(async (ctx) => { ctx.stderr(Buffer.from('kein Platz\n')); ctx.ende(64); });
  const gross = Buffer.alloc(3 * MIB, 7);
  const r = await lauf(auftrag(), [datei('assets/szene/modell.blend', gross), datei('assets/zwei.bin', gross)], docker);
  try {
    assert.equal(r.ok, false);
    assert.equal(r.exitCode, 64);
    assert.ok(log.entfernt >= 1);
  } finally { await r.aufraeumen(); }
});

test('R3 Container wird auch entfernt, wenn attach scheitert', async () => {
  const { docker, log } = fakeDocker(blender([OK_JSON]), { attachFehler: true });
  const r = await lauf(auftrag(), [datei('assets/szene/modell.blend', 'B')], docker);
  try {
    assert.equal(r.ok, false);
    assert.match(r.fehler, /^container: /);
    assert.ok(log.entfernt >= 1);
  } finally { await r.aufraeumen(); }
});

test('R4 Rueckstau: grosses Ergebnis haelt den attach-Strom an und kommt trotzdem vollstaendig an', async () => {
  const gross = Buffer.alloc(6 * MIB, 3);
  const { docker, log } = fakeDocker(blender([OK_JSON, { name: 'gross.bin', inhalt: gross }]));
  const r = await lauf(auftrag(), [datei('assets/szene/modell.blend', 'B')], docker);
  try {
    assert.equal(r.ok, true, r.fehler ?? '');
    assert.ok(log.strom.pausen > 0, 'attach-Strom muss angehalten worden sein');
    assert.equal(r.dateien.find((d) => d.pfad === 'gross.bin').sha256, sha(gross));
  } finally { await r.aufraeumen(); }
});

test('R7 Exit 0 ohne ergebnis.json ist KEIN Erfolg', async () => {
  const { docker } = fakeDocker(blender([{ name: 'nur.txt', inhalt: Buffer.from('x') }]));
  const r = await lauf(auftrag(), [datei('assets/szene/modell.blend', 'B')], docker);
  try {
    assert.equal(r.ok, false);
    assert.equal(r.fehler, 'ergebnis_json_fehlt');
  } finally { await r.aufraeumen(); }
});

test('R7 Blender-Exit-Code 3 (Python-Fehler) ist ein Fehler', async () => {
  const { docker } = fakeDocker(blender([OK_JSON], 3));
  const r = await lauf(auftrag(), [datei('assets/szene/modell.blend', 'B')], docker);
  try {
    assert.equal(r.ok, false);
    assert.equal(r.fehler, 'blender_exit_3');
  } finally { await r.aufraeumen(); }
});

test('R10 container.wait() haengt (kill wird ignoriert): Frist = Zeitlimit + Reserve, danach entfernt', async () => {
  const { docker, log } = fakeDocker(blender([OK_JSON], 0, true), { waitHaengt: true, killIgnorieren: true });
  const r = await lauf(auftrag({ sekunden: 0.1 }), [datei('assets/szene/modell.blend', 'B')], docker, { waitReserveSekunden: 0.2 });
  try {
    assert.equal(r.ok, false);
    assert.equal(r.abbruch, 'zeit');
    assert.ok(r.dauer_ms < 15000);
    assert.ok(log.entfernt >= 1);
  } finally { await r.aufraeumen(); }
});

test('R2/R3 Container-Optionen fest: kein Netz, nur lesbare Wurzel, kein Root, keine Rechte, kein Bind-Mount, KEIN Container-Log, Instanz-Label', () => {
  const o = blenderContainerOptionen(auftrag(), { image: IMAGE, instanz: 'test-api' });
  const h = o.HostConfig;
  assert.equal(h.NetworkMode, 'none');
  assert.equal(o.NetworkDisabled, true);
  assert.equal(h.ReadonlyRootfs, true);
  assert.deepEqual(h.CapDrop, ['ALL']);
  assert.ok(h.SecurityOpt.includes('no-new-privileges'));
  assert.equal(h.LogConfig.Type, 'none');
  assert.equal(h.RestartPolicy.Name, 'no');
  assert.equal(h.AutoRemove, false);
  assert.ok(!h.Privileged && !h.Binds && !h.Devices && !h.PidMode && !h.IpcMode);
  assert.equal(o.User, '10001:10001');
  assert.equal(h.PidsLimit, BLENDER_LIMITS.pids);
  assert.equal(h.Memory, BLENDER_LIMITS.speicherMb * MIB);
  assert.equal(h.MemorySwap, h.Memory);
  assert.deepEqual(o.Cmd, ['/opt/synapse/lauf.sh']);
  assert.equal(o.Labels[BLENDER_CONTAINER_LABEL], '1');
  assert.equal(o.Labels[BLENDER_INSTANZ_LABEL], 'test-api');
});

test('R8 Aufraeumen nach Neustart filtert nach Label UND Instanz', async () => {
  const { docker, log } = fakeDocker(blender([OK_JSON]));
  const r = await raeumeBlenderAltlastenAuf(null, docker, 'test-api');
  assert.deepEqual(log.filter.filters.label, ['synapse.blender=1', 'synapse.blender.instanz=test-api']);
  assert.equal(r.container, 1);
  assert.deepEqual(r.fehler, []);
});

async function sammle(strom) { const s = []; for await (const c of strom) s.push(c); return Buffer.concat(s); }

test('R9 Eingabe: A.png neben a.png erlaubt, tiefe Pfade (30) erlaubt, Auftrag steht ZULETZT', async () => {
  const tief = Array.from({ length: 29 }, (_, i) => 'd' + i).join('/') + '/x.png';
  const m = await liesTar(await sammle(baueEingabeTar([datei('assets/a.png', '1'), datei('assets/A.png', '2'), datei(tief, '3')], '{"x":1}', { maxBytes: MIB, maxDateien: 10 })));
  assert.deepEqual([...m.keys()], ['assets/a.png', 'assets/A.png', tief, '.auftrag.json']);
});

test('R9 Eingabe: exakt doppelter Pfad, zu tiefer Pfad (41) und der Name .auftrag.json werden abgewiesen', async () => {
  const f = (dateien, code) => assert.rejects(sammle(baueEingabeTar(dateien, '{}', { maxBytes: MIB, maxDateien: 10 })), (e) => e.code === code);
  await f([datei('a/b.blend', '1'), datei('a/b.blend', '1')], 'name_doppelt');
  await f([datei(Array.from({ length: 40 }, (_, i) => 'd' + i).join('/') + '/x.png', '1')], 'name_zu_tief');
  await f([datei('.auftrag.json', '1')], 'name_reserviert');
});

test('R5 Eingabe: bei Pruefsummenfehler wird die Quelle geschlossen, der Strom endet mit dem Fehler', async () => {
  const schlecht = datei('assets/a.png', 'abc', sha('x'));
  await assert.rejects(sammle(baueEingabeTar([schlecht], '{}', { maxBytes: MIB, maxDateien: 10 })), (e) => e.code === 'sha256_abweichend');
  assert.ok(schlecht.quellen.every((q) => q.destroyed));
});

test('R3 Ergebnis-Tar: zu grosse Gesamtgroesse und zu grosse Einzeldatei werden abgewiesen', async () => {
  const bytes = await tarBytes([{ name: 'a.bin', inhalt: Buffer.alloc(100, 1) }]);
  await assert.rejects(leseErgebnisTar(Readable.from([bytes]), path.join(arbeit, 'g1'), { maxBytes: 10, maxDateien: 5 }), (e) => e.code === 'ausgabe_zu_gross');
  await assert.rejects(leseErgebnisTar(Readable.from([bytes]), path.join(arbeit, 'g2'), { maxBytes: MIB, maxDateien: 5, maxDateiBytes: 50 }), (e) => e.code === 'datei_zu_gross');
});
