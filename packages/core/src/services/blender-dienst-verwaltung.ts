/**
 * P32-T8 Schritt B (Entwurf c0796866, ahorn 733d4d46 a-d): Admin-Aktionen des Blender-Dienstes im BESTEHENDEN admin-Weg (agent-profil-admin.ts, keine neue MCP-Funktion, kein neues Tool).
 * Muster api-verlauf-nachzug.ts: ACTIONS, PARAMETER, ist...Action, fuehre...AdminAus(action, args, akteur). Die Datenbanklogik steht in blender-dienst-admin.ts (Schritt A).
 *  - Rechte: Status, Knotenliste und Versionseinstellung wie profil_schalter_setzen auf Projektebene (pruefeProfilVerwalter). ZUWEISEN/ENTZIEHEN wirken global (je Account) und brauchen die GLOBALE Rolle
 *    (User oder aktiver Koordinator, darfBlenderDienstGlobalVerwalten, M1 ahorn f807ed56); die Zuweisungsliste im Status sehen andere nur mit der Zeile des eigenen Accounts. Akteur nur aus dem authentifizierten Transport, nie aus Argumenten.
 *  - blender_dienst_status: Schalter blender_bruecke (global/projekt, Standard AUS), Zuweisungen (max 200), Knotenliste, Versionseinstellung des Projekts. Schlank.
 *  - blender_dienst_zuweisen / blender_dienst_entziehen: je ACCOUNT (blender_account_id, UUID), Grund Pflicht (>= 5). Verwalten geht auch bei Schalter AUS (Antwort nennt schalter.aktiv); der ZUGRIFF prueft pruefeBlenderZugriff bei jedem Auftrag (Schalter AUS hat Vorrang).
 *  - blender_knoten_liste: Knoten mit Typ, Zustand, Plaetzen (Server-Knoten 'aus' bei Schalter AUS).
 *  - blender_version_einstellen: Projekteinstellung (blender_version, z. B. 5.1; leer = automatisch nach Dateikopf). Der Aufruf kennt die Dateiserien des Projekts nicht; die Regel 'nie aelter als die Datei' prueft jeder Auftrag (waehleBlenderVersion).
 * Gehoert zum BLENDER-SATZ (agent-profil-admin.ts importiert diese Datei).
 */
import { getPool } from '../db/client.js';
import type { AusweisAkteur, W1bAkteur } from './agent-profil-vertrag.js';
import { ProfilVerwaltungFehler, pruefeProfilVerwalter } from './agent-profil-verwalter.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import { BLENDER_BRUECKE_FUNKTION } from './blender-bruecke.js';
import type { BlenderDb } from './blender-ergebnisse.js';
import {
  entzieheBlenderDienst, leseBlenderDienstZuweisungen, leseBlenderKnoten, leseBlenderVersionEinstellung, setzeBlenderVersionEinstellung, weiseBlenderDienstZu,
} from './blender-dienst-admin.js';

export const BLENDER_DIENST_ADMIN_ACTIONS = ['blender_dienst_status', 'blender_dienst_zuweisen', 'blender_dienst_entziehen', 'blender_knoten_liste', 'blender_version_einstellen'] as const;
/** Nur NEUE Parameternamen (project und grund bestehen schon). */
export const BLENDER_DIENST_ADMIN_PARAMETER: Record<string, Record<string, unknown>> = {
  blender_account_id: { type: 'string', description: 'blender_dienst_zuweisen/blender_dienst_entziehen: Account-ID (UUID) des Accounts, dem der Blender-Dienst zugewiesen bzw. entzogen wird (grund Pflicht, ohne Zeile kein Zugriff, auch nicht fuer den Admin)' },
  blender_version: { type: 'string', description: 'blender_version_einstellen: Blender-Serie des Projekts, z. B. 5.1 (nur installierte Serien); leer = automatisch nach Dateikopf (grund Pflicht)' },
};

export function istBlenderDienstAdminAction(action: string): boolean {
  return (BLENDER_DIENST_ADMIN_ACTIONS as readonly string[]).includes(action);
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Kurzname des Akteurs fuer das Audit (nur aus dem authentifizierten Akteur). */
function akteurName(a: W1bAkteur | AusweisAkteur): string {
  if (a.art === 'identitaet') { const id = (a.principal as unknown as { agent_id?: unknown }).agent_id; return 'identitaet:' + (typeof id === 'string' && id ? id.slice(0, 100) : 'unbekannt'); }
  if (a.art === 'legacy_koordinator') return 'legacy:' + String(a.agent_id).slice(0, 100);
  return a.art;
}

/**
 * M1 (ahorn f807ed56): Zuweisen und Entziehen wirken GLOBAL (je Account), ein Projekt ist keine Rechtequelle. Dieselbe Pruefung wie profil_schalter_setzen auf Ebene global (agent-profil-schalter.ts, P22-T57):
 * der authentifizierte User, oder eine Identitaet, die in PG ein AKTIVER KOORDINATOR des Aufrufprojekts ist. Main, Arbeitsagenten, Daemon und der Legacy-Koordinator ohne Ausweis (nur hier bewusst strenger) haben es NICHT.
 * db ist austauschbar (Test ohne Datenbank).
 */
export async function darfBlenderDienstGlobalVerwalten(akteur: W1bAkteur | AusweisAkteur, project: string, db: BlenderDb): Promise<boolean> {
  if (akteur.art === 'user') return true;
  if (akteur.art !== 'identitaet') return false;
  const id = (akteur.principal as unknown as { identity_id?: unknown }).identity_id;
  if (typeof id !== 'string' || id === '') return false;
  const r = await db.query("SELECT 1 FROM agent_identitaeten WHERE id = $1 AND project = $2 AND status = 'aktiv' AND rolle = 'koordinator'", [id, project]);
  return r.rows.length > 0;
}

/** Account der Identitaet des Akteurs (fuer die eigene Zeile in der Statusliste). User und unbekannt: null. */
async function eigenerAccount(akteur: W1bAkteur | AusweisAkteur, db: BlenderDb): Promise<string | null> {
  if (akteur.art !== 'identitaet') return null;
  const id = (akteur.principal as unknown as { identity_id?: unknown }).identity_id;
  if (typeof id !== 'string' || id === '') return null;
  const r = await db.query('SELECT account_id FROM agent_identitaeten WHERE id = $1', [id]);
  const a = r.rows[0]?.account_id;
  return a == null ? null : String(a);
}

/** Statusliste: alle Zuweisungen nur fuer die globale Rolle, sonst nur die Zeile des eigenen Accounts. */
async function zuweisungenFuer(db: BlenderDb, akteur: W1bAkteur | AusweisAkteur, global: boolean): Promise<unknown[]> {
  const alle = await leseBlenderDienstZuweisungen(db);
  if (global) return alle;
  const eigen = await eigenerAccount(akteur, db);
  return eigen === null ? [] : alle.filter((z) => z.account_id === eigen);
}

const RECHT_GLOBAL = { grund: 'blender_dienst_global: nur User oder aktiver Koordinator' };

export async function fuehreBlenderDienstAdminAus(action: string, args: Record<string, unknown>, akteur: W1bAkteur | AusweisAkteur | null): Promise<Record<string, unknown>> {
  try {
    if (!akteur) throw new ProfilVerwaltungFehler('recht_fehlt');
    const project = text(args.project);
    if (!project) throw new ProfilVerwaltungFehler('project_fehlt');
    await pruefeProfilVerwalter(akteur as AusweisAkteur, project);
    const schalter = await leseProfilProduktSchalter(BLENDER_BRUECKE_FUNKTION, project);
    const schalterAn = schalter.aktiv === true && !schalter.letzter_fehler;
    const db = getPool() as unknown as BlenderDb;
    const kopf = { success: true as const, action, project, schalter: { aktiv: schalterAn, quelle: schalter.quelle } };
    const wer = akteurName(akteur);
    const global = await darfBlenderDienstGlobalVerwalten(akteur, project, db);
    const aenderung = (r: Awaited<ReturnType<typeof weiseBlenderDienstZu>>): Record<string, unknown> => (r.ok ? { ...kopf, geaendert: r.geaendert } : { success: false, action, error: r.code, message: r.meldung });
    switch (action) {
      case 'blender_dienst_status':
        return { ...kopf, global_verwalter: global, zuweisungen: await zuweisungenFuer(db, akteur, global), knoten: await leseBlenderKnoten(db, { schalter_an: schalterAn }), version_einstellung: await leseBlenderVersionEinstellung(db, project) };
      case 'blender_knoten_liste':
        return { ...kopf, knoten: await leseBlenderKnoten(db, { schalter_an: schalterAn }) };
      case 'blender_dienst_zuweisen':
        if (!global) throw new ProfilVerwaltungFehler('recht_fehlt', RECHT_GLOBAL);
        return aenderung(await weiseBlenderDienstZu(db, { account_id: text(args.blender_account_id), akteur: wer, grund: text(args.grund) }));
      case 'blender_dienst_entziehen':
        if (!global) throw new ProfilVerwaltungFehler('recht_fehlt', RECHT_GLOBAL);
        return aenderung(await entzieheBlenderDienst(db, { account_id: text(args.blender_account_id), akteur: wer, grund: text(args.grund) }));
      case 'blender_version_einstellen': {
        const v = text(args.blender_version);
        const r = await setzeBlenderVersionEinstellung(db, { project, version: v === '' ? null : v, akteur: wer, grund: text(args.grund) });
        return r.ok ? { ...kopf, geaendert: r.geaendert, version_einstellung: await leseBlenderVersionEinstellung(db, project) } : aenderung(r);
      }
      default:
        return { success: false, action, error: 'aktion_unbekannt' };
    }
  } catch (err) {
    if (err instanceof ProfilVerwaltungFehler) return { success: false, action, error: err.code, ...(err.details ? { details: err.details } : {}) };
    return { success: false, action, error: 'blender_dienst_fehler' };
  }
}
