/**
 * P32-T5 (ahorn-Auflagen A1/A2): Statusuebergaenge der Blender-Auftraege. Jeder Wechsel ist ein bedingtes UPDATE (WHERE status=...), so dass nie ein beendeter Auftrag
 * wieder aufwacht und ein Abbruch nie ein fertiges Ergebnis ueberschreibt.
 *  wartet -> laeuft (starte) -> fertig | fehler (beende);  wartet | laeuft -> abgebrochen (brecheAb, erst NACH dem Auslaufen des Laufs, A2).
 * A1: pruefeBlenderAuftragAktiv() MUSS direkt VOR dem Schreiben einer Ergebnisdatei ins Projekt laufen (T10), nicht erst beim Datensatz: ein abgebrochener Auftrag darf
 * keine Datei mehr im Projekt hinterlassen.
 */
import { BlenderErgebnisFehler, type BlenderDb } from './blender-ergebnisse.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function pruefeId(id: string): void {
  if (typeof id !== 'string' || !UUID.test(id)) throw new BlenderErgebnisFehler('auftrag_id_ungueltig', 'Auftrags-ID ungueltig.');
}

/** A1: nur ein Auftrag im Status 'laeuft' darf noch Dateien ablegen. Liefert das Projekt des Auftrags (nie das des Aufrufers). */
export async function pruefeBlenderAuftragAktiv(db: BlenderDb, auftragId: string): Promise<{ project: string }> {
  pruefeId(auftragId);
  const r = await db.query('SELECT project, status FROM blender_auftraege WHERE id=$1', [auftragId]);
  const a = r.rows[0];
  if (!a) throw new BlenderErgebnisFehler('auftrag_unbekannt', 'Auftrag nicht gefunden.');
  if (String(a.status) !== 'laeuft') throw new BlenderErgebnisFehler('auftrag_beendet', 'Auftrag ist ' + String(a.status) + ' (nicht laeuft) - nichts mehr ablegen.');
  return { project: String(a.project) };
}

/** wartet -> laeuft. false, wenn der Auftrag nicht mehr 'wartet' (z. B. schon abgebrochen). */
export async function starteBlenderAuftrag(db: BlenderDb, auftragId: string, knoten?: string): Promise<boolean> {
  pruefeId(auftragId);
  const r = await db.query("UPDATE blender_auftraege SET status='laeuft', gestartet_at=clock_timestamp(), knoten=COALESCE($2, knoten) WHERE id=$1 AND status='wartet' RETURNING id", [auftragId, knoten ?? null]);
  return (r.rowCount ?? r.rows.length) > 0;
}

export interface BlenderAuftragAbschluss { ok: boolean; fehler_code?: string | null; fehler_text?: string | null; dauer_ms?: number | null; ergebnis?: unknown; }

/** wartet|laeuft -> fertig|fehler. 'wartet' ist erlaubt, damit ein Auftrag, der nie einen Platz bekam (Frist, Warteschlange voll), mit Grund endet. false, wenn schon beendet/abgebrochen. */
export async function beendeBlenderAuftrag(db: BlenderDb, auftragId: string, a: BlenderAuftragAbschluss): Promise<boolean> {
  pruefeId(auftragId);
  const r = await db.query(
    "UPDATE blender_auftraege SET status=$2, fehler_code=$3, fehler_text=$4, dauer_ms=$5, ergebnis=$6::jsonb, beendet_at=clock_timestamp() WHERE id=$1 AND status IN ('wartet','laeuft') RETURNING id",
    [auftragId, a.ok ? 'fertig' : 'fehler', a.ok ? null : (a.fehler_code ?? 'fehler'), a.ok ? null : String(a.fehler_text ?? '').slice(0, 500), a.dauer_ms ?? null, a.ergebnis === undefined ? null : JSON.stringify(a.ergebnis)]);
  return (r.rowCount ?? r.rows.length) > 0;
}

/** P32-T10 (c) F3/B2 (ahorn 9b55a662/733d4d46): Herkunft des Laufs in der Auftragszeile, so frueh wie moeglich (nach der Eingabe-Bestimmung) und AUCH bei Fehlern. eingabe_revisionen = transport_revision je Eingabedatei (Pfad -> Revision). Nie Storage-Keys. */
export interface BlenderAuftragHerkunft { manifest_hash: string; blender_version: string; knoten: string; eingabe_revisionen: Readonly<Record<string, number | null>>; }
/** wartet|laeuft: schreibt Manifest-Hash, Version, Knoten und die Revisionen (parameter.eingabe_revisionen). false, wenn der Auftrag schon beendet/abgebrochen ist. */
export async function schreibeBlenderAuftragHerkunft(db: BlenderDb, auftragId: string, h: BlenderAuftragHerkunft): Promise<boolean> {
  pruefeId(auftragId);
  if (typeof h.manifest_hash !== 'string' || !/^[0-9a-f]{64}$/.test(h.manifest_hash)) throw new BlenderErgebnisFehler('manifest_hash_ungueltig', 'Manifest-Hash ungueltig.');
  if (typeof h.blender_version !== 'string' || h.blender_version === '' || h.blender_version.length > 40) throw new BlenderErgebnisFehler('blender_version_ungueltig', 'Blender-Version ungueltig.');
  if (typeof h.knoten !== 'string' || h.knoten === '' || h.knoten.length > 100) throw new BlenderErgebnisFehler('knoten_ungueltig', 'Knoten ungueltig.');
  const revisionen = Object.fromEntries(Object.entries(h.eingabe_revisionen).slice(0, 500));
  const r = await db.query(
    "UPDATE blender_auftraege SET quelle_manifest_hash=$2, blender_version=$3, knoten=$4, parameter = parameter || jsonb_build_object('eingabe_revisionen', $5::jsonb) WHERE id=$1 AND status IN ('wartet','laeuft') RETURNING id",
    [auftragId, h.manifest_hash, h.blender_version, h.knoten, JSON.stringify(revisionen)]);
  return (r.rowCount ?? r.rows.length) > 0;
}

export interface BlenderVerwaisteDatei { project: string; auftrag_id: string; file_path: string; asset_id: string; revision: string | null; storage_status: string; }

/**
 * Z3 (ahorn): WIEDERHOLBARE Suche nach Ergebnisdateien ohne Datensatz. Gesucht wird in assets/_blender/<auftrag_id>/ aller Auftraege, die nicht 'fertig' wurden (abgebrochen ODER fehler,
 * auch wenn die Datei erst kurz vor dem Fehler geschrieben wurde); Dateien MIT Datensatz bleiben. Jeder Neustart und jede Aufraeumrunde kann sie erneut aufrufen; das Entfernen
 * selbst laeuft ueber den Asset-Loeschweg (T10). Geloeschte Assets (deleted_at) zaehlen nicht.
 */
export async function findeVerwaisteBlenderDateien(db: BlenderDb, o: { project?: string; limit?: number } = {}): Promise<BlenderVerwaisteDatei[]> {
  const limit = Math.max(1, Math.min(5000, Math.floor(o.limit ?? 500)));
  const r = await db.query(
    "SELECT f.project, a.id::text AS auftrag_id, f.file_path, f.id::text AS asset_id, f.transport_revision::text AS revision, f.storage_status FROM blender_auftraege a JOIN asset_files f ON f.project = a.project AND f.deleted_at IS NULL "
    + "AND starts_with(lower(f.file_path), 'assets/_blender/' || a.id::text || '/') WHERE a.status IN ('abgebrochen','fehler') "
    + 'AND NOT EXISTS (SELECT 1 FROM blender_ergebnisse e WHERE e.auftrag_id = a.id AND e.pfad = f.file_path) AND ($1::text IS NULL OR a.project = $1) ORDER BY f.id LIMIT $2',
    [o.project ?? null, limit]);
  return r.rows.map((x) => ({ project: String(x.project), auftrag_id: String(x.auftrag_id), file_path: String(x.file_path), asset_id: String(x.asset_id), revision: x.revision == null ? null : String(x.revision), storage_status: String(x.storage_status) }));
}

/** wartet|laeuft -> abgebrochen. Erst aufrufen, wenn Container und laufende Ablage beendet sind (A2); sonst gibt der Loesch-Blocker das Projekt zu frueh frei. */
export async function brecheBlenderAuftragInDb(db: BlenderDb, auftragId: string, grund = 'abgebrochen'): Promise<boolean> {
  pruefeId(auftragId);
  const r = await db.query("UPDATE blender_auftraege SET status='abgebrochen', fehler_code=$2, fehler_text='Auftrag abgebrochen', beendet_at=clock_timestamp() WHERE id=$1 AND status IN ('wartet','laeuft') RETURNING id", [auftragId, grund]);
  return (r.rowCount ?? r.rows.length) > 0;
}
