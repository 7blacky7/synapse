/**
 * P32-T8 Schritt A (Entwurf c0796866, Antworten ahorn 733d4d46): Verwaltung des Blender-Dienstes. Reine Datenbankfunktionen ueber BlenderDb (testbar ohne Dispatcher), KEINE Tool-Aktion;
 * der Einhaengepunkt im Admin-Dispatcher (W1B_DIENSTE) ist Schritt B nach der Pruefung.
 *  - Zuweisung je Account (nur je Account, d): OHNE EINTRAG KEIN ZUGRIFF. Auch der instanz_admin braucht eine Zeile (a) und kann sich selbst zuweisen; VERWALTEN darf er ohne Zeile.
 *  - Zugriff (pruefeBlenderZugriff) wird bei JEDEM Aufruf geprueft: Schalter blender_bruecke AUS hat Vorrang vor jeder Zuweisung, dann Account vorhanden, nicht gesperrt, zugewiesen.
 *    Der Schalterwert kommt vom Aufrufer (schalter_an), diese Datei liest keinen Produkt-Schalter.
 *  - Entzug wirkt auf NEUE Auftraege sofort; laufende laufen aus (Orchestrierung T10 c).
 *  - Projekteinstellung blender_version in eigener Tabelle blender_projekt_einstellung (b), Pruefung ueber pruefeBlenderVersionEinstellung.
 *  - Jede Aenderung: Grund Pflicht (>= 5 Zeichen) und eine Zeile in blender_dienst_audit, in DEMSELBEN Statement wie die Aenderung (nur bei echter Aenderung).
 */
import type { BlenderDb } from './blender-ergebnisse.js';
import { blenderSerieZahlen, pruefeBlenderVersionEinstellung } from './blender-version.js';

export const BLENDER_DIENST_GRUND_MIN = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type VersionFehlercode = Extract<ReturnType<typeof pruefeBlenderVersionEinstellung>, { ok: false }>['code'];
export type BlenderDienstFehlercode = 'account_ungueltig' | 'account_unbekannt' | 'account_gesperrt' | 'grund_fehlt' | 'akteur_fehlt' | 'projekt_ungueltig';
export type BlenderDienstAenderung = { ok: true; geaendert: boolean } | { ok: false; code: BlenderDienstFehlercode | VersionFehlercode; meldung: string };
export type BlenderZugriffGrund = 'schalter_aus' | 'account_ungueltig' | 'account_unbekannt' | 'account_gesperrt' | 'nicht_zugewiesen';
export type BlenderZugriff = { erlaubt: true } | { erlaubt: false; grund: BlenderZugriffGrund };

const fehler = (code: BlenderDienstFehlercode, meldung: string): BlenderDienstAenderung => ({ ok: false, code, meldung });

function pruefeKopf(akteur: unknown, grund: unknown): BlenderDienstAenderung | null {
  if (typeof akteur !== 'string' || akteur.trim() === '' || akteur.length > 200) return fehler('akteur_fehlt', 'Der Akteur fehlt.');
  if (typeof grund !== 'string' || grund.trim().length < BLENDER_DIENST_GRUND_MIN) return fehler('grund_fehlt', 'Ein Grund mit mindestens ' + String(BLENDER_DIENST_GRUND_MIN) + ' Zeichen ist Pflicht.');
  return null;
}
const gueltigeAccountId = (id: unknown): id is string => typeof id === 'string' && UUID.test(id);
const gueltigesProjekt = (p: unknown): p is string => typeof p === 'string' && p.trim() !== '' && p.length <= 100 && !/[\u0000-\u001f]/.test(p);

/** Weist den Dienst einem Account zu (nur vorhandene, nicht gesperrte Accounts). Wiederholung ist ein No-op (geaendert:false, kein zweiter Audit-Eintrag). */
export async function weiseBlenderDienstZu(db: BlenderDb, o: { account_id: string; akteur: string; grund: string }): Promise<BlenderDienstAenderung> {
  const k = pruefeKopf(o.akteur, o.grund);
  if (k) return k;
  if (!gueltigeAccountId(o.account_id)) return fehler('account_ungueltig', 'Die Account-ID ist keine UUID.');
  const acc = await db.query('SELECT gesperrt FROM auth_accounts WHERE id::text = $1::text', [o.account_id]);
  if (acc.rows.length === 0) return fehler('account_unbekannt', 'Der Account existiert nicht.');
  if (acc.rows[0]!.gesperrt === true) return fehler('account_gesperrt', 'Ein gesperrter Account bekommt den Dienst nicht.');
  const r = await db.query(
    "WITH neu AS (INSERT INTO blender_dienst_zuweisung(account_id, dienst, zugewiesen_von) SELECT $1::text, 'blender', $2::text WHERE EXISTS (SELECT 1 FROM auth_accounts WHERE id::text = $1::text AND NOT gesperrt) ON CONFLICT DO NOTHING RETURNING account_id) INSERT INTO blender_dienst_audit(akteur, aktion, account_id, grund) SELECT $2::text, 'zuweisen', account_id, $3::text FROM neu RETURNING id",
    [o.account_id, o.akteur.trim(), o.grund.trim()]);
  return { ok: true, geaendert: r.rows.length === 1 };
}

/** Entzieht den Dienst. Wirkt auf neue Auftraege sofort; laufende laufen aus. Auch fuer gesperrte oder unbekannte Accounts erlaubt (raeumt die Zeile weg). */
export async function entzieheBlenderDienst(db: BlenderDb, o: { account_id: string; akteur: string; grund: string }): Promise<BlenderDienstAenderung> {
  const k = pruefeKopf(o.akteur, o.grund);
  if (k) return k;
  if (!gueltigeAccountId(o.account_id)) return fehler('account_ungueltig', 'Die Account-ID ist keine UUID.');
  const r = await db.query(
    "WITH weg AS (DELETE FROM blender_dienst_zuweisung WHERE account_id = $1::text AND dienst = 'blender' RETURNING account_id) INSERT INTO blender_dienst_audit(akteur, aktion, account_id, grund) SELECT $2::text, 'entziehen', account_id, $3::text FROM weg RETURNING id",
    [o.account_id, o.akteur.trim(), o.grund.trim()]);
  return { ok: true, geaendert: r.rows.length === 1 };
}

export interface BlenderZuweisungZeile { account_id: string; name: string | null; rolle: string | null; gesperrt: boolean | null; zugewiesen_von: string | null; zugewiesen_am: string | null }
/** Schlanke Liste (hoechstens 200 Zeilen, aelteste zuerst). Accounts, die es nicht mehr gibt, erscheinen mit name null. */
export async function leseBlenderDienstZuweisungen(db: BlenderDb): Promise<BlenderZuweisungZeile[]> {
  const r = await db.query(
    "SELECT z.account_id, a.name, a.rolle, a.gesperrt, z.zugewiesen_von, z.zugewiesen_am FROM blender_dienst_zuweisung z LEFT JOIN auth_accounts a ON a.id::text = z.account_id WHERE z.dienst = 'blender' ORDER BY z.zugewiesen_am, z.account_id LIMIT 200");
  return r.rows.map((x) => ({
    account_id: String(x.account_id), name: x.name == null ? null : String(x.name), rolle: x.rolle == null ? null : String(x.rolle),
    gesperrt: x.gesperrt == null ? null : x.gesperrt === true, zugewiesen_von: x.zugewiesen_von == null ? null : String(x.zugewiesen_von),
    zugewiesen_am: x.zugewiesen_am == null ? null : new Date(x.zugewiesen_am as string | number | Date).toISOString(),
  }));
}

/** Zugriff auf den Blender-Dienst, bei JEDEM Aufruf zu pruefen. Schalter AUS hat Vorrang (kein Datenbankzugriff); danach Account vorhanden, nicht gesperrt, zugewiesen (auch der Admin). */
export async function pruefeBlenderZugriff(db: BlenderDb, o: { account_id: string; schalter_an: boolean }): Promise<BlenderZugriff> {
  if (o.schalter_an !== true) return { erlaubt: false, grund: 'schalter_aus' };
  if (!gueltigeAccountId(o.account_id)) return { erlaubt: false, grund: 'account_ungueltig' };
  const r = await db.query(
    "SELECT a.gesperrt, EXISTS (SELECT 1 FROM blender_dienst_zuweisung z WHERE z.account_id = a.id::text AND z.dienst = 'blender') AS zugewiesen FROM auth_accounts a WHERE a.id::text = $1::text",
    [o.account_id]);
  const z = r.rows[0];
  if (!z) return { erlaubt: false, grund: 'account_unbekannt' };
  if (z.gesperrt === true) return { erlaubt: false, grund: 'account_gesperrt' };
  if (z.zugewiesen !== true) return { erlaubt: false, grund: 'nicht_zugewiesen' };
  return { erlaubt: true };
}

export interface BlenderKnotenZeile { id: string; typ: string; besitzer_account: string | null; zustand: string; plaetze_gesamt: number; plaetze_belegt: number; heartbeat_am: string | null }
/** Schlanke Knotenliste (hoechstens 200). Ist der Schalter AUS, steht der Server-Knoten auf 'aus', egal was in der Zeile steht. */
export async function leseBlenderKnoten(db: BlenderDb, o: { schalter_an: boolean }): Promise<BlenderKnotenZeile[]> {
  const r = await db.query('SELECT id, typ, besitzer_account, zustand, plaetze_gesamt, plaetze_belegt, heartbeat_at FROM blender_knoten ORDER BY id LIMIT 200');
  return r.rows.map((x) => ({
    id: String(x.id), typ: String(x.typ), besitzer_account: x.besitzer_account == null ? null : String(x.besitzer_account),
    zustand: x.typ === 'server' && o.schalter_an !== true ? 'aus' : String(x.zustand),
    plaetze_gesamt: Number(x.plaetze_gesamt ?? 0), plaetze_belegt: Number(x.plaetze_belegt ?? 0),
    heartbeat_am: x.heartbeat_at == null ? null : new Date(x.heartbeat_at as string | number | Date).toISOString(),
  }));
}

/** Projekteinstellung blender_version lesen (null = automatisch nach Dateikopf). */
export async function leseBlenderVersionEinstellung(db: BlenderDb, project: string): Promise<string | null> {
  if (!gueltigesProjekt(project)) return null;
  const r = await db.query('SELECT blender_version FROM blender_projekt_einstellung WHERE project = $1::text', [project]);
  return r.rows[0] ? String(r.rows[0].blender_version) : null;
}

/**
 * Projekteinstellung blender_version setzen (version z. B. '5.1', gespeichert wird die Serie) oder entfernen (version null/leer = automatisch). Geprueft ueber pruefeBlenderVersionEinstellung:
 * nie aelter als die neueste .blend-Serie des Projekts (hoechsteDateiSerie, aus dem Asset-Index, vom Aufrufer) und nur installierte Serien (installiert, vom Aufrufer; Standard der Pruefung sonst).
 */
export async function setzeBlenderVersionEinstellung(db: BlenderDb, o: { project: string; version: string | null; akteur: string; grund: string; hoechsteDateiSerie?: string | null; installiert?: Readonly<Record<string, string>> }): Promise<BlenderDienstAenderung> {
  const k = pruefeKopf(o.akteur, o.grund);
  if (k) return k;
  if (!gueltigesProjekt(o.project)) return fehler('projekt_ungueltig', 'Der Projektname ist ungueltig.');
  const roh = typeof o.version === 'string' ? o.version.trim() : '';
  if (roh === '') {
    const r = await db.query(
      "WITH weg AS (DELETE FROM blender_projekt_einstellung WHERE project = $1::text RETURNING project) INSERT INTO blender_dienst_audit(akteur, aktion, project, grund) SELECT $2::text, 'version_entfernen', project, $3::text FROM weg RETURNING id",
      [o.project, o.akteur.trim(), o.grund.trim()]);
    return { ok: true, geaendert: r.rows.length === 1 };
  }
  const p = o.installiert ? pruefeBlenderVersionEinstellung(roh, o.hoechsteDateiSerie ?? null, o.installiert) : pruefeBlenderVersionEinstellung(roh, o.hoechsteDateiSerie ?? null);
  if (!p.ok) return { ok: false, code: p.code, meldung: p.meldung };
  const z = blenderSerieZahlen(roh);
  const serie = z ? String(z[0]) + '.' + String(z[1]) : roh;
  const r = await db.query(
    "WITH neu AS (INSERT INTO blender_projekt_einstellung(project, blender_version, gesetzt_von, grund) VALUES ($1::text, $2::text, $3::text, $4::text) ON CONFLICT (project) DO UPDATE SET blender_version = EXCLUDED.blender_version, gesetzt_von = EXCLUDED.gesetzt_von, gesetzt_am = clock_timestamp(), grund = EXCLUDED.grund WHERE blender_projekt_einstellung.blender_version IS DISTINCT FROM EXCLUDED.blender_version RETURNING project) INSERT INTO blender_dienst_audit(akteur, aktion, project, grund, wert) SELECT $3::text, 'version_setzen', project, $4::text, $2::text FROM neu RETURNING id",
    [o.project, serie, o.akteur.trim(), o.grund.trim()]);
  return { ok: true, geaendert: r.rows.length === 1 };
}
