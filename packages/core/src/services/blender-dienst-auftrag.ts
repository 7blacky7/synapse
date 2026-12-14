/**
 * P32-T7a (Entwurf 8184c96d, ahorn 30423b05 a-d, A1-A4): Auftrag ANLEGEN und Status. Core, ohne Tool und ohne Docker; die Abhaengigkeiten (Schalter, Projektmitgliedschaft P31, Dateiinfo) kommen vom Aufrufer (T7c verdrahtet sie).
 *  - legeBlenderAuftragAn: FESTE Reihenfolge (A1): Zugriff (Schalter AUS zuerst, Zuweisung, gesperrt; pruefeBlenderZugriff) -> Projektmitgliedschaft (P31) -> baueBlenderAuftrag (Operation info|vorschau|export,
 *    'abhaengigkeiten' ist intern) -> Kontingent (hoechstens N offene Auftraege je Account, Standard 3, Quelle im Ergebnis) -> Version (waehleBlenderVersion mit Projekteinstellung und Dateikopf, Fehler wie
 *    einstellung_aelter_als_datei sofort) -> INSERT (status 'wartet'). Jede Ablehnung OHNE INSERT, mit Code, ohne Pfade. Antwort sofort mit auftrag_id, kein Warten im Aufruf.
 *    Die transport_revision der Hauptdatei steht in parameter.eingabe_revision; der Platz prueft sie erneut (B2 eingabe_veraltet).
 *  - leseBlenderAuftragStatus: nur Ausloeser-Account oder Projektmitglied; fremd und unbekannt geben DIESELBE Antwort auftrag_unbekannt (A2). Schlank (E4/A4): nie ein Bild, kein Storage-Key, die Antwort nennt
 *    Ablagepfad, Groesse, sha256 und Masse; info wird zusammengefasst; die GANZE Antwort ist auf BLENDER_LIMITS.antwortMaxBytes begrenzt.
 *  - pruefeBlenderKontingent (ahorn d): einfacher Hook, hoechstens N Auftraege 'wartet'/'laeuft' je Account; ein echtes Kontingent kommt spaeter.
 */
import { randomUUID } from 'node:crypto';
import { aktuellerAgentAufruf } from './agent-bezug.js';
import { ProfilVerwaltungFehler } from './agent-profil-verwalter.js';
import { baueBlenderAuftrag, BLENDER_LIMITS } from './blender-bruecke.js';
import type { BlenderAuftrag } from './blender-bruecke.js';
import type { BlenderDb } from './blender-ergebnisse.js';
import { leseBlenderVersionEinstellung, pruefeBlenderZugriff } from './blender-dienst-admin.js';
import { waehleBlenderVersion } from './blender-version.js';
import type { BlenderDateiKopf } from './blender-version.js';

export const BLENDER_AUFTRAEGE_OFFEN_STANDARD = 3;
export const BLENDER_ANLEGBARE_OPERATIONEN = ['info', 'vorschau', 'export'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * P32-T7 (ahorn): Identitaet des Ausloesers fuer die Fertigmeldung - NUR aus dem authentifizierten Aufrufkontext (Principal mit Ausweis; bei Zugang aus einem fremden Projekt die Heimat-Identitaet aus fremdprojekt), nie aus Tool-Argumenten.
 * Bezugsmodus 'alt' oder kein Kontext: null (die Meldung nimmt dann den Namensweg).
 */
export function aktuelleBlenderAusloeserIdentitaet(): string | null {
  const k = aktuellerAgentAufruf();
  if (!k || k.bezug.modus === 'alt') return null;
  const p = k.principal;
  const id = p?.art === 'identity' ? p.identity_id : k.fremdprojekt?.identity_id;
  return typeof id === 'string' && UUID.test(id) ? id.toLowerCase() : null;
}

/** fehler (T7c2): der Dateikopf der .blend war nicht lesbar (Code/Meldung der Versionserkennung); dann wird KEINE Version geraten, der Auftrag wird mit diesem Code abgewiesen. */
export interface BlenderDateiInfo { revision: number | null; kopf: BlenderDateiKopf | null; fehler?: { code: string; meldung: string } }
export interface BlenderKontingent { max: number; quelle: string }
export interface BlenderAuftragAbhaengigkeiten {
  db: BlenderDb;
  /** Wert des Produkt-Schalters blender_bruecke (Aufrufer liest ihn). */
  schalter_an: boolean;
  /** P31: darf der Account in diesem Projekt arbeiten? */
  istProjektMitglied(account_id: string, project: string): Promise<boolean>;
  /** Hauptdatei im Asset-Index des Projekts (nur fertige, nicht geloeschte): transport_revision und Dateikopf (.blend); null = nicht vorhanden. */
  leseDateiInfo(project: string, pfad: string): Promise<BlenderDateiInfo | null>;
  kontingent?: BlenderKontingent;
  installiert?: Readonly<Record<string, string>>;
}

export type BlenderAnlegenErgebnis =
  | { ok: true; auftrag_id: string; status: 'wartet'; operation: string; blender_version: string; serie: string; kontingent: { offen: number; max: number; quelle: string } }
  | { ok: false; code: string; meldung: string; details?: Record<string, unknown> };

const nein = (code: string, meldung: string, details?: Record<string, unknown>): { ok: false; code: string; meldung: string; details?: Record<string, unknown> } => ({ ok: false, code, meldung, ...(details ? { details } : {}) });

const ZUGRIFF_TEXT: Record<string, string> = {
  schalter_aus: 'Der Blender-Dienst ist ausgeschaltet.',
  account_ungueltig: 'Der Account ist ungueltig.',
  account_unbekannt: 'Der Account ist unbekannt.',
  account_gesperrt: 'Der Account ist gesperrt.',
  nicht_zugewiesen: 'Dem Account ist der Blender-Dienst nicht zugewiesen.',
};

/** Hook (ahorn d): offene Auftraege (wartet/laeuft) des Accounts gegen die Grenze. */
export async function pruefeBlenderKontingent(db: BlenderDb, account_id: string, k: BlenderKontingent = { max: BLENDER_AUFTRAEGE_OFFEN_STANDARD, quelle: 'standard' }): Promise<{ ok: boolean; offen: number; max: number; quelle: string }> {
  const r = await db.query("SELECT count(*)::int AS n FROM blender_auftraege WHERE ausloeser_account = $1::text AND status IN ('wartet','laeuft')", [account_id]);
  const offen = Number(r.rows[0]?.n ?? 0);
  return { ok: offen < k.max, offen, max: k.max, quelle: k.quelle };
}

const PARAMETER_FELDER = ['kamera', 'frame', 'breite', 'hoehe', 'samples', 'engine', 'format'] as const;

export async function legeBlenderAuftragAn(
  abh: BlenderAuftragAbhaengigkeiten,
  e: { account_id: string; project: string; agent?: string | null; /** P32-T7: nur aus aktuelleBlenderAusloeserIdentitaet() (authentifizierter Principal). */ identity_id?: string | null; operation: unknown; eingabe: Record<string, unknown> },
): Promise<BlenderAnlegenErgebnis> {
  // 1 Zugriff (Schalter AUS zuerst und ohne Datenbankzugriff)
  const z = await pruefeBlenderZugriff(abh.db, { account_id: e.account_id, schalter_an: abh.schalter_an });
  if (!z.erlaubt) return nein(z.grund === 'schalter_aus' ? 'blender_aus' : z.grund, ZUGRIFF_TEXT[z.grund] ?? 'Kein Zugriff.');
  // 2 Projektmitgliedschaft (P31)
  if (typeof e.project !== 'string' || e.project.trim() === '' || !(await abh.istProjektMitglied(e.account_id, e.project))) return nein('projekt_kein_zugriff', 'Kein Zugriff auf dieses Projekt.');
  // 3 Auftrag bauen (nur info | vorschau | export)
  if (!(BLENDER_ANLEGBARE_OPERATIONEN as readonly unknown[]).includes(e.operation)) return nein('operation_unbekannt', 'Erlaubt sind info, vorschau und export.', { erlaubt: [...BLENDER_ANLEGBARE_OPERATIONEN] });
  let a: BlenderAuftrag;
  try { a = baueBlenderAuftrag({ ...e.eingabe, operation: e.operation }, randomUUID()); }
  catch (err) {
    if (err instanceof ProfilVerwaltungFehler) return nein(err.code, 'Der Auftrag ist ungueltig (' + err.code + ').');
    return nein('auftrag_ungueltig', 'Der Auftrag ist ungueltig.');
  }
  // 4 Kontingent
  const k = abh.kontingent ?? { max: BLENDER_AUFTRAEGE_OFFEN_STANDARD, quelle: 'standard' };
  const kont = await pruefeBlenderKontingent(abh.db, e.account_id, k);
  if (!kont.ok) return nein('kontingent_erschoepft', 'Es laufen oder warten bereits ' + String(kont.offen) + ' Blender-Auftraege (Grenze ' + String(kont.max) + ').', { offen: kont.offen, max: kont.max, quelle: kont.quelle });
  // 5 Version (Projekteinstellung, Dateikopf) - Fehler sofort
  const info = await abh.leseDateiInfo(e.project, a.file_path);
  if (!info) return nein('datei_fehlt', 'Die Datei ist nicht (fertig) im Asset-Index des Projekts.');
  if (info.fehler) return nein(info.fehler.code, info.fehler.meldung);
  // Auflage ahorn (T7a): ohne transport_revision laesst sich der Lauf keiner Revision zuordnen (B2 eingabe_veraltet braucht sie) - abweisen, kein INSERT.
  if (typeof info.revision !== 'number' || !Number.isFinite(info.revision)) return nein('datei_ohne_revision', 'Die Datei hat noch keine Revision im Asset-Index; bitte nach der Aufnahme erneut versuchen.');
  const einstellung = await leseBlenderVersionEinstellung(abh.db, e.project);
  const w = waehleBlenderVersion({ einstellung, kopf: info.kopf, ...(abh.installiert ? { installiert: abh.installiert } : {}) });
  if (!w.ok) return nein(w.code, w.meldung);
  // 6 INSERT (bedingt: nochmals die Kontingentgrenze, gegen gleichzeitige Aufrufe)
  const roh = a as unknown as Record<string, unknown>;
  const parameter: Record<string, unknown> = { eingabe_revision: info.revision };
  for (const f of PARAMETER_FELDER) if (roh[f] !== undefined && roh[f] !== null) parameter[f] = roh[f];
  const r = await abh.db.query(
    "INSERT INTO blender_auftraege(id, project, ausloeser_account, ausloeser_agent, operation, quelle_datei, parameter, blender_version, knoten, ausloeser_identity_id) SELECT $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text, $7::jsonb, $8::text, 'server', $10::uuid WHERE (SELECT count(*) FROM blender_auftraege WHERE ausloeser_account = $3::text AND status IN ('wartet','laeuft')) < $9::int RETURNING id",
    [a.job_id, e.project, e.account_id, e.agent ? String(e.agent).slice(0, 100) : null, a.operation, a.file_path, JSON.stringify(parameter), w.version, k.max, UUID.test(String(e.identity_id ?? '')) ? String(e.identity_id).toLowerCase() : null]);
  if (r.rows.length === 0) return nein('kontingent_erschoepft', 'Die Grenze offener Blender-Auftraege ist erreicht.', { max: k.max, quelle: k.quelle });
  return { ok: true, auftrag_id: a.job_id, status: 'wartet', operation: a.operation, blender_version: w.version, serie: w.serie, kontingent: { offen: kont.offen + 1, max: k.max, quelle: k.quelle } };
}

// ---------------------------------------------------------------------------------------------
// Status (schlank)
// ---------------------------------------------------------------------------------------------
const istObjekt = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const kurz = (v: unknown, max: number): string => String(v).slice(0, max);

/** info -> Zusammenfassung: Zaehlwerte, Arten, Top-N Namen; nie die volle Liste. */
export function kuerzeBlenderInfo(info: unknown): Record<string, unknown> | null {
  if (!istObjekt(info)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(info).slice(0, 30)) {
    if (Array.isArray(v)) out[k] = { anzahl: v.length, beispiele: v.slice(0, 10).map((x) => (istObjekt(x) ? kurz(x.name ?? x.pfad ?? x.id ?? '', 80) : kurz(x, 80))) };
    else if (istObjekt(v)) out[k] = Object.fromEntries(Object.entries(v).slice(0, 20).filter(([, x]) => typeof x === 'number' || typeof x === 'boolean' || typeof x === 'string').map(([a, x]) => [kurz(a, 40), typeof x === 'string' ? kurz(x, 80) : x]));
    else if (typeof v === 'string') out[k] = kurz(v, 120);
    else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
  }
  return out;
}

/** Begrenzt die GANZE Antwort (E4): nacheinander info, verweise, eingabe, hinweise weglassen, bis sie passt; gekuerzt:true nennt es. */
export function begrenzeBlenderAntwort(antwort: Record<string, unknown>, max: number = BLENDER_LIMITS.antwortMaxBytes): Record<string, unknown> {
  let a = { ...antwort };
  if (JSON.stringify(a).length <= max) return a;
  for (const feld of ['info', 'verweise', 'eingabe', 'hinweise']) {
    if (!(feld in a)) continue;
    const { [feld]: weg, ...rest } = a;
    void weg;
    a = { ...rest, gekuerzt: true };
    if (JSON.stringify(a).length <= max) return a;
  }
  return { auftrag_id: a.auftrag_id, status: a.status, operation: a.operation, fehler_code: a.fehler_code ?? null, gekuerzt: true };
}

export type BlenderStatusErgebnis = { ok: true; auftrag: Record<string, unknown> } | { ok: false; code: 'auftrag_unbekannt'; meldung: string };
const UNBEKANNT: BlenderStatusErgebnis = { ok: false, code: 'auftrag_unbekannt', meldung: 'Der Auftrag ist unbekannt.' };

export async function leseBlenderAuftragStatus(
  abh: Pick<BlenderAuftragAbhaengigkeiten, 'db' | 'istProjektMitglied'>,
  e: { account_id: string; auftrag_id: unknown },
): Promise<BlenderStatusErgebnis> {
  if (typeof e.auftrag_id !== 'string' || !UUID.test(e.auftrag_id)) return UNBEKANNT;
  const r = await abh.db.query(
    'SELECT id, project, ausloeser_account, operation, quelle_datei, blender_version, knoten, status, fehler_code, fehler_text, dauer_ms, ergebnis, erstellt_at, gestartet_at, beendet_at FROM blender_auftraege WHERE id = $1::uuid',
    [e.auftrag_id.toLowerCase()]);
  const z = r.rows[0];
  // A2: fremd und unbekannt sind nicht zu unterscheiden.
  if (!z) return UNBEKANNT;
  if (String(z.ausloeser_account) !== e.account_id && !(await abh.istProjektMitglied(e.account_id, String(z.project)))) return UNBEKANNT;
  const zeit = (v: unknown): string | null => (v == null ? null : new Date(v as string | number | Date).toISOString());
  const dateien = z.status === 'fertig'
    ? (await abh.db.query('SELECT art, pfad, sha256, groesse, breite, hoehe, geteilt FROM blender_ergebnisse WHERE auftrag_id = $1::uuid ORDER BY pfad LIMIT 20', [String(z.id)])).rows
      .map((d) => ({ art: String(d.art), pfad: String(d.pfad), sha256: d.sha256 == null ? null : String(d.sha256), groesse: d.groesse == null ? null : Number(d.groesse), ...(d.breite != null ? { masse: String(d.breite) + 'x' + String(d.hoehe) } : {}), geteilt: d.geteilt === true }))
    : [];
  const erg = istObjekt(z.ergebnis) ? z.ergebnis : null;
  const herkunft = erg && istObjekt(erg.herkunft) ? { version: erg.herkunft.version ?? null, knoten: erg.herkunft.knoten ?? null, manifest_hash: erg.herkunft.manifest_hash ?? null } : null;
  const eingabe = erg && istObjekt(erg.eingabe) ? erg.eingabe : null;
  const verweise = erg && istObjekt(erg.verweise) ? { gesamt: erg.verweise.gesamt ?? null, gekappt: erg.verweise.gekappt === true, liste: Array.isArray(erg.verweise.liste) ? erg.verweise.liste.slice(0, 20).map((v) => (istObjekt(v) ? { art: kurz(v.art ?? '', 20), name: kurz(v.name ?? '', 80) } : null)) : [] } : null;
  const hinweise = erg && Array.isArray(erg.hinweise) ? erg.hinweise.slice(0, 5).map((h) => kurz(h, 200)) : [];
  const auftrag = begrenzeBlenderAntwort({
    auftrag_id: String(z.id), operation: String(z.operation), status: String(z.status), project: String(z.project), quelle_datei: String(z.quelle_datei),
    blender_version: z.blender_version == null ? null : String(z.blender_version), knoten: z.knoten == null ? null : String(z.knoten), dauer_ms: z.dauer_ms == null ? null : Number(z.dauer_ms),
    erstellt: zeit(z.erstellt_at), gestartet: zeit(z.gestartet_at), beendet: zeit(z.beendet_at),
    fehler_code: z.fehler_code == null ? null : String(z.fehler_code), ...(z.fehler_text ? { fehler_text: kurz(z.fehler_text, 500) } : {}),
    ...(dateien.length ? { dateien } : {}), ...(herkunft ? { herkunft } : {}),
    ...(erg && erg.info !== undefined ? { info: kuerzeBlenderInfo(erg.info) } : {}), ...(verweise ? { verweise } : {}), ...(eingabe ? { eingabe } : {}), ...(hinweise.length ? { hinweise } : {}),
  });
  return { ok: true, auftrag };
}
