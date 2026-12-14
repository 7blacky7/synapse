/**
 * P32-T7c2 (ahorn 47164/47169): Verdrahtung des Blender-Dienstes im API-Prozess. Baut die echten Abhaengigkeiten fuer blender-dienst-start.ts (T7c1) und blender-dienst.ts (T10c):
 * EINE AssetSpeicher-Instanz (getAssetKonfiguration), BlenderKapazitaet mit den Standardwerten (T5, Lage aus dem Prozess), BlenderLaufRegister, Schalter blender_bruecke je Projekt,
 * Dateiinfo (transport_revision + Dateikopf der .blend ueber readStorageStream) und die Fertigmeldung ueber die INBOX (postToInbox: specialist_inbox mit to_identity_id, die Zustellung weckt den Agenten; M1 ahorn) mit dem festen Systemabsender 'blender-dienst'
 * (NIE als koordinator oder fremde Kennung). Setzt die asset_intel-Anbindung (setzeBlenderAssetIntelAnbindung). server.ts ruft starteBlenderBetrieb() NACH dem Aufraeumen der Altlasten (Z2) und danach
 * nachNeustart(unterbrochen): erst die vom Neustart unterbrochenen Auftraege melden, dann wartende aufnehmen. Blender-Satz. Ohne Schalter blender_bruecke EIN bleibt alles wirkungslos (Schalter AUS hat Vorrang, A1).
 *  - M1 (ahorn): uebernommen = der Lauf hat fn betreten ODER das Register hat die Zeile selbst beendet (Kapazitaet: Warteschlange voll / Frist). Verlorenes UPDATE oder Abbruch vor dem Start = nicht uebernommen.
 */
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { AssetSpeicher, BESTANDS_ACCOUNT_ID, BlenderKapazitaet, accountsErzwungen, aktuellerAccountZugang, getAssetKonfiguration, getPool, leseAgentBezugModus, leseBlenderDateiKopf, leseProfilProduktSchalter, mitAgentAufrufKontext, postToInbox, setzeBlenderAssetIntelAnbindung } from '@synapse/core';
import type { BlenderDb, BlenderKnotenLage } from '@synapse/core';
import { BlenderLaufRegister, blenderLageAusProzess } from './blender-lauf-register.js';
import { fuehreBlenderDienstAus } from './blender-dienst.js';
import type { BlenderSpeicherLeser } from './blender-dienst.js';
import { erzeugeBlenderDienstStart } from './blender-dienst-start.js';
import type { BlenderMeldung, BlenderStartErgebnis } from './blender-dienst-start.js';

export const BLENDER_ABSENDER = 'blender-dienst';
export const BLENDER_AUFTRAEGE_OFFEN_ENV = 'SYNAPSE_BLENDER_AUFTRAEGE_OFFEN_MAX';
const KAPAZITAET_CODES = ['warteschlange_voll', 'wartefrist_abgelaufen', 'kapazitaet_fehler'];
const KOPF_MAX_LESEN = 1024 * 1024;

/** Fertigmeldung ueber die Inbox (postToInbox(absender, empfaenger, text, project)): fester Systemabsender, Empfaenger = Ausloeser-Agent (wird zur Identitaet aufgeloest); ohne Agent keine Meldung. */
export function blenderMelde(sende: (project: string, senderId: string, text: string, empfaenger: string, identityId?: string | null) => Promise<unknown>): (m: BlenderMeldung) => Promise<void> {
  return async (m) => { if (!m.agent && !m.identity_id) return; if (m.identity_id) await sende(m.project, BLENDER_ABSENDER, m.text, m.agent ?? '', m.identity_id); else await sende(m.project, BLENDER_ABSENDER, m.text, m.agent ?? ''); };
}

export interface BlenderInboxAbh {
  db: BlenderDb;
  /** Bezugsmodus (Test: festgelegt); Standard leseAgentBezugModus. */
  leseBezug?: () => Promise<Awaited<ReturnType<typeof leseAgentBezugModus>>>;
  /** Test: eigener Versand; Standard postToInbox. */
  post?: typeof postToInbox;
}

/**
 * Zustellung der Fertigmeldung (P32-T7, P22-T210, Befund 14.12.): ein Agent MIT Ausweis liest nur Zeilen mit to_identity_id. postToInbox loest einen NAMEN aber nur zur Identitaet auf, wenn der Aufrufkontext
 * (AsyncLocalStorage) einen Agentenbezug traegt; Meldungen ohne Request (Neustart, Aufnahme, Timer) wuerden als Namenszeile ohne to_identity_id geschrieben - fuer den Agenten unsichtbar, kein Wecken.
 * Darum loest der Dienst den Empfaenger SELBST auf (genau eine aktive Identitaet dieses Namens im Projekt) und sendet unter eigenem Kontext (principal null, wie user-inbox.ts) an das Identitaetsziel.
 * Der Absender bleibt der feste Systemabsender (nie die Kennung des Aufrufers). Unbekannter oder deaktivierter Empfaenger: NICHTS schreiben, Fehler empfaenger_unbekannt (die Meldung wird vom Aufrufer geloggt).
 * Bezugsmodus 'alt': bisheriger Namensweg.
 */
export async function sendeBlenderInbox(project: string, senderId: string, text: string, empfaenger: string, abh: BlenderInboxAbh, identityId?: string | null): Promise<unknown> {
  const post = abh.post ?? postToInbox;
  const name = String(empfaenger ?? '').trim();
  const unbekannt = (): Error => Object.assign(new Error('empfaenger_unbekannt'), { code: 'empfaenger_unbekannt' });
  const idRoh = String(identityId ?? '').trim();
  if (!name && !idRoh) throw unbekannt();
  const bezug = await (abh.leseBezug ?? leseAgentBezugModus)();
  if (bezug.modus === 'alt') { if (!name) throw unbekannt(); return post(senderId, name, text, project); }
  if (idRoh) {
    // P32-T7 (ahorn): die im Auftrag gespeicherte Identitaet gewinnt immer (auch bei Zugang aus einem fremden Projekt); kein stiller Fallback auf einen inzwischen anders vergebenen Namen.
    // Die Zeile liegt im HEIMATprojekt der Identitaet (dort liest der Ausweis-Agent); liegt der Auftrag in einem anderen Projekt, NENNT der Meldungstext das Auftragsprojekt (Auflage ahorn).
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idRoh)) throw unbekannt();
    const i = await abh.db.query("SELECT id::text AS id, project, agent_id FROM agent_identitaeten WHERE id = $1::text AND status = 'aktiv'", [idRoh]);
    if (i.rows.length !== 1) throw unbekannt();
    const z = { art: 'identity' as const, project: String(i.rows[0].project), agent_id: String(i.rows[0].agent_id), identity_id: String(i.rows[0].id) };
    const meldung = z.project === project ? text : text + ' (Auftragsprojekt: ' + project + ')';
    return mitAgentAufrufKontext({ principal: null, bezug }, () => post(senderId, z, meldung, z.project));
  }
  const r = await abh.db.query("SELECT id::text AS id, agent_id FROM agent_identitaeten WHERE project = $1 AND agent_id = $2 AND status = 'aktiv'", [project, name]);
  if (r.rows.length !== 1) throw unbekannt();
  const ziel = { art: 'identity' as const, project, agent_id: String(r.rows[0].agent_id), identity_id: String(r.rows[0].id) };
  return mitAgentAufrufKontext({ principal: null, bezug }, () => post(senderId, ziel, text, project));
}

/** M1: uebernommen, wenn fn betreten wurde oder das Register die Zeile selbst beendet hat (Kapazitaetsfehler). */
export function uebernommenAus(fnBetreten: boolean, erg: { fehler_code?: string | null } | null | undefined): boolean {
  return fnBetreten || KAPAZITAET_CODES.includes(String(erg?.fehler_code ?? ''));
}

/** Kontingent aus dem Einstellwert (Umgebung), sonst Standard 3; ungueltige Werte werden ignoriert. Debug: quelle. */
export function leseBlenderKontingent(env: Record<string, string | undefined> = process.env): { max: number; quelle: string } {
  const roh = env[BLENDER_AUFTRAEGE_OFFEN_ENV];
  const n = roh === undefined || roh.trim() === '' ? NaN : Number(roh);
  if (Number.isInteger(n) && n >= 1 && n <= 50) return { max: n, quelle: 'einstellung' };
  return { max: 3, quelle: 'standard' };
}

async function sammle(strom: AsyncIterable<unknown>, max: number): Promise<Buffer> {
  const teile: Buffer[] = []; let n = 0;
  for await (const c of strom) { const b = Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array); teile.push(b); n += b.length; if (n >= max) break; }
  return Buffer.concat(teile).subarray(0, max);
}

/** Dateiinfo fuer legeBlenderAuftragAn: transport_revision aus dem Index, bei .blend der Kopf (readStorageStream mit Bereich, nie die ganze Datei). Unlesbarer Kopf -> fehler (keine geratene Version). */
export function erzeugeLeseDateiInfo(db: BlenderDb, speicher: BlenderSpeicherLeser, kopfLeser: typeof leseBlenderDateiKopf = leseBlenderDateiKopf) {
  return async (project: string, pfad: string): Promise<{ revision: number | null; kopf: never | null; fehler?: { code: string; meldung: string } } | null> => {
    const r = await db.query("SELECT transport_revision, file_size, storage_key, storage_kind FROM asset_files WHERE project = $1 AND file_path = $2 AND deleted_at IS NULL AND storage_status = 'ready' AND prepared_upload_id IS NULL", [project, pfad]);
    const z = r.rows[0];
    if (!z) {
      // T11/C9: ohne Rechner, Workspace oder Daemon gehen nur Assets mit Bytes auf dem Share (storage_status ready). Gibt es die Datei im Index, aber nicht (fertig) auf dem Share, kommt eine klare Meldung statt datei_fehlt.
      // Der Index kennt keinen Rechnernamen, daher steht keiner in der Meldung (nie Pfade oder Schluessel).
      const s = (await db.query('SELECT storage_status FROM asset_files WHERE project = $1 AND file_path = $2 AND deleted_at IS NULL LIMIT 1', [project, pfad])).rows[0];
      if (!s) return null;
      if (String(s.storage_status) === 'legacy_local') return { revision: null, kopf: null, fehler: { code: 'datei_nur_lokal', meldung: 'Die Datei liegt nur auf einem Rechner und noch nicht auf dem Server. Blender arbeitet ohne Rechner nur mit Dateien auf dem Server; die Datei muss zuerst hochgeladen werden.' } };
      return { revision: null, kopf: null, fehler: { code: 'datei_nicht_bereit', meldung: 'Die Datei ist auf dem Server noch nicht fertig abgelegt (Aufnahme laeuft oder ist unterbrochen). Bitte spaeter erneut versuchen.' } };
    }
    const revision = z.transport_revision == null ? null : Number(z.transport_revision);
    if (!/\.blend$/i.test(pfad)) return { revision, kopf: null };
    const key = z.storage_key == null ? '' : String(z.storage_key);
    const art = z.storage_kind == null ? '' : String(z.storage_kind);
    if (!key || !art) return { revision, kopf: null, fehler: { code: 'speicher_fehlt', meldung: 'Fuer die Datei fehlt der Speicherzugriff.' } };
    const groesse = Number(z.file_size ?? 0);
    const quelle = {
      size: groesse,
      readRange: async (offset: number, length: number): Promise<Buffer> => {
        const strom = await speicher.readStorageStream({ bereich: 'projekt', ziel_ref: project, storage_kind: art, logischer_pfad: pfad }, key, offset, Math.min(length, KOPF_MAX_LESEN));
        return sammle(strom as unknown as AsyncIterable<unknown>, Math.min(length, KOPF_MAX_LESEN));
      },
    };
    let e;
    try { e = await kopfLeser(quelle); } catch { return { revision, kopf: null, fehler: { code: 'kopf_nicht_lesbar', meldung: 'Der Dateikopf der .blend war nicht lesbar.' } }; }
    return e.ok ? { revision, kopf: e.kopf as never } : { revision, kopf: null, fehler: { code: e.code, meldung: e.meldung } };
  };
}

export interface BlenderBetriebUeberschreiber {
  db?: BlenderDb; speicher?: BlenderSpeicherLeser;
  sende?: (project: string, senderId: string, text: string, empfaenger: string, identityId?: string | null) => Promise<unknown>;
  schalterAn?: (project: string) => Promise<boolean>;
  lage?: () => Promise<BlenderKnotenLage> | BlenderKnotenLage;
  log?: (t: string) => void;
  env?: Record<string, string | undefined>;
}

export function starteBlenderBetrieb(o: BlenderBetriebUeberschreiber = {}) {
  const db = o.db ?? (getPool() as unknown as BlenderDb);
  const speicher: BlenderSpeicherLeser = o.speicher ?? (new AssetSpeicher({ konfiguration: getAssetKonfiguration() }) as unknown as BlenderSpeicherLeser);
  const kapazitaet = new BlenderKapazitaet({ lage: o.lage ?? blenderLageAusProzess });
  const register = new BlenderLaufRegister(db, kapazitaet);
  const log = o.log ?? ((t: string) => console.log('[Synapse API] Blender:', t));
  const schalterAn = o.schalterAn ?? (async (project: string) => { const s = await leseProfilProduktSchalter('blender_bruecke', project); return s.aktiv === true && !s.letzter_fehler; });
  const start = erzeugeBlenderDienstStart({
    db, schalterAn, log,
    fuehreAus: async (a): Promise<BlenderStartErgebnis> => {
      let betreten = false;
      const reg = { fuehreAus: (id: string, art: Parameters<BlenderLaufRegister['fuehreAus']>[1], fn: Parameters<BlenderLaufRegister['fuehreAus']>[2], opt?: Parameters<BlenderLaufRegister['fuehreAus']>[3]) => register.fuehreAus(id, art, async (s) => { betreten = true; return fn(s); }, opt) };
      const erg = await fuehreBlenderDienstAus({ db, register: reg, speicher }, a);
      return { status: erg.status, fehler_code: erg.fehler_code, uebernommen: uebernommenAus(betreten, erg) };
    },
    melde: blenderMelde(o.sende ?? ((p, s, t, e, i) => sendeBlenderInbox(p, s, t, e, { db }, i))),
    accountsErzwungen, aktuellerAccount: () => aktuellerAccountZugang()?.accountId, bestandsAccount: BESTANDS_ACCOUNT_ID,
    leseDateiInfo: erzeugeLeseDateiInfo(db, speicher),
    kontingent: () => leseBlenderKontingent(o.env),
  });
  setzeBlenderAssetIntelAnbindung(start.anbindung as never);
  return {
    start, kapazitaet,
    /** Z2: NACH den Altlasten - zuerst die vom Neustart unterbrochenen Auftraege melden, dann wartende aufnehmen. Fehler werden geloggt, nie geworfen. */
    nachNeustart: async (unterbrochen: Parameters<typeof start.meldeUnterbrochene>[0]): Promise<void> => {
      try { await start.meldeUnterbrochene(unterbrochen); } catch (e) { log('Meldung der unterbrochenen Auftraege fehlgeschlagen: ' + (e instanceof Error ? e.name : 'Fehler')); }
      try { const r = await start.nimmAuf(); if (r.gestartet || r.abgelehnt) log('Aufnahme wartender Auftraege: ' + JSON.stringify(r)); } catch (e) { log('Aufnahme wartender Auftraege fehlgeschlagen: ' + (e instanceof Error ? e.name : 'Fehler')); }
    },
    beende: async (): Promise<void> => { setzeBlenderAssetIntelAnbindung(null); await start.ruhe(); },
  };
}
