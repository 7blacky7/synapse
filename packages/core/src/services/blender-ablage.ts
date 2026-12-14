/**
 * P32-T10 Teil (b) (ahorn af9423b7 F1/F2/F4, Korrektur 44fee182 M1-M3): Ablage EINER geprueften Ergebnisdatei als Projekt-Asset und Loeschweg fuer verwaiste Ergebnisdateien.
 * Schreibweg: AssetUploadKern (erstellen, teil, finalisieren) mit der VORHANDENEN Quelle 'share' (ohne shareScan: die echte Basis wird geprueft, neue Dateien werden angelegt - seit 38948),
 * host_id 'blender-api'. Keine neue Quelle, keine Schema-Aenderung, keine Migration (M2). Vorlage ist reverse-uebernehmen.ts.
 *  - A1: pruefeBlenderAuftragAktiv DIREKT VOR dem Upload (Projekt aus dem AUFTRAG, nie vom Aufrufer). Alles, was legeBlenderErgebnisAn an Eingaben pruefen wuerde (Quelle, Operation, Hash, Art, Pfad),
 *    wird ebenfalls VOR dem Upload geprueft (pruefeBlenderErgebnisVorab), damit eine Abweichung nie erst im Rueckruf auffaellt.
 *  - M1 RUECKRUF WIRFT NICHT ABSICHTLICH: Nach der Vorbereitung behaelt publish() bei jedem Fehler Journal UND Bereichssperre bis zu einer Wiederherstellung (die Datei ist dann schon sichtbar, die Zeile
 *    bleibt 'prepared', alle weiteren Veroeffentlichungen des Projekts scheitern an der Sperre). Darum sperrt der Rueckruf (nachProjektPublikation) die Auftragszeile und legt den Datensatz NUR an, wenn der
 *    Auftrag noch 'laeuft'; sonst legt er keinen an und die Veroeffentlichung schliesst ab. Nach finalisieren wird der Datensatz gesucht; fehlt er, wirft die Ablage auftrag_beendet: die Datei ist dann
 *    'ready' OHNE Datensatz - genau das findet findeVerwaisteBlenderDateien bei abgebrochen/fehler (Z3). Es bleibt nur ein echter Datenbankfehler im Rueckruf (Test 'Rueckruf wirft' in D2, Weg: die
 *    vorhandene Wiederherstellung der Bereichssperre/des Journals).
 *  - Liegt derselbe Inhalt schon da (Wiederholung nach Absturz), liefert erstellen die Sitzung sofort 'finalisiert' und der Rueckruf laeuft nicht: dann wird der Datensatz getrennt und idempotent
 *    angelegt (B3). Anderer Inhalt am Ziel -> ergebnis_schon_vorhanden, nie ueberschreiben.
 *  - Bei Bereichssperre und transfer_limit wird mit NEUER Sitzung (eigener idempotency_key je Versuch; eine gescheiterte Sitzung ist endgueltig) wiederholt, je Projekt nacheinander. Jeder Versuch
 *    laedt neu hoch (bis 256 MB), die alte Sitzung zaehlt bis zum Ablauf gegen die Projektquote (ahorn K2).
 *  - Genau EINE Asset-Datei je Auftrag bei vorschau und export (F4); info und abhaengigkeiten legen nichts ab.
 * Loeschweg (F2): AssetManifestKern({quelle:'share'}).mutieren(ctx,'loeschen',...) mit fester event_id blender-verwaist:<asset_id>:<revision>; mit Quelle 'pc' waere der Pfad gesperrt.
 */
import { Buffer } from 'node:buffer';
import type { Readable } from 'node:stream';
import { setTimeout, setInterval, clearInterval } from 'node:timers';
import { getPool } from '../db/client.js';
import { getAssetKonfiguration } from '../config/asset-konfig.js';
import type { AssetKonfiguration } from '../config/asset-konfig.js';
import { AssetUploadKern, AssetUploadFehler } from './asset-upload.js';
import type { AssetUploadDb, AssetUploadKontext } from './asset-upload.js';
import { AssetManifestKern } from './asset-manifest.js';
import type { AssetMutationEingang } from './asset-manifest.js';
import { ASSET_BEREICHSSPERRE_MELDUNG } from './asset-speicher.js';
import { blenderAusgabePfad } from './blender-bruecke.js';
import { istBlenderErgebnisPfad } from './blender-pfade.js';
import { legeBlenderErgebnisAn, pruefeBlenderErgebnisVorab } from './blender-ergebnisse.js';
import type { BlenderDb, BlenderErgebnisEingang } from './blender-ergebnisse.js';
import { pruefeBlenderAuftragAktiv } from './blender-auftrag-steuerung.js';
import type { BlenderVerwaisteDatei } from './blender-auftrag-steuerung.js';
import type { BlenderErgebnisAsset } from './blender-ergebnis-pruefung.js';

export const BLENDER_API_HOST = 'blender-api';
export const BLENDER_ABLAGE_SPERRE_VERSUCHE = 5;
/** W1 (ahorn): Upload-Sitzungen, die in DIESEM Prozess gerade veroeffentlicht werden (grosse Exporte koennen laenger dauern als die Lease). Der Waechter baut sie nie zurueck. */
export const BLENDER_LAUFENDE_ABLAGEN = new Set<string>();

export class BlenderAblageFehler extends Error {
  constructor(public readonly code: 'ergebnis_schon_vorhanden' | 'auftrag_beendet' | 'pfad_nicht_im_auftragsordner' | 'veroeffentlichung_gesperrt', message: string) { super(message); this.name = 'BlenderAblageFehler'; }
}

/** Herkunft des Ergebnisses (aus dem Auftrag und dem Lauf); Projekt, Ausloeser, Pfad, Asset und Pruefsumme setzt die Ablage selbst. */
export type BlenderAblageHerkunft = Pick<BlenderErgebnisEingang, 'art' | 'quelle_datei' | 'quelle_manifest_hash' | 'operation' | 'blender_version' | 'knoten'> & Partial<Pick<BlenderErgebnisEingang, 'kamera' | 'parameter' | 'dauer_ms'>>;

export interface BlenderAblageEingabe {
  auftrag_id: string;
  /** Das GEPRUEFTE Asset (pruefeBlenderErgebnis). */
  asset: BlenderErgebnisAsset;
  /** Liest die Bytes der Datei im Wegwerfverzeichnis (am besten mit grossen Lesestuecken, z. B. highWaterMark 1 MB); wird je Versuch neu aufgerufen und von der Ablage geschlossen. */
  oeffne: () => Readable;
  herkunft: BlenderAblageHerkunft;
}
export interface BlenderAblageErgebnis { asset_id: string; revision: string; pfad: string; ergebnis_id: string; unveraendert: boolean; versuche: number; }

const projektKette = new Map<string, Promise<void>>();
async function nacheinander<T>(project: string, fn: () => Promise<T>): Promise<T> {
  const vor = projektKette.get(project) ?? Promise.resolve();
  let frei: () => void = () => undefined;
  const meins = new Promise<void>((r) => { frei = r; });
  const kette = vor.then(() => meins);
  projektKette.set(project, kette);
  await vor;
  try { return await fn(); } finally { frei(); if (projektKette.get(project) === kette) projektKette.delete(project); }
}

function istWiederholbar(e: unknown): boolean {
  return e instanceof AssetUploadFehler && (e.code === 'transfer_limit' || (e.code === 'konflikt' && String(e.message).includes(ASSET_BEREICHSSPERRE_MELDUNG)));
}

/** Legt das geprueftes Ergebnis als Asset ab und schreibt den Herkunfts-Datensatz (ein Asset je Auftrag). Wirft BlenderAblageFehler / AssetUploadFehler / BlenderErgebnisFehler. */
export async function legeBlenderErgebnisAlsAssetAb(e: BlenderAblageEingabe, o: { db?: AssetUploadDb; konfiguration?: AssetKonfiguration; sperreWarteMs?: number } = {}): Promise<BlenderAblageErgebnis> {
  const db = (o.db ?? getPool()) as unknown as AssetUploadDb;
  const bdb = db as unknown as BlenderDb;
  const cfg = o.konfiguration ?? getAssetKonfiguration();
  // A1: vor jedem Schreiben; das Projekt kommt aus dem Auftrag.
  const { project } = await pruefeBlenderAuftragAktiv(bdb, e.auftrag_id);
  const pfad = blenderAusgabePfad(e.auftrag_id, e.asset.name);
  const eingang = (assetId: string, revision: string): BlenderErgebnisEingang => ({
    ...e.herkunft, auftrag_id: e.auftrag_id, pfad, asset_id: assetId, asset_revision: revision,
    sha256: e.asset.sha256, groesse: e.asset.groesse, breite: e.asset.breite ?? null, hoehe: e.asset.hoehe ?? null,
  });
  // M1: alles, was der Datensatz spaeter pruefen wuerde (Pfad im Auftragsordner, Art, Hash, Quelle, Operation), jetzt - nicht erst im Rueckruf.
  await pruefeBlenderErgebnisVorab(bdb, eingang('0', '1'));
  const warteMs = o.sperreWarteMs ?? 150;
  return nacheinander(project, async () => {
    const alt = (await db.query('SELECT id::text AS id, transport_revision::text AS revision, transport_sha256, storage_status, deleted_at FROM asset_files WHERE project=$1 AND file_path=$2', [project, pfad])).rows[0];
    if (alt && !(alt.deleted_at == null && alt.storage_status === 'ready' && String(alt.transport_sha256) === e.asset.sha256)) {
      throw new BlenderAblageFehler('ergebnis_schon_vorhanden', 'Am Ergebnispfad liegt schon eine Datei mit anderem Inhalt oder in anderem Zustand; sie wird nicht ueberschrieben.');
    }
    if (alt) {
      // B3: derselbe Inhalt liegt schon ready am Ziel -> KEIN Upload, nur der Datensatz (idempotent). Ein zweites erstellen() mit der Basisrevision des vorhandenen Assets
      // waere unter demselben idempotency_key ein idempotency_konflikt (D2 t323: der Auftrag der ersten Ablage hatte basis_revision '0').
      await legeBlenderErgebnisAn(bdb, eingang(String(alt.id), String(alt.revision)));
      const z0 = (await db.query('SELECT id::text AS id FROM blender_ergebnisse WHERE auftrag_id=$1 AND pfad=$2', [e.auftrag_id, pfad])).rows[0];
      if (!z0) throw new BlenderAblageFehler('auftrag_beendet', 'Es wurde kein Datensatz angelegt.');
      return { asset_id: String(alt.id), revision: String(alt.revision), pfad, ergebnis_id: String(z0.id), unveraendert: true, versuche: 0 };
    }
    const basis = '0';
    const versuchInnen = async (nr: number, merke: (id: string) => void): Promise<BlenderAblageErgebnis> => {
      const kern = new AssetUploadKern({
        db, konfiguration: cfg, quelle: 'share',
        nachProjektPublikation: async (d, _s, r) => {
          // Gleiche Transaktion wie die Veroeffentlichung. NICHT werfen (M1): Journal und Bereichssperre blieben sonst bis zu einer Wiederherstellung stehen.
          const a = (await d.query('SELECT status FROM blender_auftraege WHERE id=$1 FOR UPDATE', [e.auftrag_id])).rows[0];
          if (!a || String(a.status) !== 'laeuft') return;
          await legeBlenderErgebnisAn(d as unknown as BlenderDb, eingang(String(r.asset_id), String(r.revision)));
        },
      });
      const ctx: AssetUploadKontext = { bereich: 'projekt', ziel_ref: project, host_id: BLENDER_API_HOST };
      // Jeder Versuch braucht eine eigene Sitzung: eine an der Bereichssperre gescheiterte Sitzung ist terminal.
      const sitzung = await kern.erstellen(ctx, {
        logischer_pfad: pfad, storage_kind: 'assets', groesse: e.asset.groesse, sha256: e.asset.sha256, basis_revision: basis,
        idempotency_key: 'blender:' + e.auftrag_id + ':' + e.asset.name + (nr > 1 ? ':' + String(nr) : ''), mime_type: e.asset.mime,
      });
      merke(sitzung.id);
      const unveraendert = sitzung.status === 'finalisiert';
      if (!unveraendert) {
        const quelle = e.oeffne();
        try {
          // Stuecke sammeln statt je Lesestueck neu zu kopieren (K1).
          let teile: Buffer[] = [];
          let n = 0;
          let offset = 0;
          for await (const t of quelle) {
            const b = Buffer.from(t as Uint8Array);
            teile.push(b);
            n += b.length;
            if (n < cfg.speicher.chunkBytes) continue;
            let alle = Buffer.concat(teile, n);
            teile = [];
            n = 0;
            while (alle.length >= cfg.speicher.chunkBytes) {
              await kern.teil(ctx, sitzung.id, offset, cfg.speicher.chunkBytes, [alle.subarray(0, cfg.speicher.chunkBytes)]);
              offset += cfg.speicher.chunkBytes;
              alle = alle.subarray(cfg.speicher.chunkBytes);
            }
            if (alle.length) { teile = [alle]; n = alle.length; }
          }
          if (n > 0) { const rest = Buffer.concat(teile, n); await kern.teil(ctx, sitzung.id, offset, rest.length, [rest]); }
        } finally { quelle.destroy(); }
      }
      const r = await kern.finalisieren(ctx, sitzung.id);
      // Derselbe Inhalt lag schon da: der Rueckruf lief nicht, der Datensatz kommt getrennt (idempotent, B3).
      if (unveraendert) await legeBlenderErgebnisAn(bdb, eingang(String(r.asset_id), String(r.revision)));
      const z = (await db.query('SELECT id::text AS id FROM blender_ergebnisse WHERE auftrag_id=$1 AND pfad=$2', [e.auftrag_id, pfad])).rows[0];
      // M3: kein leerer Erfolg. Fehlt der Datensatz (Auftrag endete waehrend der Veroeffentlichung), liegt die Datei ready OHNE Datensatz und wird als verwaist gefunden/geloescht (Z3).
      if (!z) throw new BlenderAblageFehler('auftrag_beendet', 'Der Auftrag endete waehrend der Veroeffentlichung; es wurde kein Datensatz angelegt, die Datei wird als verwaist bereinigt.');
      return { asset_id: String(r.asset_id), revision: String(r.revision), pfad, ergebnis_id: String(z.id), unveraendert, versuche: nr };
    };
    const versuch = async (nr: number): Promise<BlenderAblageErgebnis> => {
      const ids = new Set<string>();
      try { return await versuchInnen(nr, (id) => { ids.add(id); BLENDER_LAUFENDE_ABLAGEN.add(id); }); }
      finally { for (const id of ids) BLENDER_LAUFENDE_ABLAGEN.delete(id); }
    };
    for (let nr = 1; ; nr++) {
      try { return await versuch(nr); } catch (err) {
        if (!istWiederholbar(err)) throw err;
        if (nr >= BLENDER_ABLAGE_SPERRE_VERSUCHE) throw new BlenderAblageFehler('veroeffentlichung_gesperrt', 'Eine andere Veroeffentlichung im Projekt haelt die Bereichssperre; spaeter erneut versuchen.');
        await new Promise<void>((res) => { setTimeout(res, warteMs * nr + Math.floor(Math.random() * warteMs)); });
      }
    }
  });
}

/**
 * Auflage ahorn: Nach dem Rueckbau (recovery/rollback) einer NEUEN Datei bleibt eine asset_files-Zeile mit storage_status 'legacy_local' OHNE Bytes (D2 t325). Sie wird hier entfernt, aber nur, wenn BEWIESEN ist,
 * dass die Datei nie veroeffentlicht war: Pfad im Ergebnisbereich assets/_blender/, nicht geloescht, kein storage_key, keine transport_revision, nichts vorbereitet, und KEINE Zeile in asset_revisionen,
 * asset_aenderungen oder asset_mutationen zu dieser asset_id. Sonst bleibt die Zeile (der Aufrufer meldet sie). true = Zeile entfernt.
 */
export async function entferneNeueLeereBlenderDateizeile(db: AssetUploadDb, project: string, pfad: string): Promise<boolean> {
  if (!istBlenderErgebnisPfad(pfad)) return false;
  const r = await db.query(
    "DELETE FROM asset_files f WHERE f.project=$1 AND f.file_path=$2 AND starts_with(lower(f.file_path), 'assets/_blender/') AND f.deleted_at IS NULL AND f.storage_key IS NULL AND f.transport_revision IS NULL "
    + 'AND f.prepared_upload_id IS NULL AND f.prepared_mutation_id IS NULL AND f.prepared_konflikt_id IS NULL '
    + 'AND NOT EXISTS (SELECT 1 FROM asset_revisionen x WHERE x.asset_id=f.id) AND NOT EXISTS (SELECT 1 FROM asset_aenderungen a WHERE a.asset_id=f.id) AND NOT EXISTS (SELECT 1 FROM asset_mutationen m WHERE m.asset_id=f.id) RETURNING f.id',
    [project, pfad]);
  return r.rows.length > 0;
}

export interface BlenderWiederherstellung { wiederhergestellt: string[]; offen: Array<{ sitzung: string; projekt: string; grund: string }>; /** Pfade, deren (leere) Dateizeile nach dem Rueckbau entfernt wurde. */ zeilen_entfernt: string[]; /** Pfade, deren Dateizeile bleibt (war nicht leer/neu oder das Entfernen scheiterte): zu melden, nicht zu loeschen. */ zeilen_behalten: string[]; /** W1: Sitzungen, die dieser Prozess gerade veroeffentlicht - nicht angefasst. */ uebersprungen: string[]; }

/**
 * WIEDERHERSTELLUNG (D2 t323, ahorn 44fee182): Scheitert die Veroeffentlichung NACH der Vorbereitung (z. B. echter Datenbankfehler im Rueckruf), behaelt publish() Journal und Bereichssperre; die Datei steht
 * 'prepared', die Upload-Sitzung 'vollstaendig'. Das ist gewollt (nur eine ausdrueckliche Recovery entscheidet), aber ohne Wiederherstellung blockiert es ALLE weiteren Veroeffentlichungen des Projekts.
 * Diese Funktion ruft fuer jede solche Sitzung des Dienstes (host_id blender-api, Bereich projekt, Status vollstaendig, FS-Publikation vorbereitet, Finalisiererlease ABGELAUFEN) die vorhandene
 * AssetUploadKern.recovery auf: Entscheidung 'rollback' (die Sitzung ist nicht finalisiert), FS-Wiederherstellung, Rollback der Dateizeile, Bereichssperre frei. Verwaisung bestaetigt der Dienst selbst:
 * nur Sitzungen mit ABGELAUFENER Lease und nur der eigene Host. Wiederholbar; Fehler einer Sitzung stoppen die uebrigen nicht (sie stehen unter 'offen').
 */
export async function stelleBlenderAblagenWiederHer(o: { db?: AssetUploadDb; konfiguration?: AssetKonfiguration; max?: number } = {}): Promise<BlenderWiederherstellung> {
  const db = (o.db ?? getPool()) as unknown as AssetUploadDb;
  const cfg = o.konfiguration ?? getAssetKonfiguration();
  const max = Math.max(1, Math.min(100, Math.floor(o.max ?? 20)));
  const r = await db.query(
    "SELECT id::text AS id, ziel_ref, logischer_pfad FROM asset_upload_sitzungen WHERE host_id=$1 AND bereich='projekt' AND status='vollstaendig' AND publish_operation IS NOT NULL AND finalisierer_bis < clock_timestamp() ORDER BY created_at LIMIT $2",
    [BLENDER_API_HOST, max]);
  const aus: BlenderWiederherstellung = { wiederhergestellt: [], offen: [], uebersprungen: [], zeilen_entfernt: [], zeilen_behalten: [] };
  for (const z of r.rows) {
    const sitzung = String(z.id), projekt = String(z.ziel_ref);
    if (BLENDER_LAUFENDE_ABLAGEN.has(sitzung)) { aus.uebersprungen.push(sitzung); continue; }
    try {
      const kern = new AssetUploadKern({ db, konfiguration: cfg, quelle: 'share' });
      await kern.recovery({ bereich: 'projekt', ziel_ref: projekt, host_id: BLENDER_API_HOST }, sitzung, { istVerwaist: async () => true });
      aus.wiederhergestellt.push(sitzung);
      // Auflage ahorn: die Zeile der NEUEN Datei bleibt nach dem Rollback als 'legacy_local' ohne Bytes zurueck; entfernen, wenn bewiesen nie veroeffentlicht. Ein Fehler hier macht die Wiederherstellung nicht ungeschehen.
      const pfad = String(z.logischer_pfad ?? '');
      // Seit P22-T363 (Plan 38985) loescht der Kern-Rollback die in DIESEM Upload angelegte leere Zeile schon selbst. Ist keine Zeile mehr da, gilt sie als entfernt (nicht als behalten).
      try {
        if (await entferneNeueLeereBlenderDateizeile(db, projekt, pfad)) aus.zeilen_entfernt.push(pfad);
        else if ((await db.query('SELECT 1 FROM asset_files WHERE project=$1 AND file_path=$2 LIMIT 1', [projekt, pfad])).rows.length === 0) aus.zeilen_entfernt.push(pfad);
        else aus.zeilen_behalten.push(pfad);
      } catch { aus.zeilen_behalten.push(pfad); }
    } catch (err) { aus.offen.push({ sitzung, projekt, grund: String((err as { code?: unknown }).code ?? (err as Error).message).slice(0, 120) }); }
  }
  return aus;
}

/** Prueft regelmaessig (Standard 60 s) auf stehengebliebene Veroeffentlichungen des Dienstes und stellt sie wieder her; nie ein Fehler nach aussen. */
export function starteBlenderAblageWaechter(o: { intervallMs?: number; db?: AssetUploadDb; konfiguration?: AssetKonfiguration; bei?: (r: BlenderWiederherstellung) => void } = {}): { beende: () => void } {
  let laeuft = false;
  const t = setInterval(() => {
    if (laeuft) return;
    laeuft = true;
    void stelleBlenderAblagenWiederHer({ db: o.db, konfiguration: o.konfiguration }).then((r) => { if (o.bei && (r.wiederhergestellt.length > 0 || r.offen.length > 0)) o.bei(r); }).catch(() => undefined).finally(() => { laeuft = false; });
  }, Math.max(1000, o.intervallMs ?? 60_000));
  if (typeof (t as { unref?: () => void }).unref === 'function') (t as { unref: () => void }).unref();
  return { beende: () => { clearInterval(t); } };
}

export interface BlenderLoeschKern { mutieren(ctx: AssetUploadKontext, art: 'loeschen', e: AssetMutationEingang): Promise<unknown>; }
export type BlenderLoeschStatus = 'geloescht' | 'nicht_bereit' | 'mutation_laeuft';

/**
 * Entfernt EINE verwaiste Ergebnisdatei ueber den Asset-Loeschweg (Tombstone, Loeschfenster). Wiederholbar: ein fertiger Aufruf liefert dasselbe Ergebnis, ein vor der Vorbereitung
 * gescheiterter laeuft neu. Zeilen, die nicht 'ready' sind, werden ausgelassen und gemeldet ('nicht_bereit'); 'mutation_laeuft' (Absturz mittendrin, bis die Wiederherstellung lief)
 * wird gemeldet und NICHT als geloescht gezaehlt.
 */
export async function loescheVerwaisteBlenderDatei(v: BlenderVerwaisteDatei, o: { db?: AssetUploadDb; konfiguration?: AssetKonfiguration; kern?: BlenderLoeschKern } = {}): Promise<{ status: BlenderLoeschStatus; file_path: string }> {
  if (v.storage_status !== 'ready' || !v.asset_id || v.revision == null) return { status: 'nicht_bereit', file_path: v.file_path };
  const kern = o.kern ?? new AssetManifestKern({ ...(o.db ? { db: o.db } : {}), ...(o.konfiguration ? { konfiguration: o.konfiguration } : {}), quelle: 'share' });
  const ctx: AssetUploadKontext = { bereich: 'projekt', ziel_ref: v.project, host_id: BLENDER_API_HOST };
  try {
    await kern.mutieren(ctx, 'loeschen', { event_id: 'blender-verwaist:' + v.asset_id + ':' + v.revision, asset_id: v.asset_id, basis_revision: v.revision });
    return { status: 'geloescht', file_path: v.file_path };
  } catch (err) {
    if (err instanceof AssetUploadFehler && err.code === 'mutation_laeuft') return { status: 'mutation_laeuft', file_path: v.file_path };
    throw err;
  }
}
