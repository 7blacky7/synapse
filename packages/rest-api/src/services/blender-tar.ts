/**
 * P32-T4 Teil 2 (Probe C2): Tar-Hilfen des Blender-Runners. Eingabe und Ergebnis laufen als Tar ueber stdin/stdout des Containers:
 *  - baueEingabeTar: Eingabebaum UNTER SEINEN PROJEKTPFADEN (ahorn C3) + .auftrag.json ZULETZT. Jede Datei wird beim Uebergeben gegen Groesse und sha256 des
 *    Asset-Index geprueft; weicht sie ab, bricht der Strom ab. Weil .auftrag.json erst nach allen Dateien kommt, fehlt sie in jedem abgebrochenen Tar:
 *    lauf.sh endet dann mit 65 und Blender startet nie (auch wenn tar das abgeschnittene Archiv sonst ohne Fehler liest).
 *  - leseErgebnisTar: das Tar aus dem Container ist UNGEPRUEFT (B7): nur Dateien und Verzeichnisse (kein Link, kein Geraet), saubere Namen
 *    (kein .., kein Backslash, kein NUL, keine Doppelten), Grenzen fuer Dateizahl und Bytes waehrend des Lesens. Geschrieben wird in ein
 *    uebergebenes Verzeichnis, nie ins Projekt; die Ablage als Asset macht die Synapse-Seite nach weiterer Pruefung (T10).
 */
import * as tar from 'tar-stream';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { BLENDER_AUFTRAG_DATEI } from '@synapse/core';

export class BlenderTarFehler extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'BlenderTarFehler'; }
}

export interface BlenderEingabeDatei {
  /** Projektrelativer Pfad (wie asset_files.file_path), bereits aus dem Index; wird hier erneut geprueft. */
  pfad: string; groesse: number; sha256: string;
  /** Liefert die Bytes (Share); wird genau einmal je Datei aufgerufen. */
  oeffne: () => Readable | Promise<Readable>;
}
/** signal (P32-T10 c, ahorn W1): Abbruch zerstoert den Eingabe-Strom samt der gerade geoeffneten Quelle (Share-Lesestrom), Fehlercode 'abgebrochen'. */
export interface BlenderTarGrenzen { maxBytes: number; maxDateien: number; maxTiefe?: number; maxDateiBytes?: number; signal?: BlenderTarAbbruchSignal; }
/** Minimaler Abbruch-Signal-Typ (kompatibel zu AbortSignal und zu BlenderAbbruchSignal des Runners), ohne globale DOM-/Node-Typen. */
export interface BlenderTarAbbruchSignal {
  readonly aborted: boolean;
  addEventListener(art: 'abort', f: () => void, o?: { once?: boolean }): void;
  removeEventListener(art: 'abort', f: () => void): void;
}
export interface BlenderErgebnisDatei { pfad: string; datei: string; groesse: number; sha256: string; }

/** Tiefe der Projektpfade in der Eingabe (ahorn R9: 12 war zu knapp fuer tiefe Projektordner). Ergebnisnamen bleiben bei 12. */
export const BLENDER_EINGABE_MAX_TIEFE = 40;

const HEX64 = /^[0-9a-f]{64}$/;

/** Saubere, relative Namen: keine leeren Teile, kein '.', kein '..', kein Backslash/Steuerzeichen, keine Laufwerks- oder Absolutpfade. */
export function pruefeTarName(name: string, maxTiefe = 12): string {
  if (typeof name !== 'string' || !name || name.length > 500) throw new BlenderTarFehler('name_ungueltig', 'Name leer oder zu lang.');
  if (/[\u0000-\u001f\\]/.test(name) || name.startsWith('/') || /^[A-Za-z]:/.test(name)) throw new BlenderTarFehler('name_ungueltig', 'Name unzulaessig.');
  const teile = name.split('/');
  if (teile.some((t) => t === '' || t === '.' || t === '..')) throw new BlenderTarFehler('name_ungueltig', 'Name enthaelt leere Teile, . oder ..');
  if (teile.length > maxTiefe) throw new BlenderTarFehler('name_zu_tief', 'Name zu tief verschachtelt.');
  return name;
}

/** Haelt die gerade geoeffnete Quelle, damit sie bei Abbruch des Stroms geschlossen werden kann (ahorn R5). */
interface QuellenHalter { quelle: Readable | null; }

function eintrag(pack: tar.Pack, d: BlenderEingabeDatei, halter: QuellenHalter): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const hash = createHash('sha256');
    let n = 0;
    let fertig = false;
    const ende = (e?: Error): void => {
      if (fertig) return;
      fertig = true;
      const q = halter.quelle;
      halter.quelle = null;
      if (q && !q.destroyed) q.destroy();
      if (e) reject(e); else resolve();
    };
    const ziel = pack.entry({ name: d.pfad, size: d.groesse, mode: 0o444, type: 'file' }, (err?: Error | null) => {
      // D2 t333: tar-stream meldet eine zu kurz gelieferte Datei selbst als 'Size mismatch' ohne Code - hier wird daraus groesse_abweichend (der Dienst macht eingabe_veraltet daraus).
      if (err) return ende(n !== d.groesse ? new BlenderTarFehler('groesse_abweichend', 'Datei weicht in der Groesse vom Index ab: ' + d.pfad) : err);
      if (n !== d.groesse) return ende(new BlenderTarFehler('groesse_abweichend', 'Datei weicht in der Groesse vom Index ab: ' + d.pfad));
      if (hash.digest('hex') !== d.sha256) return ende(new BlenderTarFehler('sha256_abweichend', 'Datei weicht in der Pruefsumme vom Index ab: ' + d.pfad));
      ende();
    });
    ziel.on('error', (e: Error) => ende(e));
    // F1c (ahorn 9b55a662): oeffne darf async sein und auch synchron werfen; ein Oeffnungsfehler (pfad_ungueltig, bereich_ungueltig ...) kommt mit seinem Code als Fehler des Stroms an (keine PassThrough-Bruecke).
    Promise.resolve().then(() => d.oeffne()).then((quelle) => {
      if (fertig || pack.destroyed) { if (!quelle.destroyed) quelle.destroy(); ende(new BlenderTarFehler('abgebrochen', 'Eingabe abgebrochen.')); return; }
      halter.quelle = quelle;
      quelle.on('data', (c: Buffer) => {
        n += c.length; hash.update(c);
        // D2 t333: liefert die Quelle MEHR als der Index sagt, bricht tar-stream sonst mit 'Size mismatch' ab; zuerst unser Code (Fehler zuerst melden, dann den Eintrag zerstoeren).
        if (n > d.groesse) { const fe = new BlenderTarFehler('groesse_abweichend', 'Datei weicht in der Groesse vom Index ab: ' + d.pfad); quelle.unpipe(ziel); ende(fe); pack.destroy(fe); }
      });
      // D2 Runde 2: ziel.destroy() zerstoert in tar-stream SOFORT den ganzen Pack mit 'tar entry destroyed' und ueberholt so den eigenen Fehler; deshalb den Pack selbst mit DEM Fehler zerstoeren.
      quelle.on('error', (e: Error) => { ende(e); pack.destroy(e); });
      quelle.pipe(ziel);
    }, (e: unknown) => { const fe = e instanceof Error ? e : new BlenderTarFehler('oeffnen_fehlgeschlagen', 'Eingabedatei konnte nicht geoeffnet werden.'); ende(fe); pack.destroy(fe); });
  });
}

/**
 * Baut das Eingabe-Tar als Strom. Fehler (Name, Grenze, sha256) zerstoeren den Strom mit dem Fehler; der Aufrufer bricht den Container ab.
 * Namen werden EXAKT verglichen (Linux unterscheidet A.png und a.png, ahorn R9). Die Auftragsdatei steht ZULETZT im Tar.
 */
export function baueEingabeTar(dateien: readonly BlenderEingabeDatei[], auftragJson: string, g: BlenderTarGrenzen): Readable {
  const pack = tar.pack();
  const halter: QuellenHalter = { quelle: null };
  pack.once('close', () => { const q = halter.quelle; halter.quelle = null; if (q && !q.destroyed) q.destroy(); });
  if (g.signal) {
    const signal = g.signal;
    const abbruch = (): void => { pack.destroy(new BlenderTarFehler('abgebrochen', 'Eingabe abgebrochen.')); };
    if (signal.aborted) abbruch();
    else { signal.addEventListener('abort', abbruch, { once: true }); pack.once('close', () => signal.removeEventListener('abort', abbruch)); }
  }
  void (async () => {
    try {
      if (dateien.length + 1 > g.maxDateien) throw new BlenderTarFehler('zu_viele_dateien', 'Zu viele Eingabedateien.');
      const maxTiefe = g.maxTiefe ?? BLENDER_EINGABE_MAX_TIEFE;
      const gesehen = new Set<string>();
      let summe = 0;
      for (const d of dateien) {
        if (pack.destroyed) return;
        const name = pruefeTarName(d.pfad, maxTiefe);
        if (name === BLENDER_AUFTRAG_DATEI) throw new BlenderTarFehler('name_reserviert', 'Der Name ' + BLENDER_AUFTRAG_DATEI + ' ist fuer den Auftrag reserviert.');
        if (gesehen.has(name)) throw new BlenderTarFehler('name_doppelt', 'Doppelter Pfad: ' + name);
        gesehen.add(name);
        if (!Number.isSafeInteger(d.groesse) || d.groesse < 0) throw new BlenderTarFehler('groesse_ungueltig', 'Groesse ungueltig: ' + name);
        if (typeof d.sha256 !== 'string' || !HEX64.test(d.sha256)) throw new BlenderTarFehler('sha256_ungueltig', 'sha256 fehlt im Index: ' + name);
        summe += d.groesse;
        if (summe > g.maxBytes) throw new BlenderTarFehler('eingabe_zu_gross', 'Eingabe ueberschreitet die Grenze.');
        await eintrag(pack, d, halter);
      }
      if (pack.destroyed) return;
      const json = Buffer.from(auftragJson, 'utf8');
      await new Promise<void>((res, rej) => { pack.entry({ name: BLENDER_AUFTRAG_DATEI, size: json.length, mode: 0o444, type: 'file' }, json, (e?: Error | null) => (e ? rej(e) : res())); });
      pack.finalize();
    } catch (e) { pack.destroy(e as Error); }
  })();
  return pack;
}

/**
 * Liest das Ergebnis-Tar aus dem Container in zielVerz. Jede Datei wird mit Groesse und sha256 festgehalten. Ein Fehler beendet das Lesen
 * sofort (Promise wird abgelehnt, quelle zerstoert; der Aufrufer beendet den Container und entfernt zielVerz). Verzeichniseintraege werden
 * uebersprungen; Namen mit fuehrendem './' (aus 'tar -c .') sind erlaubt.
 */
export function leseErgebnisTar(quelle: Readable, zielVerz: string, g: BlenderTarGrenzen): Promise<BlenderErgebnisDatei[]> {
  const extract = tar.extract();
  const ergebnis: BlenderErgebnisDatei[] = [];
  const gesehen = new Set<string>();
  const wurzel = path.resolve(zielVerz) + path.sep;
  let summe = 0;
  let eintraege = 0;
  return mkdir(zielVerz, { recursive: true }).then(() => new Promise<BlenderErgebnisDatei[]>((resolve, reject) => {
    let fertig = false;
    const fehler = (e: Error) => { if (fertig) return; fertig = true; extract.destroy(); quelle.destroy(); reject(e); };
    extract.on('entry', (header: { name: string; type?: string | null; size?: number | null }, stream: Readable, next: (e?: Error | null) => void) => {
      try {
        eintraege++;
        if (eintraege > g.maxDateien * 2 + 50) throw new BlenderTarFehler('zu_viele_eintraege', 'Zu viele Eintraege im Ergebnis.');
        const roh = header.name.replace(/^(\.\/)+/, '').replace(/\/+$/, '');
        if (header.type === 'directory') {
          if (roh) pruefeTarName(roh, g.maxTiefe);
          stream.resume();
          return next();
        }
        if (header.type !== 'file') throw new BlenderTarFehler('eintrag_unzulaessig', 'Nur Dateien und Verzeichnisse sind erlaubt (kein Link, kein Geraet): ' + String(header.type));
        const name = pruefeTarName(roh, g.maxTiefe);
        const schluessel = name.toLowerCase();
        if (gesehen.has(schluessel)) throw new BlenderTarFehler('name_doppelt', 'Doppelter Pfad im Ergebnis: ' + name);
        if (ergebnis.length + 1 > g.maxDateien) throw new BlenderTarFehler('zu_viele_dateien', 'Zu viele Ergebnisdateien.');
        const groesse = Number(header.size ?? 0);
        if (!Number.isSafeInteger(groesse) || groesse < 0) throw new BlenderTarFehler('groesse_ungueltig', 'Groesse ungueltig: ' + name);
        if (g.maxDateiBytes !== undefined && groesse > g.maxDateiBytes) throw new BlenderTarFehler('datei_zu_gross', 'Ergebnisdatei zu gross: ' + name);
        summe += groesse;
        if (summe > g.maxBytes) throw new BlenderTarFehler('ausgabe_zu_gross', 'Ergebnis ueberschreitet die Grenze.');
        gesehen.add(schluessel);
        const datei = path.resolve(zielVerz, name);
        if (!datei.startsWith(wurzel)) throw new BlenderTarFehler('pfad_ausserhalb', 'Pfad ausserhalb des Zielverzeichnisses: ' + name);
        const hash = createHash('sha256');
        let n = 0;
        mkdir(path.dirname(datei), { recursive: true }).then(() => {
          const ws = createWriteStream(datei, { flags: 'wx', mode: 0o600 });
          stream.on('data', (c: Buffer) => { n += c.length; hash.update(c); });
          stream.on('error', fehler);
          ws.on('error', fehler);
          ws.on('finish', () => { ergebnis.push({ pfad: name, datei, groesse: n, sha256: hash.digest('hex') }); next(); });
          stream.pipe(ws);
        }).catch(fehler);
      } catch (e) { stream.resume(); fehler(e as Error); }
    });
    extract.on('finish', () => { if (fertig) return; fertig = true; resolve(ergebnis); });
    extract.on('error', fehler);
    quelle.on('error', fehler);
    quelle.pipe(extract);
  }));
}
