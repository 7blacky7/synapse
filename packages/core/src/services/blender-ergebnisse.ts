/**
 * P32-T1 (Blender-Dienst Stufe 1, ahorn E1/E2/C7): Ergebnis-Datensatz. Jedes Ergebnis des Blender-Dienstes ist ein Asset unter assets/_blender/<job-id>/
 * im PROJEKT DES AUFTRAGS (nicht des Ausloesers) und hat zusaetzlich EINE Zeile hier: Herkunft abfragbar (Quelldatei, Stand der Quelle = Manifest-Hash,
 * Operation, Kamera/Einstellungen, Blender-Version, Ausloeser, Zeit, Asset + Revision) und ein Reihenschluessel, aus dem sich Renders und Versionen
 * nacheinander ergeben. Der VORGAENGER wird aus Reihenschluessel und Zeit BERECHNET (lag), nicht gespeichert (C7).
 * Dieser Dienst schreibt nur den Datensatz; die Datei selbst legt die Asset-Pipeline ab (nur die Synapse-Seite, nie der Container).
 */
import { istBlenderErgebnisPfad } from './blender-pfade.js';

/** Minimale DB-Schnittstelle (Pool oder Client), damit der Dienst ohne PG testbar ist. */
export interface BlenderDb { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>; }

export const BLENDER_ERGEBNIS_ARTEN = ['vorschau', 'export', 'info', 'manifest'] as const;
export type BlenderErgebnisArt = typeof BLENDER_ERGEBNIS_ARTEN[number];

export interface BlenderErgebnisEingang {
  auftrag_id: string; project: string; pfad: string; art: BlenderErgebnisArt;
  asset_id?: number | string | null; asset_revision?: number | string | null;
  quelle_datei: string; quelle_manifest_hash: string; operation: string; kamera?: string | null;
  parameter?: Record<string, unknown>; blender_version: string; ausloeser_account: string; knoten: string;
  sha256?: string | null; groesse?: number | null; breite?: number | null; hoehe?: number | null; dauer_ms?: number | null;
}

export class BlenderErgebnisFehler extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'BlenderErgebnisFehler'; }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;

/** Reihenschluessel = Quelldatei + Operation + Kamera: gleiche Quelle, gleiche Operation, gleiche Kamera ergeben eine Reihe. */
export function blenderReihenschluessel(quelleDatei: string, operation: string, kamera?: string | null): string {
  return operation + ':' + (kamera && kamera.length > 0 ? kamera : '-') + ':' + quelleDatei;
}

function pruefe(e: BlenderErgebnisEingang): void {
  if (!e || typeof e !== 'object') throw new BlenderErgebnisFehler('eingang_ungueltig', 'Ergebnis fehlt.');
  if (typeof e.auftrag_id !== 'string' || !UUID.test(e.auftrag_id)) throw new BlenderErgebnisFehler('auftrag_id_ungueltig', 'Auftrags-ID ungueltig.');
  if (typeof e.project !== 'string' || !e.project) throw new BlenderErgebnisFehler('projekt_fehlt', 'Projekt fehlt.');
  if (!(BLENDER_ERGEBNIS_ARTEN as readonly string[]).includes(e.art)) throw new BlenderErgebnisFehler('art_ungueltig', 'Ergebnisart unbekannt.');
  if (!istBlenderErgebnisPfad(e.pfad)) throw new BlenderErgebnisFehler('pfad_ausserhalb', 'Ergebnisse liegen nur unter assets/_blender/.');
  if (typeof e.quelle_datei !== 'string' || !e.quelle_datei) throw new BlenderErgebnisFehler('quelle_fehlt', 'Quelldatei fehlt.');
  if (typeof e.quelle_manifest_hash !== 'string' || !HEX64.test(e.quelle_manifest_hash)) throw new BlenderErgebnisFehler('manifest_hash_ungueltig', 'Manifest-Hash (sha256) fehlt.');
  for (const k of ['operation', 'blender_version', 'ausloeser_account', 'knoten'] as const) {
    if (typeof e[k] !== 'string' || !e[k]) throw new BlenderErgebnisFehler('herkunft_unvollstaendig', 'Herkunftsfeld fehlt: ' + k);
  }
  if (e.sha256 != null && !HEX64.test(e.sha256)) throw new BlenderErgebnisFehler('sha256_ungueltig', 'sha256 ungueltig.');
}

/** Legt den Herkunfts-Datensatz zu einem bereits abgelegten Ergebnis-Asset an (erst NACH fertiger Ablage, damit nie ein halbes Ergebnis sichtbar ist). */
export async function legeBlenderErgebnisAn(db: BlenderDb, e: BlenderErgebnisEingang): Promise<{ id: string; reihenschluessel: string }> {
  pruefe(e);
  const reihenschluessel = blenderReihenschluessel(e.quelle_datei, e.operation, e.kamera);
  const r = await db.query(
    'INSERT INTO blender_ergebnisse(auftrag_id,project,asset_id,asset_revision,pfad,art,quelle_datei,quelle_manifest_hash,operation,kamera,parameter,blender_version,'
    + 'ausloeser_account,knoten,reihenschluessel,sha256,groesse,breite,hoehe,dauer_ms) '
    + 'VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id::text',
    [e.auftrag_id, e.project, e.asset_id ?? null, e.asset_revision ?? null, e.pfad, e.art, e.quelle_datei, e.quelle_manifest_hash, e.operation, e.kamera ?? null,
      JSON.stringify(e.parameter ?? {}), e.blender_version, e.ausloeser_account, e.knoten, reihenschluessel, e.sha256 ?? null, e.groesse ?? null,
      e.breite ?? null, e.hoehe ?? null, e.dauer_ms ?? null]);
  return { id: String(r.rows[0]!.id), reihenschluessel };
}

export interface BlenderReiheEintrag {
  id: string; auftrag_id: string; pfad: string; art: string; asset_id: string | null; asset_revision: string | null;
  quelle_manifest_hash: string; blender_version: string; knoten: string; ausloeser_account: string; geteilt: boolean;
  aufgeraeumt_am: string | null; erstellt_at: string; vorgaenger_id: string | null;
}

/** Eine Reihe (neueste zuerst). Der Vorgaenger ist der zeitlich naechst aeltere Eintrag derselben Reihe (lag), auch wenn dieser aufgeraeumt wurde. */
export async function leseBlenderReihe(db: BlenderDb, project: string, reihenschluessel: string, limit = 50): Promise<BlenderReiheEintrag[]> {
  const n = Math.min(Math.max(1, Math.floor(limit)), 500);
  const r = await db.query(
    'SELECT * FROM (SELECT id::text,auftrag_id::text,pfad,art,asset_id::text,asset_revision::text,quelle_manifest_hash,blender_version,knoten,ausloeser_account,geteilt,'
    + 'aufgeraeumt_am,erstellt_at,lag(id::text) OVER (PARTITION BY project,reihenschluessel ORDER BY erstellt_at,id) AS vorgaenger_id '
    + 'FROM blender_ergebnisse WHERE project=$1 AND reihenschluessel=$2) x ORDER BY erstellt_at DESC,id DESC LIMIT $3',
    [project, reihenschluessel, n]);
  return r.rows.map((z) => ({
    id: String(z.id), auftrag_id: String(z.auftrag_id), pfad: String(z.pfad), art: String(z.art),
    asset_id: z.asset_id == null ? null : String(z.asset_id), asset_revision: z.asset_revision == null ? null : String(z.asset_revision),
    quelle_manifest_hash: String(z.quelle_manifest_hash), blender_version: String(z.blender_version), knoten: String(z.knoten),
    ausloeser_account: String(z.ausloeser_account), geteilt: z.geteilt === true,
    aufgeraeumt_am: z.aufgeraeumt_am == null ? null : new Date(z.aufgeraeumt_am as string | Date).toISOString(),
    erstellt_at: new Date(z.erstellt_at as string | Date).toISOString(), vorgaenger_id: z.vorgaenger_id == null ? null : String(z.vorgaenger_id),
  }));
}

/** Merkt ein Ergebnis als aufgeraeumt (Frist-Loeschung ueber den normalen Loeschweg). Der Datensatz bleibt als Nachweis; Verlaeufe zeigen die Luecke. */
export async function markiereBlenderErgebnisAufgeraeumt(db: BlenderDb, project: string, id: string): Promise<boolean> {
  if (typeof id !== 'string' || !UUID.test(id)) throw new BlenderErgebnisFehler('id_ungueltig', 'Ergebnis-ID ungueltig.');
  const r = await db.query('UPDATE blender_ergebnisse SET aufgeraeumt_am=clock_timestamp() WHERE id=$1 AND project=$2 AND aufgeraeumt_am IS NULL RETURNING id', [id, project]);
  return (r.rowCount ?? r.rows.length) > 0;
}
