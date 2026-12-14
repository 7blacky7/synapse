/**
 * P32-T2 (C9): Index-Abfragen fuer die Blender-Eingabe. NUR Assets des EIGENEN Projekts, nicht geloescht (deleted_at IS NULL) und mit Bytes auf dem Share (storage_status 'ready').
 * Als Pruefsumme gilt transport_sha256 (Hash der Bytes auf dem Share; asset_files.sha256 schreibt erst die spaetere Inspektion, ahorn 38941); der Runner vergleicht sie beim Uebergeben erneut mit den gelesenen Bytes (blender-tar.ts). Rein lesend.
 */
import type { BlenderDb } from './blender-ergebnisse.js';
import { BLENDER_EINGABE_GRENZEN, istSauberBlenderPfad, type BlenderIndexEintrag } from './blender-eingabe.js';

/**
 * P32-T10 (c) F1a (ahorn 9b55a662): storage_key und storage_kind dienen NUR dem internen Lesepfad (AssetSpeicher.readStorageStream). Sie haengen NICHT am Eintrag
 * (kein JSON, kein Spread, nie in Antwort, Ereignis, Log oder blender_auftraege, A8), sondern in dieser WeakMap; Zugriff nur ueber speicherVon.
 */
const SPEICHER = new WeakMap<BlenderIndexEintrag, { storage_key: string; storage_kind: string }>();
export function speicherVon(e: BlenderIndexEintrag): { storage_key: string; storage_kind: string } | null { return SPEICHER.get(e) ?? null; }

const zeile = (r: Record<string, unknown>): BlenderIndexEintrag => {
  const e: BlenderIndexEintrag = { pfad: String(r.file_path), sha256: r.sha256 == null ? null : String(r.sha256), groesse: Number(r.file_size ?? 0), revision: r.revision == null ? null : Number(r.revision) };
  if (typeof r.storage_key === 'string' && r.storage_key !== '' && typeof r.storage_kind === 'string' && r.storage_kind !== '') SPEICHER.set(e, { storage_key: r.storage_key, storage_kind: r.storage_kind });
  return e;
};

/**
 * Laedt die Index-Eintraege zu den Pfaden (Schluessel = exakter Pfad). Abgefragt wird ohne Beachtung der Gross-/Kleinschreibung, damit abweichende Schreibweisen als solche
 * gemeldet werden koennen (die Auswahl vergleicht exakt). Hoechstens verweisMax + 1 Pfade.
 */
export async function ladeBlenderIndex(db: BlenderDb, project: string, pfade: readonly string[]): Promise<Map<string, BlenderIndexEintrag>> {
  const klein = [...new Set(pfade.filter((p) => istSauberBlenderPfad(p)).map((p) => p.toLowerCase()))].slice(0, BLENDER_EINGABE_GRENZEN.verweisMax + 1);
  const out = new Map<string, BlenderIndexEintrag>();
  if (klein.length === 0) return out;
  const r = await db.query(
    "SELECT file_path, transport_sha256 AS sha256, transport_revision AS revision, file_size, storage_key, storage_kind FROM asset_files WHERE project = $1 AND deleted_at IS NULL AND storage_status = 'ready' AND prepared_upload_id IS NULL AND lower(file_path) = ANY($2::text[])",
    [project, klein]);
  for (const x of r.rows) { const e = zeile(x); out.set(e.pfad, e); }
  return out;
}

/** Dateien unter einem Ordner (fuer Formate mit Begleitdateien). Fragt ordnerDateienMax + 1 ab: ist mehr da, meldet die Auswahl 'ordner_zu_gross' statt still abzuschneiden. */
export async function ladeBlenderOrdner(db: BlenderDb, project: string, haupt: string): Promise<BlenderIndexEintrag[]> {
  if (!istSauberBlenderPfad(haupt)) return [];
  const ordner = haupt.lastIndexOf('/') < 0 ? '' : haupt.slice(0, haupt.lastIndexOf('/'));
  // M1 (ahorn): die Hauptdatei wird GETRENNT gelesen, damit sie bei vielen Eintraegen nie aus der Liste faellt (sonst hauptdatei_fehlt statt ordner_zu_gross).
  const hauptEintrag = (await ladeBlenderIndex(db, project, [haupt])).get(haupt);
  const praefix = ordner ? ordner + '/' : '';
  const r = await db.query(
    "SELECT file_path, transport_sha256 AS sha256, transport_revision AS revision, file_size, storage_key, storage_kind FROM asset_files WHERE project = $1 AND deleted_at IS NULL AND storage_status = 'ready' AND prepared_upload_id IS NULL AND starts_with(file_path, $2) AND file_path <> $4 AND NOT starts_with(lower(file_path), 'assets/_blender/') AND cardinality(string_to_array(substr(file_path, char_length($2) + 1), '/')) <= $5 ORDER BY file_path COLLATE \"C\" LIMIT $3",
    [project, praefix, BLENDER_EINGABE_GRENZEN.ordnerDateienMax + 2, haupt, BLENDER_EINGABE_GRENZEN.ordnerTiefeMax + 1]);
  return [...(hauptEintrag ? [hauptEintrag] : []), ...r.rows.map(zeile)];
}
