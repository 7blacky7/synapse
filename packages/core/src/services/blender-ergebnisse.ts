/**
 * P32-T1 (Blender-Dienst Stufe 1, ahorn E1/E2/C7): Ergebnis-Datensatz. Jedes Ergebnis des Blender-Dienstes ist ein Asset unter assets/_blender/<job-id>/
 * im PROJEKT DES AUFTRAGS (nicht des Ausloesers) und hat zusaetzlich EINE Zeile hier: Herkunft abfragbar (Quelldatei, Stand der Quelle = Manifest-Hash,
 * Operation, Kamera/Einstellungen, Blender-Version, Ausloeser, Zeit, Asset + Revision) und ein Reihenschluessel, aus dem sich Renders und Versionen
 * nacheinander ergeben. Der VORGAENGER wird aus Reihenschluessel und Zeit BERECHNET (lag), nicht gespeichert (C7).
 * Dieser Dienst schreibt nur den Datensatz; die Datei selbst legt die Asset-Pipeline ab (nur die Synapse-Seite, nie der Container).
 */
import { BLENDER_ERGEBNIS_PRAEFIX } from './blender-pfade.js';

/** Minimale DB-Schnittstelle (Pool oder Client), damit der Dienst ohne PG testbar ist. */
export interface BlenderDb { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>; }

export const BLENDER_ERGEBNIS_ARTEN = ['vorschau', 'export', 'info', 'manifest'] as const;
export type BlenderErgebnisArt = typeof BLENDER_ERGEBNIS_ARTEN[number];

export interface BlenderErgebnisEingang {
  /** E2 (ahorn): Projekt und Ausloeser kommen aus dem AUFTRAG, nicht aus der Angabe des Aufrufers; hier nur Gegenprobe (weicht ab -> Fehler). */
  auftrag_id: string; project?: string; pfad: string; art: BlenderErgebnisArt;
  asset_id?: number | string | null; asset_revision?: number | string | null;
  quelle_datei: string; quelle_manifest_hash: string; operation: string; kamera?: string | null;
  parameter?: Record<string, unknown>; blender_version: string; ausloeser_account?: string; knoten: string;
  sha256?: string | null; groesse?: number | null; breite?: number | null; hoehe?: number | null; dauer_ms?: number | null;
}

export class BlenderErgebnisFehler extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'BlenderErgebnisFehler'; }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;

/**
 * Reihenschluessel = Ergebnisart + Operation + Kamera + Quelldatei: gleiche Art, gleiche Operation, gleiche Kamera und gleiche Quelle ergeben eine Reihe.
 * E1 (ahorn): die ART gehoert hinein, sonst wuerde z. B. ein Manifest zum Vorgaenger einer Vorschau derselben Quelle.
 */
export function blenderReihenschluessel(quelleDatei: string, operation: string, kamera: string | null | undefined, art: BlenderErgebnisArt): string {
  // B1 (ahorn): JSON-Liste statt Trennzeichen: Kameranamen duerfen Doppelpunkte enthalten; 'keine Kamera' (null) bleibt von einer Kamera namens '-' verschieden.
  return JSON.stringify([art, operation, kamera && kamera.length > 0 ? kamera : null, quelleDatei]);
}

/**
 * E3 (ahorn): Ein Ergebnis liegt FEST unter assets/_blender/<auftrag_id>/<name>: kein '..', kein '.', keine leeren Teile, kein Backslash, kein NUL,
 * mindestens ein Dateiname nach dem Auftragsordner. Zusammen mit UNIQUE(auftrag_id, pfad) kann kein Auftrag in den Ordner eines anderen schreiben.
 */
export function blenderErgebnisPfadGehoertZumAuftrag(auftragId: string, pfad: string): boolean {
  if (typeof auftragId !== 'string' || !UUID.test(auftragId) || typeof pfad !== 'string') return false;
  if (pfad.includes('\\') || pfad.includes('\u0000')) return false;
  if (pfad.split('/').some((t) => t === '' || t === '.' || t === '..')) return false;
  const praefix = BLENDER_ERGEBNIS_PRAEFIX + auftragId.toLowerCase() + '/';
  return pfad.startsWith(praefix) && pfad.length > praefix.length;
}

function pruefe(e: BlenderErgebnisEingang): void {
  if (!e || typeof e !== 'object') throw new BlenderErgebnisFehler('eingang_ungueltig', 'Ergebnis fehlt.');
  if (typeof e.auftrag_id !== 'string' || !UUID.test(e.auftrag_id)) throw new BlenderErgebnisFehler('auftrag_id_ungueltig', 'Auftrags-ID ungueltig.');
  if (e.project !== undefined && (typeof e.project !== 'string' || !e.project)) throw new BlenderErgebnisFehler('projekt_ungueltig', 'Projekt ungueltig.');
  if (!(BLENDER_ERGEBNIS_ARTEN as readonly string[]).includes(e.art)) throw new BlenderErgebnisFehler('art_ungueltig', 'Ergebnisart unbekannt.');
  if (!blenderErgebnisPfadGehoertZumAuftrag(e.auftrag_id, e.pfad)) throw new BlenderErgebnisFehler('pfad_nicht_im_auftragsordner', 'Ergebnisse liegen nur unter assets/_blender/<auftrag_id>/ (kein .., keine Links).');
  if (typeof e.quelle_datei !== 'string' || !e.quelle_datei) throw new BlenderErgebnisFehler('quelle_fehlt', 'Quelldatei fehlt.');
  if (typeof e.quelle_manifest_hash !== 'string' || !HEX64.test(e.quelle_manifest_hash)) throw new BlenderErgebnisFehler('manifest_hash_ungueltig', 'Manifest-Hash (sha256) fehlt.');
  for (const k of ['operation', 'blender_version', 'knoten'] as const) {
    if (typeof e[k] !== 'string' || !e[k]) throw new BlenderErgebnisFehler('herkunft_unvollstaendig', 'Herkunftsfeld fehlt: ' + k);
  }
  if (e.sha256 != null && !HEX64.test(e.sha256)) throw new BlenderErgebnisFehler('sha256_ungueltig', 'sha256 ungueltig.');
}

/** Legt den Herkunfts-Datensatz zu einem bereits abgelegten Ergebnis-Asset an (erst NACH fertiger Ablage, damit nie ein halbes Ergebnis sichtbar ist). */
export async function legeBlenderErgebnisAn(db: BlenderDb, e: BlenderErgebnisEingang): Promise<{ id: string; reihenschluessel: string }> {
  pruefe(e);
  // E2 (ahorn): Projekt und Ausloeser stammen aus dem Auftrag; Abweichungen der Eingabe sind Fehler, nie ein Ersatz.
  const a = await db.query('SELECT project, ausloeser_account, quelle_datei, operation, status FROM blender_auftraege WHERE id=$1', [e.auftrag_id]);
  const auftrag = a.rows[0];
  if (!auftrag) throw new BlenderErgebnisFehler('auftrag_unbekannt', 'Auftrag nicht gefunden.');
  // B4 (ahorn): ein abgebrochener oder fehlgeschlagener Auftrag legt nichts mehr ab (z. B. nach API-Neustart/Projekt-Aufraeumen).
  if (['fehler', 'abgebrochen'].includes(String(auftrag.status))) throw new BlenderErgebnisFehler('auftrag_beendet', 'Auftrag ist ' + String(auftrag.status) + ' - kein Ergebnis mehr ablegen.');
  const projekt = String(auftrag.project), ausloeser = String(auftrag.ausloeser_account);
  if (e.project !== undefined && e.project !== projekt) throw new BlenderErgebnisFehler('projekt_stimmt_nicht', 'Projekt weicht vom Auftrag ab.');
  if (e.ausloeser_account !== undefined && e.ausloeser_account !== ausloeser) throw new BlenderErgebnisFehler('ausloeser_stimmt_nicht', 'Ausloeser weicht vom Auftrag ab.');
  if (e.quelle_datei !== String(auftrag.quelle_datei)) throw new BlenderErgebnisFehler('quelle_stimmt_nicht', 'Quelldatei weicht vom Auftrag ab.');
  if (e.operation !== String(auftrag.operation)) throw new BlenderErgebnisFehler('operation_stimmt_nicht', 'Operation weicht vom Auftrag ab.');
  const reihenschluessel = blenderReihenschluessel(e.quelle_datei, e.operation, e.kamera, e.art);
  const r = await db.query(
    'INSERT INTO blender_ergebnisse(auftrag_id,project,asset_id,asset_revision,pfad,art,quelle_datei,quelle_manifest_hash,operation,kamera,parameter,blender_version,'
    + 'ausloeser_account,knoten,reihenschluessel,sha256,groesse,breite,hoehe,dauer_ms) '
    + 'VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20) ON CONFLICT (auftrag_id, pfad) DO NOTHING RETURNING id::text',
    [e.auftrag_id, projekt, e.asset_id ?? null, e.asset_revision ?? null, e.pfad, e.art, e.quelle_datei, e.quelle_manifest_hash, e.operation, e.kamera ?? null,
      JSON.stringify(e.parameter ?? {}), e.blender_version, ausloeser, e.knoten, reihenschluessel, e.sha256 ?? null, e.groesse ?? null,
      e.breite ?? null, e.hoehe ?? null, e.dauer_ms ?? null]);
  if (r.rows[0]) return { id: String(r.rows[0].id), reihenschluessel };
  // B3 (ahorn): Wiederholung nach Absturz zwischen Ablage und Datensatz. Gleicher Auftrag + Pfad + sha256 -> vorhandene ID; anderer Inhalt -> klarer Fehler.
  const v = await db.query('SELECT id::text, sha256, reihenschluessel FROM blender_ergebnisse WHERE auftrag_id=$1 AND pfad=$2', [e.auftrag_id, e.pfad]);
  const alt = v.rows[0];
  if (alt && e.sha256 != null && String(alt.sha256) === e.sha256) return { id: String(alt.id), reihenschluessel: String(alt.reihenschluessel) };
  throw new BlenderErgebnisFehler('ergebnis_schon_vorhanden', 'Fuer diesen Auftrag und Pfad gibt es schon ein Ergebnis mit anderem Inhalt (oder ohne sha256).');
}

/**
 * M1 (ahorn 44fee182): Prueft ALLES, was legeBlenderErgebnisAn an der Eingabe prueft (Form, Pfad im Auftragsordner, Art, Hash, Auftrag vorhanden und nicht beendet, Projekt, Ausloeser, Quelle, Operation),
 * OHNE etwas zu schreiben. Die Ablage ruft das VOR dem Upload, damit eine Abweichung nie erst im Rueckruf der Veroeffentlichung auffaellt. Bei Aenderungen an legeBlenderErgebnisAn hier mitziehen.
 */
export async function pruefeBlenderErgebnisVorab(db: BlenderDb, e: BlenderErgebnisEingang): Promise<{ project: string; ausloeser: string }> {
  pruefe(e);
  const a = await db.query('SELECT project, ausloeser_account, quelle_datei, operation, status FROM blender_auftraege WHERE id=$1', [e.auftrag_id]);
  const auftrag = a.rows[0];
  if (!auftrag) throw new BlenderErgebnisFehler('auftrag_unbekannt', 'Auftrag nicht gefunden.');
  if (['fehler', 'abgebrochen'].includes(String(auftrag.status))) throw new BlenderErgebnisFehler('auftrag_beendet', 'Auftrag ist ' + String(auftrag.status) + ' - kein Ergebnis mehr ablegen.');
  const projekt = String(auftrag.project), ausloeser = String(auftrag.ausloeser_account);
  if (e.project !== undefined && e.project !== projekt) throw new BlenderErgebnisFehler('projekt_stimmt_nicht', 'Projekt weicht vom Auftrag ab.');
  if (e.ausloeser_account !== undefined && e.ausloeser_account !== ausloeser) throw new BlenderErgebnisFehler('ausloeser_stimmt_nicht', 'Ausloeser weicht vom Auftrag ab.');
  if (e.quelle_datei !== String(auftrag.quelle_datei)) throw new BlenderErgebnisFehler('quelle_stimmt_nicht', 'Quelldatei weicht vom Auftrag ab.');
  if (e.operation !== String(auftrag.operation)) throw new BlenderErgebnisFehler('operation_stimmt_nicht', 'Operation weicht vom Auftrag ab.');
  return { project: projekt, ausloeser };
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
