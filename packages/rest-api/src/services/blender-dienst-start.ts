/**
 * P32-T7c1 (Entwurf 103fff1d, ahorn 47164 + Auflagen A1-A4): Start der Blender-Auftraege im Hintergrund, Aufnehmen wartender Auftraege nach dem Neustart und die Anbindung an asset_intel (kontext, nachAnlegen).
 * Fabrik mit INJIZIERTEN Abhaengigkeiten (Dienst, Meldung, Schalter, Mitgliedschaft, Dateiinfo): vollstaendig mit Fakes testbar; die echten Abhaengigkeiten baut T7c2 in server.ts. Blender-Satz.
 *  - A1: beim Start eines Laufs werden Schalter UND Zugriff (Zuweisung, gesperrt) erneut geprueft; sonst endet der Auftrag mit fehler zugriff_<grund>.
 *  - A2: ein Auftrag startet nie doppelt: Schutz im Prozess (laufend) UND das bedingte UPDATE wartet->laeuft im Register (starteBlenderAuftrag).
 *  - A3: der Hintergrund-Lauf ist mit catch gesichert; eine Zeile bleibt nie in 'laeuft' haengen (Ausnahme -> fehler intern_start, Lauf ohne Ende -> fehler lauf_ohne_ende).
 *  - A4: erzwungene Konten ohne Zugang -> kontext liefert 'recht_fehlt'; der Bestands-Account gilt nur bei NICHT erzwungenen Konten.
 *  - Auftraege, die in 'wartet' laenger als maxAlterMin (Standard 60) stehen, werden nicht mehr gestartet, sondern als fehler zu_alt gemeldet.
 *  - Fertigmeldung: EINE Zeile (Operation, auftrag_id, Status, Fehlercode) NUR an den Ausloeser (ausloeser_agent) ueber abh.melde (T7c2: Systemabsender); Meldefehler werden geloggt, nie geworfen. Keine Pfade, keine Keys.
 */
import { baueBlenderAuftrag, beendeBlenderAuftrag, pruefeBlenderZugriff } from '@synapse/core';
import type { BlenderAuftrag, BlenderDb } from '@synapse/core';

export const BLENDER_WARTEND_MAX_ALTER_MIN_STANDARD = 60;
const AUFNEHMEN_MAX = 50;
const PARAMETER_FELDER = ['kamera', 'frame', 'breite', 'hoehe', 'samples', 'engine', 'format'] as const;

/** uebernommen (M1, ahorn): true NUR, wenn fuehreAus die Zeile uebernommen hat (bedingtes UPDATE wartet->laeuft gewonnen, der Lauf hat einen Platz bekommen und selbst einen Endzustand geschrieben oder haette ihn schreiben muessen). Fehlt es oder ist es false, bleibt die Zeile unberuehrt. */
export interface BlenderStartErgebnis { status?: string; fehler_code?: string | null; uebernommen?: boolean }
export interface BlenderMeldung { project: string; agent: string | null; /** P32-T7: Identitaet des Ausloesers (gespeichert im Auftrag); fehlt bei Altzeilen. */ identity_id?: string | null; account_id: string; auftrag_id: string; text: string }
export interface BlenderDateiInfoStart { revision: number | null; kopf: unknown }
export interface BlenderStartAbhaengigkeiten {
  db: BlenderDb;
  /** Fuehrt EINEN Auftrag im belegten Platz aus (T7c2: fuehreBlenderDienstAus mit den echten Abhaengigkeiten). */
  fuehreAus(a: { auftrag_id: string; project: string; auftrag: BlenderAuftrag; version: string; knoten: string }): Promise<BlenderStartErgebnis>;
  schalterAn(project: string): Promise<boolean>;
  melde(m: BlenderMeldung): Promise<void>;
  maxAlterMin?: number;
  log?: (text: string) => void;
  // --- nur fuer die Anbindung (kontext) ---
  accountsErzwungen?(): boolean;
  aktuellerAccount?(): string | undefined;
  bestandsAccount?: string;
  leseDateiInfo?(project: string, pfad: string): Promise<BlenderDateiInfoStart | null>;
  kontingent?(): Promise<{ max: number; quelle: string }> | { max: number; quelle: string };
  installiert?: Readonly<Record<string, string>>;
}

interface Zeile { id: string; project: string; account: string; agent: string | null; identity: string | null; operation: string; quelle_datei: string; parameter: Record<string, unknown>; version: string | null; knoten: string | null; status: string; alter_min: number }

const codeVon = (e: unknown): string => { const c = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined; return typeof c === 'string' && /^[a-z0-9_]{1,40}$/i.test(c) ? c : 'unbekannt'; };

async function ladeZeile(db: BlenderDb, id: string): Promise<Zeile | null> {
  const r = await db.query(
    'SELECT id::text AS id, project, ausloeser_account, ausloeser_agent, ausloeser_identity_id::text AS ausloeser_identity_id, operation, quelle_datei, parameter, blender_version, knoten, status, (extract(epoch from (clock_timestamp() - erstellt_at)) / 60)::float8 AS alter_min FROM blender_auftraege WHERE id = $1::uuid',
    [id]);
  const x = r.rows[0];
  if (!x) return null;
  return {
    id: String(x.id), project: String(x.project), account: String(x.ausloeser_account), agent: x.ausloeser_agent == null ? null : String(x.ausloeser_agent), identity: x.ausloeser_identity_id == null ? null : String(x.ausloeser_identity_id),
    operation: String(x.operation), quelle_datei: String(x.quelle_datei), parameter: typeof x.parameter === 'object' && x.parameter !== null ? x.parameter as Record<string, unknown> : {},
    version: x.blender_version == null ? null : String(x.blender_version), knoten: x.knoten == null ? null : String(x.knoten), status: String(x.status), alter_min: Number(x.alter_min ?? 0),
  };
}

/** Baut den Auftrag aus der Zeile neu (job_id = Zeilen-id); die Pruefung macht baueBlenderAuftrag erneut. */
export function baueBlenderAuftragAusZeile(z: Pick<Zeile, 'id' | 'operation' | 'quelle_datei' | 'parameter'>): BlenderAuftrag {
  const eingang: Record<string, unknown> = { operation: z.operation, file_path: z.quelle_datei };
  for (const f of PARAMETER_FELDER) if (z.parameter[f] !== undefined && z.parameter[f] !== null) eingang[f] = z.parameter[f];
  return baueBlenderAuftrag(eingang, z.id);
}

/** V1 (ahorn 47159): Mitgliedschaft = die Identitaet des Aufrufers gehoert zum Account (das Ausweis-Gate hat das Projekt schon zugelassen) ODER der Account hat eine aktive Identitaet in diesem Projekt (Status fuer Projektmitglieder). Spaeter durch die echte P31-Mitgliedschaft ersetzen - nur hier. */
export async function istBlenderProjektMitglied(db: BlenderDb, o: { account_id: string; project: string; agentId?: string }): Promise<boolean> {
  if (o.agentId) {
    const a = await db.query("SELECT 1 FROM agent_identitaeten WHERE agent_id = $1::text AND account_id = $2::uuid AND status = 'aktiv' LIMIT 1", [o.agentId, o.account_id]);
    if (a.rows.length > 0) return true;
  }
  const b = await db.query("SELECT 1 FROM agent_identitaeten WHERE account_id = $1::uuid AND project = $2::text AND status = 'aktiv' LIMIT 1", [o.account_id, o.project]);
  return b.rows.length > 0;
}

export function erzeugeBlenderDienstStart(abh: BlenderStartAbhaengigkeiten) {
  const laufend = new Set<string>();
  const maxAlter = abh.maxAlterMin ?? BLENDER_WARTEND_MAX_ALTER_MIN_STANDARD;
  const log = (t: string): void => { try { abh.log?.(t); } catch { /* Log darf nie werfen */ } };

  const zeile = (z: Zeile, status: string, code: string | null | undefined): string => 'Blender ' + z.operation + ' ' + z.id + ': ' + status + (code ? ' (' + code + ')' : '');
  async function meldeSicher(z: Zeile, text: string): Promise<void> {
    if (!z.agent && !z.identity) { log('Blender-Meldung ohne Ausloeser-Agent uebersprungen: ' + z.id); return; }
    try { await abh.melde({ project: z.project, agent: z.agent, account_id: z.account, auftrag_id: z.id, text, ...(z.identity ? { identity_id: z.identity } : {}) }); }
    catch (e) { log('Blender-Meldung fehlgeschlagen: ' + codeVon(e)); }
  }
  async function beende(z: Zeile, code: string, text: string): Promise<boolean> {
    let geaendert = false;
    try { geaendert = await beendeBlenderAuftrag(abh.db, z.id, { ok: false, fehler_code: code, fehler_text: text }); }
    catch (e) { log('Blender-Auftrag nicht beendet: ' + codeVon(e)); }
    if (geaendert) await meldeSicher(z, zeile(z, 'fehler', code));
    return geaendert;
  }

  /** Startet EINEN wartenden Auftrag und liefert, wenn der Lauf zu Ende ist. */
  async function starte(auftragId: string): Promise<'gestartet' | 'nicht_wartend' | 'abgelehnt' | 'schon_aktiv' | 'nicht_uebernommen'> {
    if (laufend.has(auftragId)) return 'schon_aktiv';
    laufend.add(auftragId);
    let z: Zeile | null = null;
    try {
      z = await ladeZeile(abh.db, auftragId);
      if (!z || z.status !== 'wartet') return 'nicht_wartend';
      // A1: Schalter und Zugriff beim Start erneut pruefen
      const zg = await pruefeBlenderZugriff(abh.db, { account_id: z.account, schalter_an: await abh.schalterAn(z.project) });
      if (!zg.erlaubt) { await beende(z, 'zugriff_' + zg.grund, 'Der Zugriff auf den Blender-Dienst ist nicht mehr gegeben (' + zg.grund + ').'); return 'abgelehnt'; }
      if (z.alter_min > maxAlter) { await beende(z, 'zu_alt', 'Der Auftrag hat laenger als ' + String(maxAlter) + ' Minuten gewartet und wird nicht mehr gestartet.'); return 'abgelehnt'; }
      let auftrag: BlenderAuftrag;
      try { auftrag = baueBlenderAuftragAusZeile(z); } catch (e) { await beende(z, 'auftrag_ungueltig', 'Der Auftrag ist nicht mehr gueltig (' + codeVon(e) + ').'); return 'abgelehnt'; }
      if (!z.version) { await beende(z, 'version_fehlt', 'Dem Auftrag fehlt die Blender-Version.'); return 'abgelehnt'; }
      // A2: das bedingte UPDATE wartet->laeuft macht das Register (starteBlenderAuftrag); hier schuetzt laufend gegen einen zweiten Start im Prozess
      const erg = await abh.fuehreAus({ auftrag_id: z.id, project: z.project, auftrag, version: z.version, knoten: z.knoten ?? 'server' });
      // M1 (ahorn): lauf_ohne_ende NUR nach einer Uebernahme; ohne Uebernahme (kein Platz, UPDATE verloren, fremd laufend) bleibt die Zeile unberuehrt (eine wartende bleibt 'wartet').
      if (erg?.uebernommen !== true) { log('Blender-Auftrag nicht uebernommen: ' + z.id); return 'nicht_uebernommen'; }
      // A3: nie in 'laeuft' haengen lassen (beende ist bedingt und aendert nur wartet/laeuft)
      const ohneEnde = await beende(z, 'lauf_ohne_ende', 'Der Lauf endete ohne Endstatus.');
      if (!ohneEnde) await meldeSicher(z, zeile(z, erg?.status ?? 'unbekannt', erg?.fehler_code ?? null));
      return 'gestartet';
    } catch (e) {
      if (z) await beende(z, 'intern_start', 'Interner Fehler beim Lauf (' + codeVon(e) + ').');
      else log('Blender-Start fehlgeschlagen: ' + codeVon(e));
      return 'abgelehnt';
    } finally {
      laufend.delete(auftragId);
      // M2 (ahorn): nach JEDEM Laufende wartende Auftraege erneut aufnehmen (die Kapazitaet war evtl. voll); ein laufender Durchgang wird geteilt, kein Ueberlappen, keine Endlosschleife.
      void nimmAuf().catch(() => undefined);
    }
  }

  /** Nach dem Neustart (NACH den Altlasten, Z2): wartende Auftraege nacheinander starten; die Kapazitaet entscheidet. */
  type Aufnahme = { gestartet: number; abgelehnt: number; uebersprungen: number };
  let aufnahme: Promise<Aufnahme> | null = null;
  /** M2: ein laufender Durchgang wird geteilt (Schutz gegen Ueberlappung). */
  function nimmAuf(): Promise<Aufnahme> {
    if (aufnahme) return aufnahme;
    const p: Promise<Aufnahme> = nimmAufDurchgang().finally(() => { if (aufnahme === p) aufnahme = null; });
    aufnahme = p;
    return p;
  }
  /** Wartet, bis kein Durchgang mehr laeuft (fuer Tests und geordnetes Beenden). */
  async function ruhe(): Promise<void> { while (aufnahme) { await aufnahme.catch(() => undefined); } }
  async function nimmAufDurchgang(): Promise<Aufnahme> {
    const out = { gestartet: 0, abgelehnt: 0, uebersprungen: 0 };
    const r = await abh.db.query("SELECT id::text AS id FROM blender_auftraege WHERE status = 'wartet' ORDER BY erstellt_at LIMIT " + String(AUFNEHMEN_MAX));
    for (const x of r.rows) {
      const s = await starte(String(x.id));
      if (s === 'gestartet') out.gestartet++; else if (s === 'abgelehnt') out.abgelehnt++; else out.uebersprungen++;
    }
    return out;
  }

  /** Meldung fuer Auftraege, die der Neustart unterbrochen hat (raeumeBlenderAltlastenAuf.unterbrochen). */
  async function meldeUnterbrochene(liste: ReadonlyArray<{ auftrag_id: string; project: string; agent: string | null; identity_id?: string | null; account_id: string | null; operation: string | null }>): Promise<void> {
    for (const u of liste) {
      if ((!u.agent && !u.identity_id) || !u.account_id) continue;
      await meldeSicher({ id: u.auftrag_id, project: u.project, account: u.account_id, agent: u.agent, identity: u.identity_id ?? null, operation: u.operation ?? 'auftrag', quelle_datei: '', parameter: {}, version: null, knoten: null, status: 'fehler', alter_min: 0 }, 'Blender ' + (u.operation ?? 'auftrag') + ' ' + u.auftrag_id + ': fehler (abgebrochen_neustart)');
    }
  }

  const anbindung = {
    async kontext(e: { project: string; agentId?: string }) {
      const erzwungen = abh.accountsErzwungen ? abh.accountsErzwungen() : false;
      // A4: bei erzwungenen Konten NIE auf den Bestands-Account zurueckfallen
      const account = erzwungen ? abh.aktuellerAccount?.() : abh.bestandsAccount;
      if (!account) return erzwungen ? ('recht_fehlt' as const) : null;
      if (!abh.leseDateiInfo) return null;
      const leseDateiInfo = abh.leseDateiInfo.bind(abh);
      const kont = abh.kontingent ? await abh.kontingent() : undefined;
      return {
        account_id: account,
        abh: {
          db: abh.db, schalter_an: await abh.schalterAn(e.project),
          istProjektMitglied: (a: string, p: string) => istBlenderProjektMitglied(abh.db, { account_id: a, project: p, ...(e.agentId ? { agentId: e.agentId } : {}) }),
          leseDateiInfo: leseDateiInfo as never,
          ...(kont ? { kontingent: kont } : {}), ...(abh.installiert ? { installiert: abh.installiert } : {}),
        },
      };
    },
    nachAnlegen: (auftragId: string): Promise<void> => starte(auftragId).then(() => undefined),
  };

  return { starte, nimmAuf, ruhe, meldeUnterbrochene, anbindung };
}
