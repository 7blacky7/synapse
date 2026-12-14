/**
 * P32-T2 (Blender-Dienst Stufe 1, B2/K4/C3/C9): Eingabe-Auswahl und Manifest. REINE Regeln, kein Docker, keine Datenbank.
 * Eingabe ist jedes Asset aus dem Index DES EIGENEN Projekts (projektrelativer Pfad ueber den ganzen Projektbaum), nur mit Bytes auf dem Share (storage_status ready),
 * sha256 aus dem Index, saubere Namen (kein .., keine Links). Die Dateien liegen im Container UNTER IHREM PROJEKTPFAD (C3), relative Verweise (//../texturen/holz.png)
 * loesen sich also wie im Projekt auf.
 *  - .blend: Die Verweise ermittelt BLENDER selbst (Operation 'abhaengigkeiten', blender_lauf.py) auf der Hauptdatei allein; hier werden sie gegen den Index geloest:
 *    absolute Pfade, URLs und Pfade ausserhalb des Projekts werden NIE gefolgt; fehlende Dateien werden benannt (gekuerzt), nie still ausgelassen.
 *    Bibliotheken (.blend) koennen weitere Verweise haben: der Aufrufer wiederholt den Lauf mit der erweiterten Eingabe bis BLENDER_EINGABE_GRENZEN.tiefeMax.
 *  - andere Formate (gltf/obj/usd ...): Begleitdateien stehen in der Datei, nicht im Index; S1 nimmt dafuer die Dateien im Ordner der Hauptdatei und darunter
 *    (waehleBlenderOrdnerEingabe, begrenzt; zu gross -> klarer Fehler statt stillem Abschneiden).
 * Manifest-Hash = sha256 ueber die sortierte Liste [Pfad, sha256, Groesse]: aendert sich eine Textur, aendert er sich (ersetzt die Datei-Pruefsumme der Hauptdatei).
 */
import { createHash } from 'node:crypto';
import { BLENDER_LIMITS } from './blender-bruecke.js';
import { istBlenderErgebnisPfad } from './blender-pfade.js';

const MIB = 1024 * 1024;
export const BLENDER_EINGABE_GRENZEN = {
  verweisMax: 2000, tiefeMax: 3, fehlendZeigen: 20, dateienMax: 500, pfadLaengeMax: 500,
  ordnerTiefeMax: 3, ordnerDateienMax: 300, ordnerBytesMax: 256 * MIB,
} as const;

const HEX64 = /^[0-9a-f]{64}$/;

/** Eintrag des Asset-Index (asset_files, storage_status ready, nicht geloescht). sha256 = transport_sha256 (Hash der Bytes auf dem Share); die Inspektions-sha256 schreibt erst die spaetere Inspektion und passt direkt nach einer Aenderung nicht zu den Bytes (ahorn 38941). */
export interface BlenderIndexEintrag {
  pfad: string; sha256: string | null; groesse: number;
  /** R1 (ahorn): transport_revision des Assets beim Lesen des Index (Herkunft/Audit); NICHT im Manifest-Hash. */
  revision?: number | null;
}
export interface BlenderFehlend { pfad: string; grund: 'nicht_im_index' | 'gross_klein_abweichend' | 'ohne_pruefsumme'; hinweis?: string; }
export interface BlenderAbgelehnt { verweis: string; grund: 'leer' | 'ungueltig' | 'absolut' | 'url' | 'ausserhalb'; }

export type BlenderVerweisUrteil = { ok: true; pfad: string } | { ok: false; grund: BlenderAbgelehnt['grund'] };

const dirVon = (p: string): string => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };

/** Sauberer projektrelativer Pfad (wie asset_files.file_path): keine Absolut-/Laufwerkspfade, kein .., keine leeren Teile, kein Backslash, keine Steuerzeichen. */
export function istSauberBlenderPfad(p: unknown): p is string {
  if (typeof p !== 'string' || !p || p.length > BLENDER_EINGABE_GRENZEN.pfadLaengeMax) return false;
  if (/[\u0000-\u001f\\]/.test(p) || p.startsWith('/') || /^[A-Za-z]:/.test(p)) return false;
  return !p.split('/').some((t) => t === '' || t === '.' || t === '..');
}

/**
 * Loest einen ROHEN Blender-Verweis zu einem projektrelativen Pfad auf. '//x' ist relativ zum Ordner der .blend (Blender speichert den Marker immer mit Schraegstrichen);
 * Backslashes danach werden zu '/'. Absolut (/x, C:/x, \\\\server), URL und alles, was ueber die Projektwurzel hinaus fuehrt, wird abgelehnt. Verweise ohne '//' sind mehrdeutig
 * (Blender loest sie gegen das Arbeitsverzeichnis) und werden nicht geraten.
 */
export function loeseBlenderVerweis(hauptPfad: string, verweis: unknown): BlenderVerweisUrteil {
  if (typeof verweis !== 'string') return { ok: false, grund: 'ungueltig' };
  const roh = verweis.trim();
  if (!roh) return { ok: false, grund: 'leer' };
  if (roh.length > BLENDER_EINGABE_GRENZEN.pfadLaengeMax || /[\u0000-\u001f]/.test(roh)) return { ok: false, grund: 'ungueltig' };
  if (roh.startsWith('\\\\') || /^[A-Za-z]:/.test(roh)) return { ok: false, grund: 'absolut' };
  if (!roh.startsWith('//')) {
    if (roh.startsWith('/')) return { ok: false, grund: 'absolut' };
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(roh)) return { ok: false, grund: 'url' };
    return { ok: false, grund: 'ungueltig' };
  }
  const teile = dirVon(hauptPfad).split('/').filter((t) => t !== '');
  for (const t of roh.slice(2).replace(/\\/g, '/').split('/')) {
    if (t === '' || t === '.') continue;
    if (t === '..') { if (teile.length === 0) return { ok: false, grund: 'ausserhalb' }; teile.pop(); continue; }
    teile.push(t);
  }
  const pfad = teile.join('/');
  if (!istSauberBlenderPfad(pfad)) return { ok: false, grund: 'ungueltig' };
  return { ok: true, pfad };
}

/** Manifest-Hash: sha256 ueber die nach Pfad (Codepunkt) sortierte Liste [Pfad, sha256, Groesse]. */
export function blenderManifestHash(eintraege: ReadonlyArray<{ pfad: string; sha256: string; groesse: number }>): string {
  const liste = [...eintraege].sort((a, b) => (a.pfad < b.pfad ? -1 : a.pfad > b.pfad ? 1 : 0)).map((e) => [e.pfad, e.sha256, e.groesse]);
  return createHash('sha256').update(JSON.stringify(liste)).digest('hex');
}

export type BlenderEingabeFehlercode = 'hauptdatei_fehlt' | 'hauptdatei_ohne_pruefsumme' | 'eingabe_zu_gross' | 'zu_viele_dateien' | 'ordner_zu_gross' | 'eingabe_widerspruch';
export interface BlenderEingabeWahl {
  ok: true; eingabe: BlenderIndexEintrag[]; manifest_hash: string; summe_bytes: number;
  fehlend: BlenderFehlend[]; fehlend_gesamt: number; abgelehnt: BlenderAbgelehnt[]; abgelehnt_gesamt: number;
  /** M3: Bildfolgen und UDIM-Kacheln werden NICHT mitgegeben, aber gemeldet (sonst fehlen Bilder ohne Hinweis). */
  nicht_unterstuetzt: BlenderNichtUnterstuetzt[]; nicht_unterstuetzt_gesamt: number;
  /** M4: true, wenn mehr Verweise da waren als verarbeitet wurden (verweisMax). */
  verweise_gekappt: boolean;
}
export interface BlenderNichtUnterstuetzt { verweis: string; grund: string; }
export type BlenderEingabeErgebnis = BlenderEingabeWahl | { ok: false; code: BlenderEingabeFehlercode; meldung: string };

const hatPruefsumme = (e: BlenderIndexEintrag | undefined): e is BlenderIndexEintrag & { sha256: string } => !!e && typeof e.sha256 === 'string' && HEX64.test(e.sha256);

function abschluss(gewaehlt: Map<string, BlenderIndexEintrag>, fehlend: BlenderFehlend[], fehlendGesamt: number, abgelehnt: BlenderAbgelehnt[], abgelehntGesamt: number, dateienMax: number, bytesMax: number, code: BlenderEingabeFehlercode, extra: { nu: BlenderNichtUnterstuetzt[]; nuGesamt: number; gekappt: boolean }): BlenderEingabeErgebnis {
  // Die HAUPTDATEI steht vorn (gewaehlt enthaelt sie als ersten Eintrag; der Runner/Blender oeffnet die erste Datei), der Rest ist nach Pfad (Codepunkt) sortiert. Der Manifest-Hash sortiert selbst und bleibt davon unberuehrt.
  const alle = [...gewaehlt.values()];
  const eingabe = [...alle.slice(0, 1), ...alle.slice(1).sort((a, b) => (a.pfad < b.pfad ? -1 : a.pfad > b.pfad ? 1 : 0))];
  if (eingabe.length + 1 > dateienMax) return { ok: false, code: code === 'ordner_zu_gross' ? code : 'zu_viele_dateien', meldung: 'Die Eingabe umfasst ' + String(eingabe.length) + ' Dateien (Grenze ' + String(dateienMax) + ').' };
  const summe = eingabe.reduce((s, e) => s + e.groesse, 0);
  if (summe > bytesMax) return { ok: false, code: code === 'ordner_zu_gross' ? code : 'eingabe_zu_gross', meldung: 'Die Eingabe ist ' + String(Math.ceil(summe / MIB)) + ' MB gross (Grenze ' + String(Math.floor(bytesMax / MIB)) + ' MB).' };
  const hash = blenderManifestHash(eingabe.map((e) => ({ pfad: e.pfad, sha256: e.sha256 as string, groesse: e.groesse })));
  return { ok: true, eingabe, manifest_hash: hash, summe_bytes: summe, fehlend, fehlend_gesamt: fehlendGesamt, abgelehnt, abgelehnt_gesamt: abgelehntGesamt, nicht_unterstuetzt: extra.nu, nicht_unterstuetzt_gesamt: extra.nuGesamt, verweise_gekappt: extra.gekappt };
}

/**
 * .blend: Hauptdatei + aufgeloeste Verweise gegen den Index (index = Treffer der Abfrage, Schluessel = exakter Pfad; Gross-/Kleinschreibung zaehlt, denn der Container ist
 * case-sensitiv). Ein Treffer nur bei anderer Schreibweise wird als gross_klein_abweichend gemeldet, nicht still genommen.
 */
export function waehleBlenderEingabe(o: { haupt: string; verweise: readonly unknown[]; index: ReadonlyMap<string, BlenderIndexEintrag>; gekappt?: boolean }): BlenderEingabeErgebnis {
  const G = BLENDER_EINGABE_GRENZEN;
  const h = o.index.get(o.haupt);
  if (!istSauberBlenderPfad(o.haupt) || !h) return { ok: false, code: 'hauptdatei_fehlt', meldung: 'Die Hauptdatei ist nicht (fertig) im Asset-Index des Projekts.' };
  if (!hatPruefsumme(h)) return { ok: false, code: 'hauptdatei_ohne_pruefsumme', meldung: 'Die Hauptdatei hat noch keine Pruefsumme im Index.' };
  const klein = new Map<string, string>();
  for (const k of o.index.keys()) if (!klein.has(k.toLowerCase())) klein.set(k.toLowerCase(), k);
  const gewaehlt = new Map<string, BlenderIndexEintrag>([[o.haupt, h]]);
  const fehlend: BlenderFehlend[] = [];
  const gemeldet = new Set<string>();
  let fehlendGesamt = 0;
  const abgelehnt: BlenderAbgelehnt[] = [];
  let abgelehntGesamt = 0;
  const nu: BlenderNichtUnterstuetzt[] = [];
  let nuGesamt = 0;
  for (const eintrag of o.verweise.slice(0, G.verweisMax)) {
    const obj = typeof eintrag === 'object' && eintrag !== null ? (eintrag as { pfad?: unknown; nicht_unterstuetzt?: unknown }) : null;
    const verweis: unknown = obj ? obj.pfad : eintrag;
    if (obj && typeof obj.nicht_unterstuetzt === 'string') { nuGesamt++; if (nu.length < G.fehlendZeigen) nu.push({ verweis: String(verweis).slice(0, 200), grund: obj.nicht_unterstuetzt }); continue; }
    const u = loeseBlenderVerweis(o.haupt, verweis);
    if (!u.ok) { abgelehntGesamt++; if (abgelehnt.length < G.fehlendZeigen) abgelehnt.push({ verweis: String(verweis).slice(0, 200), grund: u.grund }); continue; }
    if (gewaehlt.has(u.pfad) || gemeldet.has(u.pfad)) continue;
    const e = o.index.get(u.pfad);
    if (hatPruefsumme(e)) { gewaehlt.set(u.pfad, e); continue; }
    gemeldet.add(u.pfad);
    fehlendGesamt++;
    if (fehlend.length >= G.fehlendZeigen) continue;
    if (e) { fehlend.push({ pfad: u.pfad, grund: 'ohne_pruefsumme' }); continue; }
    const alt = klein.get(u.pfad.toLowerCase());
    fehlend.push(alt ? { pfad: u.pfad, grund: 'gross_klein_abweichend', hinweis: 'Im Projekt heisst die Datei ' + alt } : { pfad: u.pfad, grund: 'nicht_im_index' });
  }
  return abschluss(gewaehlt, fehlend, fehlendGesamt, abgelehnt, abgelehntGesamt, G.dateienMax, BLENDER_LIMITS.eingabeMaxBytes, 'eingabe_zu_gross', { nu, nuGesamt, gekappt: o.gekappt === true || o.verweise.length > G.verweisMax });
}

/** Andere Formate: Hauptdatei + Dateien im Ordner der Hauptdatei und darunter (Tiefe <= ordnerTiefeMax). kandidaten = Index-Treffer unter dem Ordner (begrenzt abgefragt). */
export function waehleBlenderOrdnerEingabe(o: { haupt: string; kandidaten: readonly BlenderIndexEintrag[] }): BlenderEingabeErgebnis {
  const G = BLENDER_EINGABE_GRENZEN;
  const h = o.kandidaten.find((k) => k.pfad === o.haupt);
  if (!istSauberBlenderPfad(o.haupt) || !h) return { ok: false, code: 'hauptdatei_fehlt', meldung: 'Die Hauptdatei ist nicht (fertig) im Asset-Index des Projekts.' };
  if (!hatPruefsumme(h)) return { ok: false, code: 'hauptdatei_ohne_pruefsumme', meldung: 'Die Hauptdatei hat noch keine Pruefsumme im Index.' };
  // R4 (ahorn): die Grenze gilt fuer die ABGEFRAGTE Liste, bevor Eintraege ohne Pruefsumme aussortiert werden; sonst fiele ein abgeschnittener Rest still weg.
  if (o.kandidaten.length > G.ordnerDateienMax) return { ok: false, code: 'ordner_zu_gross', meldung: 'Im Ordner der Hauptdatei und darunter liegen mehr als ' + String(G.ordnerDateienMax) + ' Dateien; die Hauptdatei bitte in einen eigenen Ordner legen.' };
  const ordner = dirVon(o.haupt);
  const praefix = ordner ? ordner + '/' : '';
  const gewaehlt = new Map<string, BlenderIndexEintrag>([[o.haupt, h]]);
  const fehlend: BlenderFehlend[] = [];
  let fehlendGesamt = 0;
  for (const k of o.kandidaten) {
    if (k.pfad === o.haupt || !istSauberBlenderPfad(k.pfad) || !k.pfad.startsWith(praefix) || istBlenderErgebnisPfad(k.pfad)) continue;
    if (k.pfad.slice(praefix.length).split('/').length > G.ordnerTiefeMax + 1) continue;
    if (hatPruefsumme(k)) gewaehlt.set(k.pfad, k);
    else { fehlendGesamt++; if (fehlend.length < G.fehlendZeigen) fehlend.push({ pfad: k.pfad, grund: 'ohne_pruefsumme' }); }
  }
  return abschluss(gewaehlt, fehlend, fehlendGesamt, [], 0, G.ordnerDateienMax, Math.min(BLENDER_LIMITS.eingabeMaxBytes, G.ordnerBytesMax), 'ordner_zu_gross', { nu: [], nuGesamt: 0, gekappt: false });
}


/**
 * P32-T10 (c) S2/S3, ahorn-Pruefung 9b55a662 F2/F3: reine Bausteine der Orchestrierung (Schleife selbst: rest-api blender-dienst.ts).
 * F3: Stufe 1 nimmt nur diese Verweisarten in die Eingabe; ton, film, cache und volumen zaehlen als nicht_unterstuetzt (Caches und Volumen sprengen schnell die
 * Grenze, eine Vorschau braucht sie kaum). Freischalten erst nach einer Messung.
 */
export const BLENDER_EINGABE_ARTEN = ['bild', 'bibliothek', 'schrift'] as const;
/** F2: Teillaeufe inklusive Hauptdatei, Gesamtzeit der Vorlaeufe (jeder Teillauf hat zusaetzlich das 60-s-Limit der Operation), Tiefe der Bibliotheken. */
export const BLENDER_ORCHESTRIERUNG_GRENZEN = { laeufeMax: 6, vorlaufMs: 150_000, tiefeMax: BLENDER_EINGABE_GRENZEN.tiefeMax } as const;

type VerweisRoh = { art?: unknown; pfad?: unknown; nicht_unterstuetzt?: unknown };
const alsVerweis = (v: unknown): VerweisRoh | null => (typeof v === 'object' && v !== null ? (v as VerweisRoh) : null);

/** Verweise anderer Art als BLENDER_EINGABE_ARTEN werden zu { pfad, nicht_unterstuetzt: 'art_<art>' }; waehleBlenderEingabe zaehlt sie dann als nicht unterstuetzt. Alles andere bleibt unveraendert. */
export function filtereBlenderVerweisArten(verweise: readonly unknown[]): unknown[] {
  return verweise.map((v) => {
    const o = alsVerweis(v);
    if (!o || typeof o.nicht_unterstuetzt === 'string' || typeof o.art !== 'string') return v;
    if ((BLENDER_EINGABE_ARTEN as readonly string[]).includes(o.art)) return v;
    return { pfad: o.pfad, nicht_unterstuetzt: 'art_' + o.art.replace(/[^a-z_]/g, '').slice(0, 20) };
  });
}

/** Projektrelative Pfade der Bibliotheken (art 'bibliothek', relativ zur Hauptdatei aufgeloest, ohne Doppelte, ohne nicht_unterstuetzt). Absolute Pfade, URLs und Pfade ausserhalb des Projekts fallen weg (loeseBlenderVerweis). */
export function blenderBibliotheksPfade(haupt: string, verweise: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const v of verweise.slice(0, BLENDER_EINGABE_GRENZEN.verweisMax)) {
    const o = alsVerweis(v);
    if (!o || o.art !== 'bibliothek' || typeof o.nicht_unterstuetzt === 'string') continue;
    const u = loeseBlenderVerweis(haupt, o.pfad);
    if (u.ok && !out.includes(u.pfad)) out.push(u.pfad);
  }
  return out;
}

function vereinigeListe<T>(teile: ReadonlyArray<{ liste: readonly T[]; gesamt: number }>, schluessel: (t: T) => string): { liste: T[]; gesamt: number } {
  const gesehen = new Set<string>();
  const liste: T[] = [];
  let versteckt = 0;
  for (const t of teile) {
    for (const x of t.liste) {
      const k = schluessel(x);
      if (gesehen.has(k)) continue;
      gesehen.add(k);
      if (liste.length < BLENDER_EINGABE_GRENZEN.fehlendZeigen) liste.push(x);
    }
    versteckt += Math.max(0, t.gesamt - t.liste.length);
  }
  return { liste, gesamt: gesehen.size + versteckt };
}

/**
 * S2: vereinigt die Waehlen der Teillaeufe (Hauptdatei + Bibliotheken) zu EINER Eingabe fuer den Hauptlauf. Doppelte Dateien kommen einmal vor; derselbe Pfad mit anderer
 * sha256/Groesse ist ein Fehler (eingabe_widerspruch). Grenzen fuer Dateizahl und Bytes gelten fuer die GESAMTE Eingabe; die Hauptdatei steht vorn, der Rest ist sortiert;
 * manifest_hash gilt fuer die vereinigte Liste. fehlend/abgelehnt/nicht_unterstuetzt werden vereinigt und gekuerzt (die Gesamtzahl ist eine obere Schranke, nie kleiner als die gezeigte Liste).
 * Die Eintraege bleiben dieselben Objekte (der interne Speicherzugriff aus blender-eingabe-index.ts haengt daran).
 */
export function vereinigeBlenderEingaben(haupt: string, wahlen: readonly BlenderEingabeWahl[]): BlenderEingabeErgebnis {
  const G = BLENDER_EINGABE_GRENZEN;
  const erste = wahlen[0]?.eingabe[0];
  if (!istSauberBlenderPfad(haupt) || !erste || erste.pfad !== haupt) return { ok: false, code: 'hauptdatei_fehlt', meldung: 'Die Hauptdatei steht nicht an erster Stelle der ersten Eingabe.' };
  const gewaehlt = new Map<string, BlenderIndexEintrag>([[haupt, erste]]);
  for (const w of wahlen) {
    for (const e of w.eingabe) {
      const alt = gewaehlt.get(e.pfad);
      if (!alt) { gewaehlt.set(e.pfad, e); continue; }
      if (alt.sha256 !== e.sha256 || alt.groesse !== e.groesse) return { ok: false, code: 'eingabe_widerspruch', meldung: 'Derselbe Pfad hat in zwei Teilen unterschiedlichen Inhalt: ' + e.pfad.slice(0, 200) };
    }
  }
  const fehlendTeile = wahlen.map((w) => { const bleibt = w.fehlend.filter((x) => !gewaehlt.has(x.pfad)); return { liste: bleibt, gesamt: w.fehlend_gesamt - (w.fehlend.length - bleibt.length) }; });
  const f = vereinigeListe(fehlendTeile, (x) => x.pfad + '|' + x.grund);
  const a = vereinigeListe(wahlen.map((w) => ({ liste: w.abgelehnt, gesamt: w.abgelehnt_gesamt })), (x) => x.verweis + '|' + x.grund);
  const n = vereinigeListe(wahlen.map((w) => ({ liste: w.nicht_unterstuetzt, gesamt: w.nicht_unterstuetzt_gesamt })), (x) => x.verweis + '|' + x.grund);
  return abschluss(gewaehlt, f.liste, f.gesamt, a.liste, a.gesamt, G.dateienMax, BLENDER_LIMITS.eingabeMaxBytes, 'eingabe_zu_gross', { nu: n.liste, nuGesamt: n.gesamt, gekappt: wahlen.some((w) => w.verweise_gekappt) });
}
