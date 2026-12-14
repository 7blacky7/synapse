/**
 * P32-T3 (Blender-Dienst Stufe 1, B5/K3/C6): Versionserkennung und Versionsregeln. REINE Regeln plus das Lesen des Dateikopfs, kein Blender, kein Docker.
 * Der Kopf-Aufbau (alt 'BLENDER_v293', neu ab Blender 5 'BLENDER17-01v0501') und die Entpacker (gzip < 3.0, zstd ab 3.0, mehrere Frames) sind die des vorhandenen
 * Blend-Inspektors (blend.ts, hilfen.ts); hier wird nur der Kopf gelesen, nicht die Blockliste. Der Kopf nennt nur die SERIE (Haupt.Neben); verwendet wird die
 * NEUESTE GEPRUEFTE Unterversion der Serie aus BLENDER_INSTALLIERT (S1: nur 5.1.x).
 * Regeln: .blend ist nur vorwaerts kompatibel. Datei aelter als die installierte Serie -> ok. Datei NEUER -> Fehler, kein Rueckwaertsoeffnen. Eine Projekteinstellung
 * 'blender_version' darf NIE auf eine aeltere Serie als die Datei zeigen. Version unbekannt oder zstd nicht lesbar -> klarer Fehler statt einer geratenen Version.
 * C6: In S1 gibt es KEINE .blend-Ausgabe; pruefeBlendAusgabe() haelt die B5-Sperre fest (spaeter nur, wenn die Version nicht angehoben wird).
 */
import { Buffer } from 'node:buffer';
import { versionAnzeige } from '../asset-intel/inspectors/dcc/blend.js';
import * as zlib from 'node:zlib';
import type { Transform } from 'node:stream';
import { zstdVerfuegbar } from '../asset-intel/inspectors/dcc/hilfen.js';

/** Serie -> neueste geprueft installierte Unterversion. S1: nur 5.1.x (Messwerte Blender 5.1.1). */
export const BLENDER_INSTALLIERT: Readonly<Record<string, string>> = Object.freeze({ '5.1': '5.1.1' });
/** C6/B5: in Stufe 1 gibt es keine .blend-Ausgabe. */
export const BLENDER_BLEND_AUSGABE_ERLAUBT = false;

/** Der Kopf braucht 17 entpackte Byte. Komprimierte Dateien werden als STROM in Stuecken gelesen und entpackt, bis 17 Byte da sind (V1 ahorn: kein Frame- oder Groessenlimit, das gueltige Dateien ablehnt). Die Obergrenze gelesener komprimierter Bytes ist nur eine Notbremse. */
const KOPF_BYTES = 17;
const KOPF_STUECK = 64 * 1024;
const KOPF_LESEN_MAX = 16 * 1024 * 1024;

export type BlenderVersionFehlerCode =
  | 'kein_blend_kopf' | 'kopf_unbekannt' | 'zstd_nicht_lesbar' | 'entpacken_fehlgeschlagen'
  | 'datei_neuer_als_blender' | 'einstellung_ungueltig' | 'einstellung_aelter_als_datei' | 'version_nicht_installiert';

export interface BlenderDateiKopf { format: 'alt' | 'neu'; version_zahl: number; serie: string; komprimierung: 'keine' | 'gzip' | 'zstd'; }
export type BlenderDateiKopfErgebnis = { ok: true; kopf: BlenderDateiKopf } | { ok: false; code: BlenderVersionFehlerCode; meldung: string };

const istZiffer = (c: number | undefined): boolean => c !== undefined && c >= 0x30 && c <= 0x39;

/** Serie 'H.N' -> [Haupt, Neben] oder null. Akzeptiert auch 'H.N.P'. */
export function blenderSerieZahlen(s: string): [number, number] | null {
  const m = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(String(s).trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Vergleich zweier Serien: <0 a aelter, 0 gleich, >0 a neuer. NaN, wenn eine Serie ungueltig ist. */
export function vergleicheBlenderSerie(a: string, b: string): number {
  const x = blenderSerieZahlen(a), y = blenderSerieZahlen(b);
  if (!x || !y) return Number.NaN;
  return x[0] !== y[0] ? x[0] - y[0] : x[1] - y[1];
}

/** Reiner Kopf-Parser (die ersten 17 Byte der ENTPACKTEN Datei). */
export function parseBlenderDateiKopf(b: Buffer, komprimierung: BlenderDateiKopf['komprimierung'] = 'keine'): BlenderDateiKopfErgebnis {
  if (b.length < 12 || b.toString('latin1', 0, 7) !== 'BLENDER') return { ok: false, code: 'kein_blend_kopf', meldung: 'Der Dateikopf ist nicht "BLENDER" - keine .blend-Datei (oder beschaedigt).' };
  const unbekannt = (grund: string): BlenderDateiKopfErgebnis => ({ ok: false, code: 'kopf_unbekannt', meldung: 'Unbekannter .blend-Kopf (' + grund + '); die Version wird nicht geraten.' });
  let zahl: number;
  let format: 'alt' | 'neu';
  if (istZiffer(b[7])) {
    // neu: 'BLENDER' + Kopfgroesse(2 Ziffern) + '-' + Formatversion(2) + Endian('v'|'V') + Version(4 Ziffern)
    if (b.length < 17 || !istZiffer(b[8]) || b[9] !== 0x2d) return unbekannt('neuer Kopf unvollstaendig');
    if (Number(b.toString('latin1', 10, 12)) !== 1) return unbekannt('Dateiformat-Version ' + b.toString('latin1', 10, 12));
    if (b[12] !== 0x76 && b[12] !== 0x56) return unbekannt('Byte-Reihenfolge');
    for (let i = 13; i < 17; i++) if (!istZiffer(b[i])) return unbekannt('Versionsziffern');
    zahl = Number(b.toString('latin1', 13, 17));
    format = 'neu';
  } else {
    // alt: 'BLENDER' + Zeiger('_'|'-') + Endian('v'|'V') + Version(3 Ziffern)
    if ((b[7] !== 0x5f && b[7] !== 0x2d) || (b[8] !== 0x76 && b[8] !== 0x56)) return unbekannt('alter Kopf');
    for (let i = 9; i < 12; i++) if (!istZiffer(b[i])) return unbekannt('Versionsziffern');
    zahl = Number(b.toString('latin1', 9, 12));
    format = 'alt';
  }
  return { ok: true, kopf: { format, version_zahl: zahl, serie: versionAnzeige(zahl), komprimierung } };
}

export interface BlenderDateiQuelle { size: number; readRange(offset: number, length: number): Promise<Buffer>; }

/** Entpackt gzip/zstd als Strom und liefert die ersten 17 Byte (oder weniger bei Fehler/Dateiende). Hoert danach auf; kein Entpacken der ganzen Datei. */
function entpackeKopfStrom(q: BlenderDateiQuelle, art: 'gzip' | 'zstd'): Promise<{ daten: Buffer; grund: string | null }> {
  return new Promise((resolve) => {
    const erzeuger = art === 'gzip' ? zlib.createGunzip : (zlib as unknown as { createZstdDecompress?: () => Transform }).createZstdDecompress;
    if (typeof erzeuger !== 'function') { resolve({ daten: Buffer.alloc(0), grund: art + '-Strom in dieser Node-Version nicht verfuegbar' }); return; }
    const z = (erzeuger as () => Transform)();
    let sammel = Buffer.alloc(0);
    let fertig = false;
    const ende = (grund: string | null): void => {
      if (fertig) return;
      fertig = true;
      z.removeAllListeners('data');
      z.on('error', () => undefined);
      z.destroy();
      resolve({ daten: sammel.subarray(0, KOPF_BYTES), grund: sammel.length >= KOPF_BYTES ? null : grund });
    };
    z.on('data', (c: Buffer) => { sammel = Buffer.concat([sammel, c]); if (sammel.length >= KOPF_BYTES) ende(null); });
    z.on('error', (e: Error) => ende(e.message));
    z.on('end', () => ende('Ende der Daten vor dem Dateikopf'));
    void (async () => {
      try {
        let off = 0;
        while (!fertig && off < q.size) {
          if (off >= KOPF_LESEN_MAX) { ende('Dateikopf nach ' + String(KOPF_LESEN_MAX) + ' komprimierten Bytes nicht gefunden'); return; }
          const b = await q.readRange(off, Math.min(KOPF_STUECK, q.size - off));
          if (b.length === 0) break;
          off += b.length;
          if (!z.write(b) && !fertig) await new Promise<void>((r) => { z.once('drain', () => r()); z.once('close', () => r()); });
        }
        if (!fertig) z.end();
      } catch (e) { ende((e as Error).message); }
    })();
  });
}

/** Liest den Kopf einer .blend (auch gzip/zstd) ohne die ganze Datei zu lesen. zstd ohne Node-Unterstuetzung -> zstd_nicht_lesbar. */
export async function leseBlenderDateiKopf(q: BlenderDateiQuelle): Promise<BlenderDateiKopfErgebnis> {
  const roh = await q.readRange(0, Math.max(0, Math.min(q.size, 32)));
  let komprimierung: BlenderDateiKopf['komprimierung'] = 'keine';
  if (roh.length >= 4 && roh[0] === 0x1f && roh[1] === 0x8b) komprimierung = 'gzip';
  else if (roh.length >= 4 && roh.readUInt32LE(0) === 0xfd2fb528) komprimierung = 'zstd';
  if (komprimierung === 'keine') return parseBlenderDateiKopf(roh.subarray(0, 17), 'keine');
  if (komprimierung === 'zstd' && !zstdVerfuegbar()) return { ok: false, code: 'zstd_nicht_lesbar', meldung: 'Die .blend ist zstd-komprimiert; diese Node-Version kann zstd nicht entpacken - die Version wird nicht geraten.' };
  const ent = await entpackeKopfStrom(q, komprimierung);
  if (ent.daten.length < 12) return { ok: false, code: 'entpacken_fehlgeschlagen', meldung: 'Die komprimierte .blend liess sich nicht entpacken' + (ent.grund ? ': ' + ent.grund : '.') };
  return parseBlenderDateiKopf(ent.daten.subarray(0, 17), komprimierung);
}

export type BlenderVersionWahl =
  | { ok: true; version: string; serie: string; datei_serie: string | null; quelle: 'einstellung' | 'dateikopf' | 'standard' }
  | { ok: false; code: BlenderVersionFehlerCode; meldung: string };

function neuesteSerie(installiert: Readonly<Record<string, string>>): string | null {
  let best: string | null = null;
  for (const s of Object.keys(installiert)) if (blenderSerieZahlen(s) && (best === null || vergleicheBlenderSerie(s, best) > 0)) best = s;
  return best;
}

/**
 * Waehlt die Blender-Version fuer einen Auftrag. Vorrang: Projekteinstellung 'blender_version', dann Dateikopf, sonst die neueste installierte Serie (Eingaben ohne .blend).
 * kopf = Kopf der Hauptdatei (nur bei .blend), einstellung = Projekteinstellung (optional). Die Einstellung darf nie aelter als die Datei sein (auch beim Auftrag geprueft).
 */
export function waehleBlenderVersion(o: { einstellung?: string | null; kopf?: BlenderDateiKopf | null; installiert?: Readonly<Record<string, string>> }): BlenderVersionWahl {
  const installiert = o.installiert ?? BLENDER_INSTALLIERT;
  const neueste = neuesteSerie(installiert);
  if (!neueste) return { ok: false, code: 'version_nicht_installiert', meldung: 'Es ist keine Blender-Version installiert.' };
  const dateiSerie = o.kopf ? o.kopf.serie : null;
  const einstellung = typeof o.einstellung === 'string' ? o.einstellung.trim() : '';
  if (einstellung) {
    const z = blenderSerieZahlen(einstellung);
    if (!z) return { ok: false, code: 'einstellung_ungueltig', meldung: 'Die Projekteinstellung blender_version "' + einstellung.slice(0, 30) + '" ist keine Version (erwartet z. B. 5.1).' };
    const serie = z[0] + '.' + z[1];
    if (dateiSerie && vergleicheBlenderSerie(serie, dateiSerie) < 0) {
      return { ok: false, code: 'einstellung_aelter_als_datei', meldung: 'Die Projekteinstellung blender_version ' + serie + ' ist aelter als die Datei (Blender ' + dateiSerie + '); eine .blend laesst sich nicht rueckwaerts oeffnen.' };
    }
    const v = installiert[serie];
    if (!v) return { ok: false, code: 'version_nicht_installiert', meldung: 'Blender ' + serie + ' ist nicht installiert (verfuegbar: ' + Object.keys(installiert).join(', ') + ').' };
    return { ok: true, version: v, serie, datei_serie: dateiSerie, quelle: 'einstellung' };
  }
  if (dateiSerie) {
    if (!(vergleicheBlenderSerie(dateiSerie, neueste) <= 0)) {
      return { ok: false, code: 'datei_neuer_als_blender', meldung: 'Die Datei wurde mit Blender ' + dateiSerie + ' gespeichert; installiert ist nur ' + neueste + '.x. Eine neuere .blend laesst sich nicht rueckwaerts oeffnen.' };
    }
    return { ok: true, version: installiert[neueste]!, serie: neueste, datei_serie: dateiSerie, quelle: 'dateikopf' };
  }
  return { ok: true, version: installiert[neueste]!, serie: neueste, datei_serie: null, quelle: 'standard' };
}

/** Pruefung beim SETZEN der Projekteinstellung blender_version: nie aelter als die neueste Serie der .blend-Dateien des Projekts (hoechsteDateiSerie, aus dem Asset-Index). */
export function pruefeBlenderVersionEinstellung(einstellung: string, hoechsteDateiSerie: string | null, installiert: Readonly<Record<string, string>> = BLENDER_INSTALLIERT): { ok: true } | { ok: false; code: BlenderVersionFehlerCode; meldung: string } {
  const w = waehleBlenderVersion({ einstellung, kopf: hoechsteDateiSerie ? { format: 'neu', version_zahl: 0, serie: hoechsteDateiSerie, komprimierung: 'keine' } : null, installiert });
  return w.ok ? { ok: true } : { ok: false, code: w.code, meldung: w.meldung };
}

/** C6/B5: .blend-Ausgabe. In S1 gesperrt; spaeter nur, wenn die Laufversion nicht neuer ist als die der Eingabedatei (keine stille Anhebung der Datei des Kollegen). */
export function pruefeBlendAusgabe(laufSerie: string, dateiSerie: string | null): { erlaubt: boolean; code: string | null; meldung: string | null } {
  if (!BLENDER_BLEND_AUSGABE_ERLAUBT) return { erlaubt: false, code: 'blend_ausgabe_gesperrt', meldung: 'In Stufe 1 gibt es keine .blend-Ausgabe (nur info, vorschau und export als glb/fbx/obj/usd).' };
  if (dateiSerie && vergleicheBlenderSerie(laufSerie, dateiSerie) > 0) return { erlaubt: false, code: 'blend_ausgabe_neuere_version', meldung: 'Die Ausgabe wuerde die .blend auf Blender ' + laufSerie + ' anheben (Datei: ' + dateiSerie + '); abgelehnt.' };
  return { erlaubt: true, code: null, meldung: null };
}
