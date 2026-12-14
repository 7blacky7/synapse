/**
 * P32-T10 (c) Plan B (Entwurf bc3d43d1, Pruefung ahorn 9b55a662 + 733d4d46 B1-B4): Orchestrierung eines Blender-Auftrags in EINEM belegten Platz. Gehoert zum BLENDER-SATZ (W2/W3), nie in API-Saetze ohne Blender.
 * Ablauf (fuehreBlenderPipelineAus): Eingabe bestimmen (.blend: Teillauf 'abhaengigkeiten' auf der Hauptdatei ALLEIN, je Bibliothek ein eigener Teillauf mit ihr als Hauptdatei, Breitensuche, jede Datei einmal,
 * Grenzen BLENDER_ORCHESTRIERUNG_GRENZEN; andere Formate: Ordnereingabe) -> vereinigen -> Herkunft in die Auftragszeile (auch bei Fehlern) -> Hauptlauf -> Ergebnis pruefen -> Ablage -> schlanke Antwort.
 * Lesepfad der Eingabe: AssetSpeicher.readStorageStream(adresse, storage_key, 0, groesse) mit Schluessel und Art NUR aus dem Index (speicherVon); die sha256 prueft blender-tar beim Uebergeben.
 *  B1: liefert speicherVon null, scheitert der GANZE Auftrag (speicher_fehlt), nie still mit weniger Dateien.
 *  B2: sha256_abweichend/groesse_abweichend aus dem Tar wird zu eingabe_veraltet; die transport_revision steht in der Herkunft.
 *  B3: nie ein storage_key oder Serverpfad in Fehlertexten: Oeffnungsfehler gehen nur mit ihrem Code weiter, und jeder Fehlertext wird von bekannten Schluesseln bereinigt.
 * Abbruch (S4): signal wird VOR jedem Teillauf, vor dem Hauptlauf und vor der Ablage geprueft und an Runner und Eingabe-Tar (Share-Lesestrom) weitergegeben.
 */
import { Buffer } from 'node:buffer';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Readable } from 'node:stream';
import {
  baueBlenderAuftrag, BLENDER_ORCHESTRIERUNG_GRENZEN, blenderBibliotheksPfade, filtereBlenderVerweisArten, ladeBlenderIndex, ladeBlenderOrdner, legeBlenderErgebnisAlsAssetAb,
  loeseBlenderVerweis, pruefeBlenderErgebnis, schreibeBlenderAuftragHerkunft, speicherVon, vereinigeBlenderEingaben, waehleBlenderEingabe, waehleBlenderOrdnerEingabe,
} from '@synapse/core';
import type { BlenderAuftrag, BlenderDb, BlenderEingabeWahl, BlenderErgebnisQuelle, BlenderIndexEintrag, BlenderPlatzArt } from '@synapse/core';
import { fuehreBlenderAuftragAus } from './blender-bruecke-lauf.js';
import type { BlenderAbbruchSignal, BlenderLaufErgebnis, BlenderLaufOptionen } from './blender-bruecke-lauf.js';
import { BlenderTarFehler } from './blender-tar.js';
import type { BlenderEingabeDatei } from './blender-tar.js';
import type { BlenderLaufAbschluss, BlenderLaufRegister } from './blender-lauf-register.js';

const MIB = 1024 * 1024;

/** Lesezugriff auf den Share (AssetSpeicher.readStorageStream). Als Abhaengigkeit, damit der Dienst ohne Speicher testbar ist. */
export interface BlenderSpeicherLeser {
  readStorageStream(adresse: { bereich: 'projekt'; ziel_ref: string; storage_kind: string; logischer_pfad: string }, storageKey: string, offset?: number, groesse?: number): Promise<Readable>;
}

export interface BlenderDienstAbhaengigkeiten {
  db: BlenderDb;
  register: Pick<BlenderLaufRegister, 'fuehreAus'>;
  speicher: BlenderSpeicherLeser;
  /** Docker, Arbeitsverzeichnis, Instanz, Limits fuer den Runner. */
  lauf?: Pick<BlenderLaufOptionen, 'docker' | 'arbeitsVerz' | 'instanz' | 'cpus' | 'speicherMb'>;
  /** Austauschbar fuer Tests (Fake-Runner, Fake-Pruefung, Fake-Ablage, Fake-Index). */
  fuehreAus?: typeof fuehreBlenderAuftragAus;
  pruefeErgebnis?: typeof pruefeBlenderErgebnis;
  legeAb?: typeof legeBlenderErgebnisAlsAssetAb;
  ablage?: Parameters<typeof legeBlenderErgebnisAlsAssetAb>[1];
  ladeIndex?: typeof ladeBlenderIndex;
  ladeOrdner?: typeof ladeBlenderOrdner;
  jetzt?: () => number;
  neueJobId?: () => string;
}

export interface BlenderDienstAuftrag {
  auftrag_id: string;
  project: string;
  /** Geprueft gebauter Auftrag (baueBlenderAuftrag); file_path ist die Hauptdatei. */
  auftrag: BlenderAuftrag;
  /** Konkrete Blender-Version (z. B. 5.1.1, aus waehleBlenderVersion); das Image heisst synapse-blender:<version>. */
  version: string;
  knoten: string;
}

/** Belegt EINEN Platz (vorschau -> render, sonst bearbeitung) und fuehrt darin die gesamte Pipeline aus (Teillaeufe, Hauptlauf, Ablage). */
export function fuehreBlenderDienstAus(dep: BlenderDienstAbhaengigkeiten, a: BlenderDienstAuftrag): ReturnType<BlenderLaufRegister['fuehreAus']> {
  const art: BlenderPlatzArt = a.auftrag.operation === 'vorschau' ? 'render' : 'bearbeitung';
  return dep.register.fuehreAus(a.auftrag_id, art, (signal: BlenderAbbruchSignal) => fuehreBlenderPipelineAus(dep, a, signal));
}

const codeVon = (e: unknown): string => {
  const c = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  return typeof c === 'string' && /^[a-z0-9_]{1,40}$/i.test(c) ? c : 'unbekannt';
};

/** Eingabedatei fuer den Runner. null = kein interner Speicherzugriff im Index (B1: ein Fehler fuer den ganzen Auftrag). */
function dateiVon(dep: BlenderDienstAbhaengigkeiten, project: string, e: BlenderIndexEintrag): BlenderEingabeDatei | null {
  const s = speicherVon(e);
  if (!s || typeof e.sha256 !== 'string') return null;
  const sha256 = e.sha256;
  return {
    pfad: e.pfad, groesse: e.groesse, sha256,
    oeffne: async () => {
      try { return await dep.speicher.readStorageStream({ bereich: 'projekt', ziel_ref: project, storage_kind: s.storage_kind, logischer_pfad: e.pfad }, s.storage_key, 0, e.groesse); }
      catch (err) { throw new BlenderTarFehler('lesen_fehlgeschlagen', 'Eingabedatei nicht lesbar (' + codeVon(err) + '): ' + e.pfad.slice(0, 200)); }
    },
  };
}

/** B2/B3: macht aus dem Fehlertext des Runners einen Code und einen sauberen Text. */
export function mappeBlenderLaufFehler(l: Pick<BlenderLaufErgebnis, 'fehler' | 'abbruch'>): { code: string; text: string } {
  const f = l.fehler ?? '';
  if (/^eingabe: (sha256_abweichend|groesse_abweichend)\b/.test(f)) return { code: 'eingabe_veraltet', text: 'Eine Eingabedatei hat sich waehrend des Laufs geaendert (neue Revision).' };
  if (/^eingabe: lesen_fehlgeschlagen\b/.test(f)) return { code: 'eingabe_nicht_lesbar', text: 'Eine Eingabedatei war nicht lesbar.' };
  if (l.abbruch === 'abbruch' || /^eingabe: abgebrochen\b/.test(f)) return { code: 'abgebrochen', text: 'Der Lauf wurde abgebrochen.' };
  if (l.abbruch === 'zeit') return { code: 'zeitlimit', text: 'Das Zeitlimit wurde erreicht.' };
  const m = /^blender_exit_(\d{1,3})\b/.exec(f);
  if (m) return { code: 'blender_exit_' + m[1], text: 'Blender endete mit Exit-Code ' + m[1] + '.' };
  // K1 (ahorn 20377413): nie den Rohtext des Runners (Docker-/Dateimeldungen koennen Serverpfade tragen), nur ein fester Text mit der Fehlerklasse.
  const klasse = /^(container|ergebnis|attach|eingabe)\b/.exec(f);
  return { code: 'lauf_fehler', text: 'Der Lauf ist fehlgeschlagen (' + (klasse ? klasse[1] : 'unbekannt') + ').' };
}

/** Liest Bereiche aus dem Wegwerfverzeichnis des Runners (nur unterhalb von <verzeichnis>/ausgabe). */
function ergebnisLeser(verzeichnis: string): BlenderErgebnisQuelle {
  const wurzel = path.join(verzeichnis, 'ausgabe');
  return {
    async liesBereich(pfad: string, offset: number, laenge: number): Promise<Buffer> {
      const ziel = path.resolve(wurzel, pfad);
      if (!ziel.startsWith(wurzel + path.sep)) throw new Error('pfad_ungueltig');
      const fh = await open(ziel, 'r');
      try {
        const buf = Buffer.alloc(laenge);
        const { bytesRead } = await fh.read(buf, 0, laenge, offset);
        return buf.subarray(0, bytesRead);
      } finally { await fh.close(); }
    },
  };
}

type TeilErgebnis = { ok: true; verweise: unknown[]; gekappt: boolean } | { ok: false; code: string; text: string };

/** Ein Teillauf 'abhaengigkeiten': Eingabe NUR die eine Datei, derselbe Lesepfad wie der Hauptlauf (W2). */
async function teillauf(dep: BlenderDienstAbhaengigkeiten, a: BlenderDienstAuftrag, eintrag: BlenderIndexEintrag, signal: BlenderAbbruchSignal): Promise<TeilErgebnis> {
  let teil: BlenderAuftrag;
  try { teil = baueBlenderAuftrag({ operation: 'abhaengigkeiten', file_path: eintrag.pfad }, (dep.neueJobId ?? randomUUID)()); }
  catch (e) { return { ok: false, code: 'auftrag_ungueltig', text: 'Der Teilauftrag ist ungueltig (' + codeVon(e) + ').' }; }
  const d = dateiVon(dep, a.project, eintrag);
  if (!d) return { ok: false, code: 'speicher_fehlt', text: 'Fuer ' + eintrag.pfad.slice(0, 200) + ' fehlt der Speicherzugriff.' };
  const lauf = await (dep.fuehreAus ?? fuehreBlenderAuftragAus)(teil, [d], { image: 'synapse-blender:' + a.version, ...dep.lauf, signal });
  try {
    if (!lauf.ok) { const m = mappeBlenderLaufFehler(lauf); return { ok: false, code: m.code, text: m.text }; }
    const p = await (dep.pruefeErgebnis ?? pruefeBlenderErgebnis)(teil, lauf.dateien, ergebnisLeser(lauf.verzeichnis));
    if (!p.ok) return { ok: false, code: 'ergebnis_' + p.code, text: p.meldung };
    if (!p.abhaengigkeiten) return { ok: false, code: 'ergebnis_abhaengigkeiten_ungueltig', text: 'Das Ergebnis enthaelt keine Verweisliste.' };
    return { ok: true, verweise: p.abhaengigkeiten.verweise, gekappt: p.abhaengigkeiten.gekappt };
  } finally { await lauf.aufraeumen().catch(() => undefined); }
}

type Bestimmt = { ok: true; merged: Extract<ReturnType<typeof vereinigeBlenderEingaben>, { ok: true }>; bibliotheken_gekappt: string | null; teillaeufe: number } | { ok: false; code: string; text: string };

/** S1-S3: Eingabe bestimmen. Breitensuche ueber Bibliotheken, jede Datei einmal, hoechstens laeufeMax Teillaeufe, vorlaufMs Gesamtzeit, tiefeMax Tiefe; gekappt wird SICHTBAR gemeldet. */
async function bestimmeEingabe(dep: BlenderDienstAbhaengigkeiten, a: BlenderDienstAuftrag, signal: BlenderAbbruchSignal, start: number): Promise<Bestimmt> {
  const G = BLENDER_ORCHESTRIERUNG_GRENZEN;
  const jetzt = dep.jetzt ?? Date.now;
  const haupt = a.auftrag.file_path;
  const ladeIndex = dep.ladeIndex ?? ladeBlenderIndex;
  if (!/\.blend$/i.test(haupt)) {
    const kandidaten = await (dep.ladeOrdner ?? ladeBlenderOrdner)(dep.db, a.project, haupt);
    const w = waehleBlenderOrdnerEingabe({ haupt, kandidaten });
    if (!w.ok) return { ok: false, code: w.code, text: w.meldung };
    const m = vereinigeBlenderEingaben(haupt, [w]);
    return m.ok ? { ok: true, merged: m, bibliotheken_gekappt: null, teillaeufe: 0 } : { ok: false, code: m.code, text: m.meldung };
  }
  const wahlen: BlenderEingabeWahl[] = [];
  const besucht = new Set<string>();
  const warte: Array<{ pfad: string; tiefe: number }> = [{ pfad: haupt, tiefe: 0 }];
  let laeufe = 0;
  let gekappt: string | null = null;
  while (warte.length > 0) {
    const it = warte.shift() as { pfad: string; tiefe: number };
    if (besucht.has(it.pfad)) continue;
    besucht.add(it.pfad);
    if (signal.aborted) return { ok: false, code: 'abgebrochen', text: 'Der Auftrag wurde abgebrochen.' };
    if (laeufe >= G.laeufeMax) { gekappt = gekappt ?? 'laeufe'; break; }
    if (jetzt() - start > G.vorlaufMs) { gekappt = gekappt ?? 'zeit'; break; }
    const e0 = (await ladeIndex(dep.db, a.project, [it.pfad])).get(it.pfad);
    if (!e0) { if (it.tiefe === 0) return { ok: false, code: 'hauptdatei_fehlt', text: 'Die Hauptdatei ist nicht (fertig) im Asset-Index des Projekts.' }; continue; }
    laeufe++;
    const t = await teillauf(dep, a, e0, signal);
    if (!t.ok) {
      if (it.tiefe === 0 || t.code === 'abgebrochen' || t.code === 'speicher_fehlt') return { ok: false, code: t.code, text: t.text };
      gekappt = gekappt ?? 'bibliothek_fehlgeschlagen';
      continue;
    }
    const aufgeloest: string[] = [];
    for (const v of t.verweise) {
      const roh = typeof v === 'object' && v !== null ? (v as { pfad?: unknown }).pfad : v;
      const u = loeseBlenderVerweis(it.pfad, roh);
      if (u.ok) aufgeloest.push(u.pfad);
    }
    const index = await ladeIndex(dep.db, a.project, [it.pfad, ...aufgeloest]);
    const w = waehleBlenderEingabe({ haupt: it.pfad, verweise: filtereBlenderVerweisArten(t.verweise), index, gekappt: t.gekappt });
    if (!w.ok) {
      if (it.tiefe === 0) return { ok: false, code: w.code, text: w.meldung };
      gekappt = gekappt ?? 'bibliothek_fehlgeschlagen';
      continue;
    }
    wahlen.push(w);
    for (const lib of blenderBibliotheksPfade(it.pfad, t.verweise)) {
      if (besucht.has(lib)) continue;
      const e = index.get(lib);
      if (!e || typeof e.sha256 !== 'string') continue;
      if (it.tiefe + 1 > G.tiefeMax) { gekappt = gekappt ?? 'tiefe'; continue; }
      warte.push({ pfad: lib, tiefe: it.tiefe + 1 });
    }
  }
  if (wahlen.length === 0) return { ok: false, code: 'hauptdatei_fehlt', text: 'Die Eingabe konnte nicht bestimmt werden.' };
  const m = vereinigeBlenderEingaben(haupt, wahlen);
  return m.ok ? { ok: true, merged: m, bibliotheken_gekappt: gekappt, teillaeufe: laeufe } : { ok: false, code: m.code, text: m.meldung };
}

const GRUND_TEXT: Record<string, string> = {
  laeufe: 'hoechstens ' + String(BLENDER_ORCHESTRIERUNG_GRENZEN.laeufeMax) + ' Teillaeufe',
  zeit: String(BLENDER_ORCHESTRIERUNG_GRENZEN.vorlaufMs / 1000) + ' s fuer die Vorlaeufe',
  tiefe: 'Bibliotheken nur bis Tiefe ' + String(BLENDER_ORCHESTRIERUNG_GRENZEN.tiefeMax),
  bibliothek_fehlgeschlagen: 'eine Bibliothek konnte nicht gelesen werden',
};

/** Die Pipeline eines Auftrags (im belegten Platz). Wirft nicht absichtlich; jeder Fehler wird zu einem BlenderLaufAbschluss mit fehler_code. */
export async function fuehreBlenderPipelineAus(dep: BlenderDienstAbhaengigkeiten, a: BlenderDienstAuftrag, signal: BlenderAbbruchSignal): Promise<BlenderLaufAbschluss> {
  const jetzt = dep.jetzt ?? Date.now;
  const start = jetzt();
  const schluessel = new Set<string>();
  let phase = 'pipeline';
  if (dep.lauf?.arbeitsVerz) schluessel.add(dep.lauf.arbeitsVerz);
  // K1 (ahorn 20377413): bekannte Storage-Keys und Verzeichnisse raus, dazu jeder absolute Pfad (Unix /..., Laufwerk C:\...) bis zum naechsten Trennzeichen.
  const schrubbe = (t: string): string => {
    let s = t;
    for (const k of schluessel) if (k.length >= 4) s = s.split(k).join('[intern]');
    s = s.replace(/(^|[\s'"(=:])((?:[A-Za-z]:[\\/]|\/)[^\s'")]*)/g, '$1[pfad]');
    return s.slice(0, 500);
  };
  const fehler = (code: string, text: string, ergebnis?: unknown): BlenderLaufAbschluss => ({ ok: false, fehler_code: code, fehler_text: schrubbe(text), dauer_ms: jetzt() - start, ergebnis });
  try {
    if (signal.aborted) return fehler('abgebrochen', 'Der Auftrag wurde vor dem Start abgebrochen.');
    const b = await bestimmeEingabe(dep, a, signal, start);
    if (!b.ok) return fehler(b.code, b.text);
    const m = b.merged;
    for (const e of m.eingabe) { const s = speicherVon(e); if (s) schluessel.add(s.storage_key); }
    // F3/B2: Herkunft so frueh wie moeglich, AUCH bei Fehlern des Laufs (Revisionen statt Storage-Keys).
    const herkunftOk = await schreibeBlenderAuftragHerkunft(dep.db, a.auftrag_id, {
      manifest_hash: m.manifest_hash, blender_version: a.version, knoten: a.knoten,
      eingabe_revisionen: Object.fromEntries(m.eingabe.map((e: BlenderIndexEintrag) => [e.pfad, e.revision ?? null])),
    });
    if (!herkunftOk) return fehler('abgebrochen', 'Der Auftrag ist nicht mehr aktiv.');
    const eingabeInfo = {
      dateien: m.eingabe.length, bytes: m.summe_bytes, teillaeufe: b.teillaeufe,
      fehlend: m.fehlend, fehlend_gesamt: m.fehlend_gesamt, nicht_unterstuetzt: m.nicht_unterstuetzt, nicht_unterstuetzt_gesamt: m.nicht_unterstuetzt_gesamt,
      abgelehnt_gesamt: m.abgelehnt_gesamt, verweise_gekappt: m.verweise_gekappt,
      bibliotheken_gekappt: b.bibliotheken_gekappt === null ? null : { grund: b.bibliotheken_gekappt, grenze: GRUND_TEXT[b.bibliotheken_gekappt] ?? b.bibliotheken_gekappt },
    };
    const herkunftInfo = { version: a.version, knoten: a.knoten, manifest_hash: m.manifest_hash };
    const dateien: BlenderEingabeDatei[] = [];
    for (const e of m.eingabe) {
      const d = dateiVon(dep, a.project, e);
      if (!d) return fehler('speicher_fehlt', 'Fuer ' + e.pfad.slice(0, 200) + ' fehlt der Speicherzugriff; der Auftrag wird nicht mit weniger Dateien ausgefuehrt.', { eingabe: eingabeInfo, herkunft: herkunftInfo });
      dateien.push(d);
    }
    if (signal.aborted) return fehler('abgebrochen', 'Der Auftrag wurde abgebrochen.');
    const lauf = await (dep.fuehreAus ?? fuehreBlenderAuftragAus)(a.auftrag, dateien, { image: 'synapse-blender:' + a.version, ...dep.lauf, signal });
    schluessel.add(lauf.verzeichnis);
    try {
      if (!lauf.ok) { const f = mappeBlenderLaufFehler(lauf); return fehler(f.code, f.text, { eingabe: eingabeInfo, herkunft: herkunftInfo }); }
      const p = await (dep.pruefeErgebnis ?? pruefeBlenderErgebnis)(a.auftrag, lauf.dateien, ergebnisLeser(lauf.verzeichnis));
      if (!p.ok) return fehler('ergebnis_' + p.code, p.meldung, { eingabe: eingabeInfo, herkunft: herkunftInfo });
      let datei: { pfad: string; asset_id: string; revision: string; groesse: number; breite?: number; hoehe?: number } | null = null;
      if (p.asset) {
        if (signal.aborted) return fehler('abgebrochen', 'Der Auftrag wurde vor der Ablage abgebrochen.');
        const asset = p.asset;
        phase = 'ablage';
        const abgelegt = await (dep.legeAb ?? legeBlenderErgebnisAlsAssetAb)({
          auftrag_id: a.auftrag_id, asset,
          oeffne: () => createReadStream(path.join(lauf.verzeichnis, 'ausgabe', asset.name), { highWaterMark: 1 * MIB }),
          herkunft: { art: asset.art, quelle_datei: a.auftrag.file_path, quelle_manifest_hash: m.manifest_hash, operation: a.auftrag.operation, blender_version: a.version, knoten: a.knoten, dauer_ms: lauf.dauer_ms },
        }, dep.ablage ?? {});
        datei = { pfad: abgelegt.pfad, asset_id: abgelegt.asset_id, revision: abgelegt.revision, groesse: asset.groesse, ...(asset.breite !== undefined ? { breite: asset.breite } : {}), ...(asset.hoehe !== undefined ? { hoehe: asset.hoehe } : {}) };
      }
      const hinweise = [...p.hinweise];
      if (b.bibliotheken_gekappt !== null) hinweise.push('Die Eingabe ist unvollstaendig (' + (GRUND_TEXT[b.bibliotheken_gekappt] ?? b.bibliotheken_gekappt) + '); fehlende Bibliotheken zeigen sich im Ergebnis, z. B. als rosa Flaechen.');
      const verweise = p.abhaengigkeiten ? { liste: p.abhaengigkeiten.verweise.slice(0, 50), gesamt: p.abhaengigkeiten.gesamt ?? p.abhaengigkeiten.verweise.length, gekappt: p.abhaengigkeiten.gekappt } : null;
      return {
        ok: true, dauer_ms: jetzt() - start,
        ergebnis: { operation: a.auftrag.operation, ...(datei ? { ergebnis: datei } : {}), ...(p.info ? { info: p.info } : {}), ...(verweise ? { verweise } : {}), herkunft: herkunftInfo, eingabe: eingabeInfo, hinweise },
      };
    } finally { await lauf.aufraeumen().catch(() => undefined); }
  } catch (e) {
    // K1: nie e.message (fs-/DB-Meldungen tragen Serverpfade); nur Code. Aus der Ablage: ablage_<code>, sonst intern_<code>.
    return phase === 'ablage'
      ? fehler('ablage_' + codeVon(e), 'Die Ablage des Ergebnisses ist fehlgeschlagen (' + codeVon(e) + ').')
      : fehler('intern_' + codeVon(e), 'Interner Fehler (' + codeVon(e) + ').');
  }
}
