/**
 * P32-T10 Teil (a) (B7, ahorn af9423b7 F4/F5): Pruefung des Ergebnisses eines Blender-Laufs, BEVOR irgendetwas ins Projekt kommt. REIN: kein Docker, keine Datenbank, kein Schreiben.
 * Eingabe: die Dateien, die der Runner im Wegwerfverzeichnis abgelegt hat (Name, Groesse, sha256 - vom Runner beim Lesen gebildet) und ein Leser fuer Bytebereiche.
 * Regeln (Stufe 1):
 *  - ergebnis.json ist Pflicht (hoechstens 4 MB), gueltiges JSON-Objekt, ok:true, operation passt zum Auftrag. Es enthaelt info bzw. abhaengigkeiten.
 *  - Je Operation sind NUR bestimmte Dateinamen erlaubt, alles andere (Unterordner, .mtl, Texturen, Skripte) lehnt den ganzen Lauf ab:
 *      info: ergebnis.json (+ info.json, <= 1 MB; kein Asset - die Info steht in blender_auftraege.ergebnis)
 *      abhaengigkeiten: nur ergebnis.json (kein Asset)
 *      vorschau: vorschau.png (<= 16 MB, PNG mit Breite/Hoehe wie bestellt)  -> GENAU EIN Asset
 *      export: export.glb | export.fbx | export.obj | export.usdc (<= 256 MB; GLB Kennung + Laenge = Dateigroesse, FBX/USDC Kennung, OBJ ohne NUL-Bytes) -> GENAU EIN Asset
 *  - json ist kein Asset-Format (Upload endet mit format_verboten): ergebnis.json und info.json werden nie als Asset abgelegt.
 * Der Aufrufer (T10 b) legt das Asset ab; scheitert diese Pruefung, bleibt nichts liegen und der Auftrag endet mit fehler.
 */
import { Buffer } from 'node:buffer';
import type { BlenderAuftrag } from './blender-bruecke.js';

const MIB = 1024 * 1024;
export const BLENDER_ERGEBNIS_GRENZEN = {
  ergebnisJsonMaxBytes: 4 * MIB, infoMaxBytes: 1 * MIB, vorschauMaxBytes: 16 * MIB, exportMaxBytes: 256 * MIB, verweiseMax: 2000, nulPruefStueck: 1 * MIB,
} as const;

export interface BlenderLaufDatei { pfad: string; groesse: number; sha256: string; }
export interface BlenderErgebnisQuelle { liesBereich(pfad: string, offset: number, laenge: number): Promise<Buffer>; }
export interface BlenderErgebnisAsset { name: string; art: 'vorschau' | 'export'; groesse: number; sha256: string; mime: string; breite?: number; hoehe?: number; }
export interface BlenderVerweisErgebnis { art: string; name: string; pfad: string; nicht_unterstuetzt?: string; }

export type BlenderErgebnisPruefCode =
  | 'ergebnis_json_fehlt' | 'ergebnis_json_zu_gross' | 'ergebnis_json_ungueltig' | 'blender_meldet_fehler' | 'operation_stimmt_nicht'
  | 'unerlaubte_datei' | 'datei_zu_gross' | 'datei_leer' | 'asset_fehlt' | 'format_ungueltig' | 'masse_stimmen_nicht' | 'info_fehlt' | 'abhaengigkeiten_ungueltig';

export type BlenderErgebnisPruefung =
  | { ok: true; asset: BlenderErgebnisAsset | null; info: Record<string, unknown> | null; abhaengigkeiten: { verweise: BlenderVerweisErgebnis[]; gekappt: boolean; gesamt: number | null } | null; hinweise: string[] }
  | { ok: false; code: BlenderErgebnisPruefCode; meldung: string };

type AuftragKern = Pick<BlenderAuftrag, 'operation' | 'breite' | 'hoehe' | 'format'>;

const exportName = (a: AuftragKern): string => 'export.' + (a.format === 'usd' ? 'usdc' : String(a.format));

function erlaubteNamen(a: AuftragKern): Set<string> {
  const s = new Set<string>(['ergebnis.json']);
  if (a.operation === 'info') s.add('info.json');
  else if (a.operation === 'vorschau') s.add('vorschau.png');
  else if (a.operation === 'export') s.add(exportName(a));
  return s;
}

const fail = (code: BlenderErgebnisPruefCode, meldung: string): { ok: false; code: BlenderErgebnisPruefCode; meldung: string } => ({ ok: false, code, meldung });
const istObjekt = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const istText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

async function liesAnfang(q: BlenderErgebnisQuelle, pfad: string, laenge: number): Promise<Buffer> {
  return q.liesBereich(pfad, 0, laenge);
}

/** PNG: Kennung + IHDR; Breite/Hoehe wie bestellt. */
async function pruefePng(q: BlenderErgebnisQuelle, d: BlenderLaufDatei, a: AuftragKern): Promise<BlenderErgebnisPruefung | { breite: number; hoehe: number }> {
  const b = await liesAnfang(q, d.pfad, 24);
  const kennung = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 24 || kennung.some((x, i) => b[i] !== x) || b.toString('latin1', 12, 16) !== 'IHDR') return fail('format_ungueltig', 'vorschau.png ist kein PNG.');
  const breite = b.readUInt32BE(16), hoehe = b.readUInt32BE(20);
  if (breite !== a.breite || hoehe !== a.hoehe) return fail('masse_stimmen_nicht', 'vorschau.png ist ' + String(breite) + 'x' + String(hoehe) + ', bestellt waren ' + String(a.breite) + 'x' + String(a.hoehe) + '.');
  return { breite, hoehe };
}

/** Prueft die Kennung/Laenge des Exports; liefert null bei Erfolg. */
async function pruefeExport(q: BlenderErgebnisQuelle, d: BlenderLaufDatei, a: AuftragKern): Promise<{ ok: false; code: BlenderErgebnisPruefCode; meldung: string } | null> {
  const f = a.format;
  if (f === 'glb') {
    const b = await liesAnfang(q, d.pfad, 12);
    if (b.length < 12 || b.toString('latin1', 0, 4) !== 'glTF' || b.readUInt32LE(4) !== 2) return fail('format_ungueltig', 'export.glb hat keine glTF-2-Kennung.');
    if (b.readUInt32LE(8) !== d.groesse) return fail('format_ungueltig', 'export.glb: die Laenge im Kopf (' + String(b.readUInt32LE(8)) + ') ist nicht die Dateigroesse (' + String(d.groesse) + ').');
    return null;
  }
  if (f === 'fbx') {
    const b = await liesAnfang(q, d.pfad, 21);
    if (b.toString('latin1', 0, 20) !== 'Kaydara FBX Binary  ' || b[20] !== 0) return fail('format_ungueltig', 'export.fbx hat keine binaere FBX-Kennung.');
    return null;
  }
  if (f === 'usd') {
    const b = await liesAnfang(q, d.pfad, 8);
    if (b.toString('latin1', 0, 8) !== 'PXR-USDC') return fail('format_ungueltig', 'export.usdc hat keine USDC-Kennung.');
    return null;
  }
  if (f === 'obj') {
    // OBJ ist Text: keine NUL-Bytes (sonst ist es kein OBJ). In Stuecken lesen, die Datei kann gross sein.
    for (let off = 0; off < d.groesse; off += BLENDER_ERGEBNIS_GRENZEN.nulPruefStueck) {
      const b = await q.liesBereich(d.pfad, off, Math.min(BLENDER_ERGEBNIS_GRENZEN.nulPruefStueck, d.groesse - off));
      if (b.length === 0) return fail('format_ungueltig', 'export.obj ist kuerzer als gemeldet.');
      if (b.includes(0)) return fail('format_ungueltig', 'export.obj enthaelt NUL-Bytes.');
    }
    return null;
  }
  return fail('format_ungueltig', 'Exportformat unbekannt.');
}

const MIME: Record<string, string> = { png: 'image/png', glb: 'model/gltf-binary', fbx: 'application/octet-stream', obj: 'text/plain', usd: 'application/octet-stream' };

export async function pruefeBlenderErgebnis(a: AuftragKern, dateien: readonly BlenderLaufDatei[], q: BlenderErgebnisQuelle): Promise<BlenderErgebnisPruefung> {
  const G = BLENDER_ERGEBNIS_GRENZEN;
  const erlaubt = erlaubteNamen(a);
  for (const d of dateien) if (!erlaubt.has(d.pfad)) return fail('unerlaubte_datei', 'Unerlaubte Datei im Ergebnis: ' + String(d.pfad).slice(0, 100));
  const ej = dateien.find((d) => d.pfad === 'ergebnis.json');
  if (!ej) return fail('ergebnis_json_fehlt', 'ergebnis.json fehlt.');
  if (ej.groesse > G.ergebnisJsonMaxBytes) return fail('ergebnis_json_zu_gross', 'ergebnis.json ist groesser als ' + String(G.ergebnisJsonMaxBytes / MIB) + ' MB.');
  let erg: unknown;
  try { erg = JSON.parse((await q.liesBereich('ergebnis.json', 0, ej.groesse)).toString('utf8')); } catch { return fail('ergebnis_json_ungueltig', 'ergebnis.json ist kein gueltiges JSON.'); }
  if (!istObjekt(erg)) return fail('ergebnis_json_ungueltig', 'ergebnis.json ist kein JSON-Objekt.');
  if (erg.ok !== true) return fail('blender_meldet_fehler', 'Blender meldet: ' + String(erg.fehler ?? 'Fehler').slice(0, 200));
  if (erg.operation !== a.operation) return fail('operation_stimmt_nicht', 'ergebnis.json gehoert zu einer anderen Operation.');
  const hinweise: string[] = [];

  if (a.operation === 'info') {
    const ij = dateien.find((d) => d.pfad === 'info.json');
    if (ij && ij.groesse > G.infoMaxBytes) return fail('datei_zu_gross', 'info.json ist groesser als ' + String(G.infoMaxBytes / MIB) + ' MB.');
    if (!istObjekt(erg.info)) return fail('info_fehlt', 'ergebnis.json enthaelt keine Info.');
    if (JSON.stringify(erg.info).length > G.infoMaxBytes) return fail('datei_zu_gross', 'Die Info ist groesser als ' + String(G.infoMaxBytes / MIB) + ' MB.');
    return { ok: true, asset: null, info: erg.info, abhaengigkeiten: null, hinweise };
  }

  if (a.operation === 'abhaengigkeiten') {
    const x = erg.abhaengigkeiten;
    if (!istObjekt(x) || !Array.isArray(x.verweise) || x.verweise.length > G.verweiseMax) return fail('abhaengigkeiten_ungueltig', 'ergebnis.json enthaelt keine gueltige Verweisliste.');
    const verweise: BlenderVerweisErgebnis[] = [];
    for (const v of x.verweise) {
      if (!istObjekt(v) || !istText(v.art, 40) || !istText(v.name, 300) || !istText(v.pfad, 600) || (v.nicht_unterstuetzt !== undefined && !istText(v.nicht_unterstuetzt, 40))) return fail('abhaengigkeiten_ungueltig', 'Ein Verweis in ergebnis.json ist ungueltig.');
      verweise.push(v.nicht_unterstuetzt === undefined ? { art: v.art, name: v.name, pfad: v.pfad } : { art: v.art, name: v.name, pfad: v.pfad, nicht_unterstuetzt: v.nicht_unterstuetzt });
    }
    const gesamt = typeof x.gesamt === 'number' && Number.isFinite(x.gesamt) ? x.gesamt : null;
    return { ok: true, asset: null, info: null, abhaengigkeiten: { verweise, gekappt: x.gekappt === true, gesamt }, hinweise };
  }

  // vorschau | export: genau EIN Asset
  const name = a.operation === 'vorschau' ? 'vorschau.png' : exportName(a);
  const d = dateien.find((x) => x.pfad === name);
  if (!d) return fail('asset_fehlt', name + ' fehlt im Ergebnis.');
  if (!Number.isSafeInteger(d.groesse) || d.groesse <= 0) return fail('datei_leer', name + ' ist leer.');
  const max = a.operation === 'vorschau' ? G.vorschauMaxBytes : G.exportMaxBytes;
  if (d.groesse > max) return fail('datei_zu_gross', name + ' ist groesser als ' + String(max / MIB) + ' MB.');
  if (a.operation === 'vorschau') {
    const p = await pruefePng(q, d, a);
    if ('ok' in p) return p;
    return { ok: true, asset: { name, art: 'vorschau', groesse: d.groesse, sha256: d.sha256, mime: MIME.png as string, breite: p.breite, hoehe: p.hoehe }, info: null, abhaengigkeiten: null, hinweise };
  }
  const e = await pruefeExport(q, d, a);
  if (e) return e;
  if (a.format === 'obj') hinweise.push('OBJ ohne Material exportiert (Stufe 1: keine .mtl-Datei).');
  return { ok: true, asset: { name, art: 'export', groesse: d.groesse, sha256: d.sha256, mime: MIME[String(a.format)] ?? 'application/octet-stream' }, info: null, abhaengigkeiten: null, hinweise };
}
