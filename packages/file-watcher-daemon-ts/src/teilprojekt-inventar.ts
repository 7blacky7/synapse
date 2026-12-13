import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import {constants, createReadStream} from 'node:fs';
import {lstat, mkdir, mkdtemp, open, readdir, readlink, realpath, rename, rm, rmdir, statfs, writeFile} from 'node:fs/promises';
import {homedir, hostname} from 'node:os';
import {kill, pid as eigenePid} from 'node:process';
import path from 'node:path';

const INVENTAR = 'inventar.json';
const INHALT = 'inhalt';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_MANIFEST_BYTES = 5 * 1024 * 1024;
const MAX_DATEIEN = 1000;
const MAX_QUELLBYTES = 32 * 1024 * 1024;

interface Eintrag { pfad: string; groesse: number; sha256: string }
interface Inventar { version: 1; projekt: string; auszug_id: string; angelegt_am: string; dateien: Eintrag[] }
interface Auswahl { projekt: string; auszug_id: string; gruppe?: string; rest?: string }
interface LokalerEintrag { pfad: string; typ?: string; bytes: number; status: 'original' | 'geaendert' | 'hinzugefuegt' | 'fehlt'; stempel: string }

export function teilprojektWurzel(): string {
  return path.join(homedir(), 'synapse-teile');
}

function fehlt(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

function sichererName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..'
    && !/[\\/:*?"<>|\x00-\x1f]/.test(name) && !/[. ]$/.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name);
}

function pruefeAuswahl(a: Auswahl): void {
  if (!sichererName(a.projekt) || a.projekt.startsWith('.') || !UUID.test(a.auszug_id)
      || (a.gruppe !== undefined && !sichererName(a.gruppe))) {
    throw new Error('teilprojekt_auswahl_ungueltig');
  }
}

async function verzeichnis(pfad: string) {
  const stat = await lstat(pfad);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('teilprojekt_verzeichnis_ungueltig');
  if (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0)) {
    throw new Error('teilprojekt_verzeichnis_nicht_privat');
  }
  return stat;
}

async function kanonischerPfad(pfad: string): Promise<string> {
  try {
    return await realpath(pfad);
  } catch (error) {
    if (!fehlt(error)) throw error;
    const oben = path.dirname(pfad);
    if (oben === pfad) throw error;
    // Nur fehlende Komponenten ergänzen, einen nicht auflösbaren Link ablehnen.
    const stat = await lstat(pfad).catch(e => { if (!fehlt(e)) throw e; return null; });
    if (stat) throw error;
    return path.join(await kanonischerPfad(oben), path.basename(pfad));
  }
}

function liegtUnter(wurzel: string, ziel: string): boolean {
  const rel = path.relative(wurzel, ziel);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

/** Im Daemon vor der Ablage und vom CLI vor dem Entfernen aufrufen. Auch inaktive Projekte zählen. */
export async function pruefeTeilprojektWurzel(wurzel: string, ueberwachtePfade: string[]): Promise<void> {
  const stat = await lstat(wurzel).catch(e => { if (!fehlt(e)) throw e; return null; });
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error('teilprojekt_wurzel_ungueltig');
  const ziel = await kanonischerPfad(wurzel);
  for (const roh of ueberwachtePfade) {
    const registriert = await kanonischerPfad(path.resolve(roh)).catch(() => {
      throw new Error('teilprojekt_wurzel_nicht_pruefbar: ' + roh);
    });
    if (liegtUnter(registriert, ziel) || liegtUnter(ziel, registriert)) throw new Error('teilprojekt_wurzel_ueberwacht');
  }
}

function pruefeDateien(dateien: unknown): asserts dateien is Eintrag[] {
  if (!Array.isArray(dateien) || dateien.length === 0 || dateien.length > MAX_DATEIEN) throw new Error('teilprojekt_inventar_ungueltig');
  const eindeutig = new Set<string>();
  let bytes = 0;
  for (const d of dateien) {
    if (typeof d?.pfad !== 'string' || Buffer.byteLength(d.pfad) > 4096 || !d.pfad.split('/').every(sichererName)
        || typeof d.sha256 !== 'string' || !SHA256.test(d.sha256) || !Number.isSafeInteger(d.groesse) || d.groesse < 0
        || eindeutig.has(d.pfad)) throw new Error('teilprojekt_inventar_ungueltig');
    eindeutig.add(d.pfad);
    bytes += d.groesse;
  }
  if (bytes > MAX_QUELLBYTES) throw new Error('teilprojekt_inventar_ungueltig');
}

async function leseInventar(ordner: string, a: Auswahl): Promise<Inventar> {
  await verzeichnis(ordner);
  const win = process.platform === 'win32';
  const datei = path.join(ordner, INVENTAR);
  const vorher = await lstat(datei);
  if (!vorher.isFile() || vorher.nlink !== 1) throw new Error('teilprojekt_inventar_ungueltig');
  const fd = await open(datei, constants.O_RDONLY | (win ? 0 : constants.O_NOFOLLOW));
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.dev !== vorher.dev || stat.ino !== vorher.ino || stat.size > MAX_MANIFEST_BYTES) {
      throw new Error('teilprojekt_inventar_ungueltig');
    }
    const i = JSON.parse(await fd.readFile('utf8')) as Inventar | null;
    if (!i || i.version !== 1 || i.projekt !== a.projekt || i.auszug_id !== a.auszug_id
        || typeof i.angelegt_am !== 'string' || !Number.isFinite(Date.parse(i.angelegt_am))) {
      throw new Error('teilprojekt_inventar_ungueltig');
    }
    pruefeDateien(i.dateien);
    return i;
  } finally {
    await fd.close();
  }
}

function hash(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

// P22-T357: Die lokale Prüfung zählt die belegten Blöcke von Dateien und Inventar.
// Verzeichniseinträge und spätere Installationen kommen hinzu. ENOSPC bleibt möglich.
async function platzAmZiel(ordner: string) {
  const {bavail, bsize} = await statfs(ordner, {bigint: true});
  if (bsize <= 0n || bavail < 0n) throw new Error('teilprojekt_platz_unbekannt');
  return {frei: bavail * bsize, block: bsize};
}

function herkunft(i: Inventar) {
  const manifest = i.dateien.map(d => [d.pfad, d.sha256, d.groesse]);
  return {quelle: 'pg_utf8', manifest_sha256: hash(JSON.stringify([i.projekt, manifest])),
    quellbytes: i.dateien.reduce((summe, d) => summe + d.groesse, 0), dateianzahl: i.dateien.length};
}

// V1/V4: Jeder Aufruf veröffentlicht erst seine eigene Marke. Bei Konkurrenz
// dürfen beide abbrechen, aber nicht beide schreiben. Nur ESRCH auf demselben
// Rechner belegt einen verwaisten Vorgang, weder Alter noch fehlender Heartbeat.
function sperrPrefix(id: string) { return '.sperre-' + id.toLowerCase() + '-'; }
async function belegt(ordner: string, id: string, eigene?: string): Promise<boolean> {
  const prefix = sperrPrefix(id);
  for (const name of await readdir(ordner)) {
    if (!name.startsWith(prefix) || name === eigene) continue;
    const teile = name.slice(prefix.length).split('-');
    const pid = Number(teile[1]);
    if (teile.length !== 3 || teile[0] !== hash(hostname()) || !Number.isSafeInteger(pid) || pid <= 0) return true;
    try {
      kill(pid, 0);
      return true;
    } catch (e) {
      if ((e as {code?: string})?.code !== 'ESRCH') return true;
      if (eigene) await rmdir(path.join(ordner, name)).catch((err: unknown) => { if (!fehlt(err)) throw err; });
    }
  }
  return false;
}

async function mitAuszugssperre<T>(ordner: string, id: string, fn: () => Promise<T>): Promise<T> {
  const marke = await mkdtemp(path.join(ordner, sperrPrefix(id) + hash(hostname()) + '-' + eigenePid + '-'));
  try {
    if (await belegt(ordner, id, path.basename(marke))) throw new Error('teilprojekt_auszug_belegt');
    return await fn();
  } finally { await rmdir(marke); }
}

// Das leere Nachweisverzeichnis bleibt bei unterbrochener Löschung der Daten
// erhalten. Alte mkdtemp-Ordner ohne belegbare Zuordnung nur anzeigen.
function belegName(projekt: string, name: string) {
  return '.zuordnung-' + hash(JSON.stringify([hostname(), projekt, name]));
}

async function beginneVorgang(ordner: string, a: Auswahl, art: 'auszug' | 'entfernt') {
  const rest = await mkdtemp(path.join(ordner, '.' + art + '-' + a.auszug_id + '-'));
  try { await mkdir(path.join(rest, belegName(a.projekt, path.basename(rest))), {mode: 0o700}); }
  catch (error) { await rmdir(rest); throw error; }
  return rest;
}

async function beendeVorgang(rest: string, projekt: string) {
  await rm(path.join(rest, 'daten'), {recursive: true, force: true});
  await rmdir(path.join(rest, belegName(projekt, path.basename(rest))));
  await rmdir(rest);
}

async function pruefeRest(ordner: string, projekt: string, name: string) {
  const treffer = /^\.(auszug|entfernt)-([a-f0-9-]{36})-[a-zA-Z0-9]{6}$/i.exec(name);
  if (!treffer || !UUID.test(treffer[2])) throw new Error('teilprojekt_rest_ohne_zuordnung');
  const rest = path.join(ordner, name);
  const stat = await verzeichnis(rest);
  if (stat.dev !== (await verzeichnis(ordner)).dev) throw new Error('teilprojekt_fremdes_dateisystem');
  const beleg = belegName(projekt, name);
  const namen = await readdir(rest);
  if (!namen.includes(beleg) || namen.some((n: string) => n !== beleg && n !== 'daten')) throw new Error('teilprojekt_rest_ohne_zuordnung');
  const marke = path.join(rest, beleg);
  if ((await verzeichnis(marke)).dev !== stat.dev || (await readdir(marke)).length) throw new Error('teilprojekt_rest_ohne_zuordnung');
  return {art: treffer[1], auszug_id: treffer[2], rest, beleg};
}

const HINWEIS = 'Vor dem Entfernen eigene Tests und Installationen in diesem Auszug beenden.';

/** Der aufrufende Daemon liefert ausschliesslich Bytes des geclaimten, autorisierten Jobs. */
export async function legeTeilprojektAuszugAb(o: {
  wurzel: string; ueberwachtePfade: string[]; projekt: string; auszug_id: string; dateien: Eintrag[];
  liesBytes: (pfad: string) => Promise<Buffer>;
  signal?: AbortSignal; vorFreigabe?: () => Promise<void>;
}): Promise<{ pfad: string }> {
  pruefeAuswahl(o);
  pruefeDateien(o.dateien);
  await pruefeTeilprojektWurzel(o.wurzel, o.ueberwachtePfade);
  const projektOrdner = path.join(o.wurzel, o.projekt);
  for (const ordner of [o.wurzel, projektOrdner]) {
    await mkdir(ordner, {mode: 0o700}).catch(e => { if (e?.code !== 'EEXIST') throw e; });
    await verzeichnis(ordner);
  }
  return mitAuszugssperre(projektOrdner, o.auszug_id, async () => {
    const ziel = path.join(projektOrdner, o.auszug_id);
    if (await lstat(ziel).catch((e: unknown) => { if (!fehlt(e)) throw e; return null; })) throw new Error('teilprojekt_auszug_existiert');
    const rest = await beginneVorgang(projektOrdner, o, 'auszug');
    try {
      const staging = path.join(rest, 'daten');
      await mkdir(staging, {mode: 0o700});
      const inhalt = path.join(staging, INHALT);
      await mkdir(inhalt, {mode: 0o700});
      const i: Inventar = {version: 1, projekt: o.projekt, auszug_id: o.auszug_id, angelegt_am: new Date().toISOString(), dateien: o.dateien};
      const inventar = JSON.stringify(i);
      const inventarBytes = Buffer.byteLength(inventar);
      if (inventarBytes > MAX_MANIFEST_BYTES) throw new Error('teilprojekt_inventar_ungueltig');
      const {frei, block} = await platzAmZiel(staging);
      const belegt = (n: number) => ((BigInt(n) + block - 1n) / block) * block;
      const bedarf = o.dateien.reduce((summe, d) => summe + belegt(d.groesse), belegt(inventarBytes));
      if (bedarf > frei) throw new Error('teilprojekt_platz_fehlt: benoetigt=' + bedarf + ' frei=' + frei);
      for (const d of o.dateien) {
        o.signal?.throwIfAborted();
        const bytes = await o.liesBytes(d.pfad);
        o.signal?.throwIfAborted();
        if (bytes.length !== d.groesse || hash(bytes) !== d.sha256) throw new Error('teilprojekt_quellstand_veraltet');
        const datei = path.join(inhalt, ...d.pfad.split('/'));
        await mkdir(path.dirname(datei), {mode: 0o700, recursive: true});
        await writeFile(datei, bytes, {flag: 'wx', mode: 0o600});
      }
      await writeFile(path.join(staging, INVENTAR), inventar, {flag: 'wx', mode: 0o600});
      await pruefeTeilprojektWurzel(o.wurzel, o.ueberwachtePfade);
      if (await lstat(ziel).catch((e: unknown) => { if (!fehlt(e)) throw e; return null; })) throw new Error('teilprojekt_auszug_existiert');
      await o.vorFreigabe?.();
      o.signal?.throwIfAborted();
      await rename(staging, ziel);
      return {pfad: path.join(ziel, INHALT)};
    } finally { await beendeVorgang(rest, o.projekt); }
  });
}

async function leseDateiHash(datei: string, erwartet: { dev: number; ino: number; size: number; mtimeMs: number }): Promise<string> {
  const win = process.platform === 'win32';
  const fd = await open(datei, constants.O_RDONLY | (win ? 0 : constants.O_NOFOLLOW));
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.dev !== erwartet.dev || stat.ino !== erwartet.ino || stat.size !== erwartet.size || stat.mtimeMs !== erwartet.mtimeMs) {
      throw new Error('teilprojekt_bestand_geaendert');
    }
    const summe = createHash('sha256');
    for await (const chunk of createReadStream(datei, {fd: fd.fd, autoClose: false})) summe.update(chunk);
    const danach = await fd.stat();
    if (danach.size !== stat.size || danach.mtimeMs !== stat.mtimeMs || danach.ctimeMs !== stat.ctimeMs) {
      throw new Error('teilprojekt_bestand_geaendert');
    }
    return summe.digest('hex');
  } finally {
    await fd.close();
  }
}

async function bestand(inhalt: string, i: Pick<Inventar, 'dateien'>, gruppe?: string) {
  const wurzelStat = await verzeichnis(inhalt);
  const ausgewaehlt = (p: string) => gruppe === undefined || p === gruppe || p.startsWith(gruppe + '/');
  const originale = new Map(i.dateien.filter(d => ausgewaehlt(d.pfad)).map(d => [d.pfad, d]));
  const zeilen: LokalerEintrag[] = [];
  const gruppen: Record<string, { bytes: number; dateien: number }> = Object.create(null);

  async function besuche(pfad: string): Promise<void> {
    const datei = path.join(inhalt, ...pfad.split('/'));
    const stat = await lstat(datei);
    if (stat.dev !== wurzelStat.dev) throw new Error('teilprojekt_fremdes_dateisystem');
    const original = originale.get(pfad);
    originale.delete(pfad);
    const stempel = [stat.dev, stat.ino, stat.mode, stat.mtimeMs, stat.ctimeMs, stat.size].join(':');
    if (stat.isDirectory()) {
      zeilen.push({pfad, bytes: 0, status: original ? 'geaendert' : 'original', stempel});
      for (const name of (await readdir(datei)).sort()) await besuche(pfad + '/' + name);
      return;
    }
    // V3: Auch ein liegengebliebener Socket oder eine FIFO darf nie geöffnet werden.
    const typ = stat.isFile() || stat.isSymbolicLink() ? undefined
      : stat.isFIFO() ? 'fifo' : stat.isSocket() ? 'socket'
      : stat.isBlockDevice() ? 'blockgeraet' : stat.isCharacterDevice() ? 'zeichengeraet' : 'sonstige';
    const inhaltHash = stat.isSymbolicLink() ? hash(await readlink(datei))
      : stat.isFile() && original && stat.size === original.groesse ? await leseDateiHash(datei, stat) : '';
    const status = original ? (stat.isFile() && original.sha256 === inhaltHash ? 'original' : 'geaendert') : 'hinzugefuegt';
    zeilen.push({pfad, typ, bytes: stat.size, status, stempel: stempel + ':' + inhaltHash});
    const g = gruppen[pfad.split('/')[0]];
    g.bytes += stat.size;
    g.dateien++;
  }

  for (const name of (await readdir(inhalt)).sort()) {
    if (gruppe !== undefined && name !== gruppe) continue;
    gruppen[name] = {bytes: 0, dateien: 0};
    await besuche(name);
  }
  for (const pfad of originale.keys()) zeilen.push({pfad, bytes: 0, status: 'fehlt', stempel: ''});
  const sonderdateien = zeilen.filter(z => z.typ).map(({pfad, typ, status}) => ({pfad, typ, status}));
  return {zeilen, gruppen, sonderdateien, bytes: Object.values(gruppen).reduce((summe, g) => summe + g.bytes, 0)};
}

/** Nicht verwaltete Ordner sind sichtbar als Fehler, aber nie als löschbare Auszüge. */
export async function listeTeilprojektAuszuege(wurzel: string) {
  const projekte = await verzeichnis(wurzel).then(() => readdir(wurzel)).catch(e => { if (!fehlt(e)) throw e; return []; });
  const auszuege = [];
  const reste = [];
  const fehler = [];
  for (const projekt of projekte.sort()) {
    if (!sichererName(projekt) || projekt.startsWith('.')) continue;
    const projektOrdner = path.join(wurzel, projekt);
    try {
      await verzeichnis(projektOrdner);
      for (const name of (await readdir(projektOrdner)).sort()) {
        if (name.startsWith('.entfernt-') || name.startsWith('.auszug-')) {
          try {
            const {art, auszug_id} = await pruefeRest(projektOrdner, projekt, name);
            const aktiv = await belegt(projektOrdner, auszug_id);
            reste.push({projekt, name, art, auszug_id, status: aktiv ? 'belegt' : 'bereinigung_offen'});
          } catch (e) {
            fehler.push({projekt, name, fehler: (e as Error).message});
          }
          continue;
        }
        if (!UUID.test(name)) continue;
        try {
          const ordner = path.join(projektOrdner, name);
          const i = await leseInventar(ordner, {projekt, auszug_id: name});
          const inhalt = path.join(ordner, INHALT);
          const {gruppen, bytes, sonderdateien} = await bestand(inhalt, i);
          auszuege.push({projekt, auszug_id: name, angelegt_am: i.angelegt_am, ...herkunft(i), pfad: inhalt, bytes, gruppen, sonderdateien});
        } catch (e) {
          fehler.push({projekt, name, fehler: (e as Error).message});
        }
      }
    } catch (e) {
      fehler.push({projekt, fehler: (e as Error).message});
    }
  }
  // Inventar bleibt auch bei fehlender Kapazitätsauskunft lesbar. Vor dem
  // ersten Auszug zählt der Elternordner, vor dem Abruf erneut das echte Ziel.
  const platz = await platzAmZiel(wurzel).catch((err: unknown) =>
    fehlt(err) ? platzAmZiel(path.dirname(wurzel)) : null).catch(() => null);
  const freie_bytes = platz ? Number(platz.frei > BigInt(Number.MAX_SAFE_INTEGER)
    ? BigInt(Number.MAX_SAFE_INTEGER) : platz.frei) : null;
  return {hostname: hostname(), freie_bytes, auszuege, reste, fehler};
}

export async function entferneTeilprojektAuszug(wurzel: string, a: Auswahl, bestaetigung?: string) {
  pruefeAuswahl(a);
  await verzeichnis(wurzel);
  const projektOrdner = path.join(wurzel, a.projekt);
  await verzeichnis(projektOrdner);
  return mitAuszugssperre(projektOrdner, a.auszug_id, async () => {
    if (a.rest === undefined) return entferneFertigenAuszug(projektOrdner, a, bestaetigung);
    if (a.gruppe !== undefined) throw new Error('teilprojekt_auswahl_ungueltig');
    const {auszug_id, rest, beleg} = await pruefeRest(projektOrdner, a.projekt, a.rest);
    if (auszug_id !== a.auszug_id) throw new Error('teilprojekt_rest_ohne_zuordnung');
    const {bytes, zeilen, sonderdateien} = await bestand(rest, {dateien: []});
    const code = hash(JSON.stringify([rest, zeilen]));
    if (bestaetigung === undefined) return {
      entfernt: false, hostname: hostname(), ziel: rest, bytes, sonderdateien, bestaetigung: code,
      dateien: zeilen.filter(z => z.pfad !== beleg).map(z => z.pfad), hinweis: HINWEIS,
    };
    if (code !== bestaetigung) throw new Error('teilprojekt_vorschau_veraltet');
    await beendeVorgang(rest, a.projekt);
    return {entfernt: true, hostname: hostname(), ziel: rest, bytes};
  });
}

async function entferneFertigenAuszug(projektOrdner: string, a: Auswahl, bestaetigung?: string) {
  const ordner = path.join(projektOrdner, a.auszug_id);
  const i = await leseInventar(ordner, a);
  const fremdeEintraege = (await readdir(ordner)).filter(name => name !== INVENTAR && name !== INHALT);
  if (fremdeEintraege.length) throw new Error('teilprojekt_fremde_eintraege_neben_inhalt');
  const inhalt = path.join(ordner, INHALT);
  const dev = (await verzeichnis(projektOrdner)).dev;
  if ((await verzeichnis(ordner)).dev !== dev || (await verzeichnis(inhalt)).dev !== dev) {
    throw new Error('teilprojekt_fremdes_dateisystem');
  }
  const {zeilen, gruppen, bytes, sonderdateien} = await bestand(inhalt, i, a.gruppe);
  if (a.gruppe && !(a.gruppe in gruppen)) throw new Error('teilprojekt_gruppe_fehlt');
  const ziel = a.gruppe ? path.join(inhalt, a.gruppe) : ordner;
  const code = hash(JSON.stringify([ziel, i, zeilen]));
  const hinzugefuegt = zeilen.filter(z => z.status === 'hinzugefuegt');
  const vorschau = {
    hostname: hostname(), ziel, gruppen, bytes, sonderdateien, bestaetigung: code,
    hinweis: HINWEIS,
    veraenderte_dateien: zeilen.filter(z => z.status === 'geaendert' || z.status === 'fehlt').map(({pfad, status}) => ({pfad, status})),
    hinzugefuegte_dateien: hinzugefuegt.slice(0, 100).map(z => z.pfad),
    hinzugefuegte_anzahl: hinzugefuegt.length,
  };
  if (bestaetigung === undefined) return {entfernt: false, ...vorschau};
  if (bestaetigung !== code) throw new Error('teilprojekt_vorschau_veraltet');

  // Gleichzeitige Aufrufe dürfen nie einen neuen Ordner am ursprünglichen Pfad rekursiv löschen.
  const ablage = await beginneVorgang(projektOrdner, a, 'entfernt');
  try {
    await rename(ziel, path.join(ablage, 'daten'));
  } catch (error) {
    await rmdir(path.join(ablage, belegName(a.projekt, path.basename(ablage))));
    await rmdir(ablage);
    throw error;
  }
  await beendeVorgang(ablage, a.projekt);
  return {entfernt: true, hostname: hostname(), ziel, bytes};
}
