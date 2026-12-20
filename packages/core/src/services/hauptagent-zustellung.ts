/**
 * P22-T6 (W2c): Zustellung von Nachrichten an den Hauptagenten im Runtime-Container ueber den Container-Daemon.
 * Bauplan thought 646243ed (freigegeben). User: kein Hook und nicht der lokale Weckweg. Der Daemon stellt die Nachricht selbst
 * zu (Wrapper -> Modell, Nachricht als Turn-Inhalt), mit Absender, Empfaenger, Inhalt, Weg und Message-ID, auch bei Heartbeat AUS.
 *
 * ABLAUF (Ausloeser: API-Prozess im Takt, nur bei Schalter hauptagent EIN):
 *   1 sammeln: neue Nachrichten je Weg ueber einen Wasserstand (beim ersten Lauf = hoechste vorhandene ID, keine Historie):
 *       inbox   specialist_inbox.to_identity_id = Main, unverarbeitet
 *       chat    chat_messages.recipient_identity_id = Main (DM)
 *       event   agent_events.target_identity_id = Main, ohne ACK der Identitaet
 *       channel Nachrichten in Channels mit Main-Mitgliedschaft, fremde Absender. Modus per Einstellung: 'alle' oder
 *               'erwaehnung' (nur @hauptagent). Die User-Antwort steht noch aus, Standard 'alle'.
 *     Jede Nachricht kommt genau einmal in den Ledger agent_zustellungen (UNIQUE identity+weg+message_id).
 *   2 zustellen: Job 'zustellen' (specialist_jobs, target_runtime) an den Container-Daemon. Er baut den Turn-Kopf und weckt den
 *     Wrapper. Ist der Agent beschaeftigt oder nicht verbunden: spaeter erneut (Backoff), KEIN Inbox-Rueckfall.
 *   3 quittieren nach erfolgreicher Zustellung: inbox processed, event ACK der Identitaet. chat/channel haben nur den Ledger.
 *   P22-T144: mit Schalter inbox_quittung traegt der Job zusaetzlich die Quittungs-ID q-<Ledger-ID> (zustellung.quittung),
 *     nach erfolgreicher Zustellung steht quittung_seit; der Agent quittiert per chat(quittieren) (inbox-quittung.ts).
 * Umschaltbar per Env: SYNAPSE_HAUPTAGENT_ZUSTELLUNG ein|aus, SYNAPSE_HAUPTAGENT_ZUSTELL_CHANNELS alle|erwaehnung.
 */
import { getPool } from '../db/client.js';
import { HAUPTAGENT_PROJEKT } from './virtuelle-projekte.js';
import { HAUPTAGENT_AGENT_ID } from './hauptagent-dienst.js';
import { enqueueDesktopKontoZustellung, enqueueSpecialistJob, waitForSpecialistJob, istDaemonStartidentitaetFehler, type SpecialistZielRuntime } from './specialist-queue.js';
import { leseMainLauf, werkzeugErgebnis } from './hauptagent-lauf.js';
import { schreibeZustellVerlauf } from './hauptagent-verlauf.js';
import { schliesseEinwurfAb } from './hauptagent-warteschlange.js';
import { inboxQuittungAktiv, quittungsId } from './inbox-quittung.js';
import { leseGebundeneCliSitzungen, type CliSitzung } from './cli-sitzungsregister.js';

export const ZUSTELL_WEGE = ['inbox', 'chat', 'channel', 'event'] as const;
export type ZustellWeg = typeof ZUSTELL_WEGE[number];
const MAX_VERSUCHE = 50;
/** P22-T367 (c): Wartezeit nach 'beschaeftigt' (fest, kein Fehlversuch) und Obergrenze nach Alter der Zustellung. */
export const BESCHAEFTIGT_WARTE_MS = 15_000;
/** A2 (ahorn): Backoff nach 'beschaeftigt' wachst mit dem Alter der Zustellung (Viertel des Alters) von 15 s bis hoechstens 5 min: ca. 300 statt 5760 Jobs in 24 h. */
export const BESCHAEFTIGT_WARTE_MAX_MS = 300_000;
export const BESCHAEFTIGT_MAX_ALTER_MS = 24 * 60 * 60 * 1000;

/**
 * P22-T367: Entscheidung nach einem gescheiterten Zustell-Versuch (Main und Identitaeten), rein und testbar.
 * (b) Der Job meldet daemon_auftrag_startidentitaet_falsch: Der PC-Daemon kann diese Identitaet nie bedienen (kein Wrapper, keine Mod-Inbox).
 *     Kein Retry: sofort 'fehler' mit klarem Grund pc_daemon_ohne_wrapper statt bis zu 50 Fehl-Jobs.
 * (c) 'beschaeftigt' ist kein Fehlversuch: versuche bleibt, fester Takt; erst nach BESCHAEFTIGT_MAX_ALTER_MS (Alter der Zustellung) 'fehler'
 *     (beschaeftigt_zu_lange). 'nicht_verbunden' und alles andere zaehlt unveraendert (Backoff, MAX_VERSUCHE).
 */
export function bewerteZustellFehler(a: { grund: string | null; meldung?: string | null; versuche: number; erstellt_am?: Date | string | null; jetzt?: number }):
  { grund: string; versuche: number; endgueltig: boolean; wartet_ms: number } {
  const grund = String(a.grund ?? 'fehler');
  const meldung = String(a.meldung ?? '');
  if (istDaemonStartidentitaetFehler(meldung, grund)) {
    return { grund: 'pc_daemon_ohne_wrapper', versuche: a.versuche + 1, endgueltig: true, wartet_ms: 0 };
  }
  if (grund === 'beschaeftigt') {
    const seit = a.erstellt_am ? new Date(a.erstellt_am).getTime() : NaN;
    if (Number.isFinite(seit) && (a.jetzt ?? Date.now()) - seit > BESCHAEFTIGT_MAX_ALTER_MS) {
      return { grund: 'beschaeftigt_zu_lange', versuche: a.versuche + 1, endgueltig: true, wartet_ms: 0 };
    }
    const alter = Number.isFinite(seit) ? Math.max(0, (a.jetzt ?? Date.now()) - seit) : 0;
    return { grund, versuche: a.versuche, endgueltig: false,
      wartet_ms: Math.min(BESCHAEFTIGT_WARTE_MAX_MS, Math.max(BESCHAEFTIGT_WARTE_MS, Math.floor(alter / 4))) };
  }
  const versuche = a.versuche + 1;
  return { grund, versuche, endgueltig: versuche >= MAX_VERSUCHE, wartet_ms: Math.min(60_000, 2_000 * 2 ** Math.min(versuche, 5)) };
}
/** P22-T151: Nachfrage, ob eine von der Mod angenommene Nachricht inzwischen gestartet ist (kein Versuch). */
const UEBERGEBEN_NACHFRAGE_MS = 15_000;
const JE_WEG = 50;

/**
 * P22-T328 (Befund koordinator-opus/nsl-leitbridge 09.11., inbox:2046-2048): Der Daemon wartet im Job 'zustellen' 30 s auf die
 * Antwort von wake (= ganzer Turn). Dauert der Turn laenger, meldet der Job 'Timeout waiting for response to "wake"', obwohl die
 * CLI die Nachricht schon hat (Verlaufszeile 'ein' mit 'ID: inbox:<n>'). Der Ledger zaehlte das als Fehlversuch und stellte nach dem
 * Turn ein ZWEITES Mal zu. Schalter zustellung_verlauf_beleg (Produkt, je Projekt/global, Std AUS, nur ausdruecklich): vor jeder
 * Wiederholung (versuche > 0) wird der Verlauf der Identitaet seit Ledger-Anlage geprueft; steht die Nachricht dort schon, wird sie
 * ohne zweite Zustellung als zugestellt gebucht (letzter_grund im_verlauf_belegt). Debug: ZustellErgebnis.verlauf_belegt.
 */
export const ZUSTELLUNG_VERLAUF_BELEG_FUNKTION = 'zustellung_verlauf_beleg' as const;

/** Rein, testbar: Kennzeile der Zustellung im Turn-Text ('ID: inbox:2046'); null = Weg ohne Kennung (event) bzw. ungueltige ID. */
export function zustellKennung(z: { weg: string; message_id: unknown }): string | null {
  const id = String(z.message_id ?? '');
  return (z.weg === 'inbox' || z.weg === 'chat' || z.weg === 'channel') && /^[0-9]+$/.test(id) ? 'ID: ' + z.weg + ':' + id : null;
}

async function verlaufBelegAktiv(project: string): Promise<boolean> {
  try {
    const { leseProfilProduktSchalter } = await import('./agent-profil-schalter.js');
    return (await leseProfilProduktSchalter(ZUSTELLUNG_VERLAUF_BELEG_FUNKTION, project)).aktiv;
  } catch { return false; }
}

/** Steht die Nachricht seit Ledger-Anlage schon als eingehende Verlaufszeile der Identitaet? Zeilenende verhindert Praefix-Treffer. Wirft nie. */
async function stehtImVerlauf(identityId: string, z: { weg: string; message_id: unknown }, seit: Date | string): Promise<boolean> {
  const k = zustellKennung(z);
  if (!k) return false;
  try {
    const r = await getPool().query(
      `SELECT 1 FROM hauptagent_verlauf WHERE identity_id=$1 AND richtung='ein' AND erstellt_am >= $2::timestamptz AND position($3 in text) > 0 LIMIT 1`,
      [identityId, seit, k + '\n']);
    return r.rows.length > 0;
  } catch (err) {
    console.error('[zustellung-verlauf-beleg] Verlauf nicht lesbar:', (err as Error)?.message ?? err);
    return false;
  }
}

export interface ZustellOptionen {
  aktiv: boolean;
  channel_modus: 'alle' | 'erwaehnung';
  nur_adressiert?: boolean;
  turn_warte_ms: number;
  inbox_fifo?: boolean;
  inbox_neustart_alter_sekunden?: number;
  laufgebunden?: boolean;
}

export function leseZustellOptionen(env: NodeJS.ProcessEnv = process.env): ZustellOptionen {
  const ms = Number(env.SYNAPSE_HAUPTAGENT_TURN_MS);
  return {
    aktiv: env.SYNAPSE_HAUPTAGENT_ZUSTELLUNG !== 'aus',
    channel_modus: env.SYNAPSE_HAUPTAGENT_ZUSTELL_CHANNELS === 'erwaehnung' ? 'erwaehnung' : 'alle',
    turn_warte_ms: Number.isFinite(ms) && ms >= 5_000 ? Math.min(ms, 60 * 60_000) : 10 * 60_000,
  };
}

/** Felder einer Zustellung (args.zustellung des Jobs, gespeichert im Ledger). */
export interface Zustellung {
  message_id: number;
  weg: ZustellWeg;
  channel?: string | null;
  event_typ?: string | null;
  prioritaet?: string | null;
  absender: { agent_id: string; identity_id: string | null; rolle: string | null; project: string | null };
  empfaenger: { identity_id: string; agent_id: string };
  inhalt: string;
  gesendet_am: string | null;
}

interface Roh {
  id: number; agent_id: string; identity_id: string | null; rolle: string | null; project: string | null;
  inhalt: string; gesendet: Date | null; channel?: string | null; event_typ?: string | null; prioritaet?: string | null;
}

function erwaehnungsMuster(agentId: string): string {
  const name = agentId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `(^|[^[:alnum:]_.@-])@${name}(?![[:alnum:]_@-]|\\.[[:alnum:]_@-])`;
}

export interface VersandZustellstatus {
  empfaenger: string;
  zugestellt: boolean;
  weg: 'cc_send' | 'mod' | 'inbox';
  grund: string | null;
  folge_id?: string;
  position?: number;
  bestaetigt_am?: string;
  zustellphase?: 'gespeichert' | 'zustellung_laeuft' | 'bestaetigt' | 'fehlgeschlagen';
  hinweis?: string;
}

interface VersandZeile {
  agent_id: string; inhalt: string; status: string | null; letzter_grund: string | null;
  identity_id: string | null; cc_send: boolean; job_ergebnis: Record<string, unknown> | null; job_fehler: string | null;
  folge_id: string | null; folgen_index: number | null; zugestellt_am: Date | null;
}

const UNBESTAETIGT = new Set(['uebergeben_wartet','daemon_neugestartet','daemon_nicht_mehr_aktiv']);
const KURZE_GRUENDE = new Set(['socket_fehlt','cc_send_fehlgeschlagen','nicht_verbunden','beschaeftigt',
  'uebergeben_wartet','daemon_neugestartet','daemon_nicht_mehr_aktiv','daemon_nicht_erreichbar','zeitlimit',
  'pc_daemon_ohne_wrapper','im_verlauf_belegt','sitzung_unbestaetigt','native_sitzung_fehlt','zustelljob_wartet','fehler']);

function versandStatus(z: VersandZeile, daemonAktiv?: boolean): VersandZustellstatus {
  if (z.folge_id && z.folgen_index !== null) {
    const zugestellt = z.status === 'zugestellt';
    return { empfaenger: z.agent_id, zugestellt, weg: 'cc_send', grund: zugestellt ? null : z.letzter_grund ?? 'folge_ausstehend',
      folge_id: z.folge_id, position: z.folgen_index,
      ...(zugestellt && z.zugestellt_am ? { bestaetigt_am: z.zugestellt_am.toISOString() } : {}) };
  }
  const job = werkzeugErgebnis(z.job_ergebnis) ?? {};
  const code = z.letzter_grund?.split(/[ :(]/, 1)[0] || z.job_fehler || null;
  const wartet = (z.status === null || z.status === 'pending') && job.zugestellt !== true;
  if (wartet && (daemonAktiv === false || code === 'daemon_offline')) {
    return { empfaenger: z.agent_id, zugestellt: false, weg: 'cc_send',
      grund: daemonAktiv === true ? 'ausstehend' : 'daemon_offline' };
  }
  const weg = job.weg === 'cc_send' || job.weg === 'mod' || job.weg === 'inbox' ? job.weg
    : code === 'cc_send' || code === 'sitzung_unbestaetigt' || code === 'native_sitzung_fehlt' ||
      (z.cc_send && z.status !== 'zugestellt') || (daemonAktiv === true && wartet) ? 'cc_send' : 'inbox';
  const uebergeben = z.status === 'zugestellt' || job.zugestellt === true;
  const legacyCc = uebergeben && weg === 'cc_send' && job.zustell_beleg !== 'pty' && code !== 'im_verlauf_belegt';
  const zugestellt = uebergeben && !UNBESTAETIGT.has(code ?? '') && !legacyCc;
  const detail = typeof job.grund === 'string' && KURZE_GRUENDE.has(job.grund) ? job.grund : code;
  const grund = legacyCc ? 'sitzung_unbestaetigt' : detail && KURZE_GRUENDE.has(detail) ? detail
    : zugestellt ? null : z.status === 'fehler' ? 'fehler' : 'ausstehend';
  return { empfaenger: z.agent_id, zugestellt, weg, grund };
}

/** Momentaufnahme für die gerade gesendete Nachricht; keine zweite Zustellung. */
export async function leseVersandZustellungen(
  project: string, weg: 'chat' | 'channel', messageId: number, absenderIdentityId?: string,
): Promise<VersandZustellstatus[]> {
  const laufgebunden = weg === 'channel'
    && (await (await import('./agent-startort-zustellung.js')).leseStartOrtZustellWerte()).laufgebunden === true;
  const quelle = weg === 'chat'
    ? `SELECT m.id,m.content AS inhalt,
         COALESCE(i.agent_id,m.recipient_id) AS agent_id,i.id AS identity_id,i.startrezept
       FROM chat_messages m LEFT JOIN agent_identitaeten i ON i.id=m.recipient_identity_id
       WHERE m.project=$1 AND m.id=$2 AND (m.recipient_id IS NOT NULL OR m.recipient_identity_id IS NOT NULL)
         AND ($3::text IS NULL OR m.sender_identity_id=$3)`
    : `SELECT m.id,m.content AS inhalt,i.agent_id,i.id AS identity_id,i.startrezept
       FROM specialist_channel_messages m JOIN specialist_channels c ON c.id=m.channel_id
       JOIN agent_identitaet_channel_mitglieder k ON k.channel_id=m.channel_id
       JOIN agent_identitaeten i ON i.id=k.identity_id
       WHERE c.project=$1 AND m.id=$2 AND m.created_at>=k.joined_at AND i.status='aktiv'
         AND m.sender_identity_id IS DISTINCT FROM i.id AND ($3::text IS NULL OR m.sender_identity_id=$3)`;
  try {
    const r = await getPool().query<VersandZeile>(
      `SELECT q.agent_id,q.identity_id,q.inhalt,z.status,z.letzter_grund,j.result AS job_ergebnis,j.error AS job_fehler,
         CASE WHEN z.zustellung ? 'folgen_index' THEN z.job_id END AS folge_id,
         (z.zustellung->>'folgen_index')::int AS folgen_index,z.zugestellt_am,
         COALESCE((q.startrezept->'cc_send'->>'am')::timestamptz > NOW() - interval '24 hours',false) AS cc_send
       FROM (${quelle}) q
       LEFT JOIN agent_zustellungen z ON z.identity_id=q.identity_id AND z.weg=$4 AND z.message_id=q.id
       LEFT JOIN specialist_jobs j ON j.id=CASE
         WHEN z.job_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN z.job_id::uuid
       END ORDER BY q.agent_id`,
      [project, messageId, absenderIdentityId ?? null, weg],
    );
    const empfaenger: VersandZeile[] = r.rows.filter((z: VersandZeile) => weg === 'chat' ||
      new RegExp(erwaehnungsMuster(z.agent_id).replaceAll('[:alnum:]', '\\p{L}\\p{N}'), 'iu').test(z.inhalt));
    const offeneIdentitaeten = empfaenger.flatMap(z =>
      z.identity_id && !z.folge_id && (z.status === null || z.status === 'pending') ? [z.identity_id] : []);
    const native = offeneIdentitaeten.length ? await leseGebundeneCliSitzungen(offeneIdentitaeten) : [];
    const daemonAktiv = new Map(native.map(z => [z.identity_id, z.aktiv]));
    return empfaenger.map(z => {
      const status = versandStatus(z, z.identity_id ? daemonAktiv.get(z.identity_id) : undefined);
      if (!laufgebunden) return status;
      if (status.zugestellt) return { ...status, zustellphase: 'bestaetigt' };
      if (z.status === 'fehler') return { ...status, zustellphase: 'fehlgeschlagen' };
      return { ...status, zustellphase: z.letzter_grund === 'zustelljob_wartet' ? 'zustellung_laeuft' : 'gespeichert',
        hinweis: 'Channel-Nachricht gespeichert. Bestätigung über channel(get) abrufen.' };
    });
  } catch {
    // Die Arbeit ist bereits gespeichert. Eine fehlende Statusabfrage darf niemanden zum Doppelsenden verleiten.
    return [];
  }
}

// Meldungen an die Identität, die in der externen Claude-Sitzung einen Turn auslösen dürfen.
const MOD_INBOX_EVENT_TYPEN = ['SHELL_JOB_DONE', 'WORK_STOP', 'CRITICAL_REVIEW', 'PLAN_READY', 'PLAN_WAITING'] as const;

const ABFRAGEN: Record<ZustellWeg, { max: string; neu: (modus: ZustellOptionen['channel_modus'], adressiert: boolean, laufgebunden?: boolean) => string }> = {
  inbox: {
    max: 'SELECT COALESCE(MAX(id),0)::bigint AS m FROM specialist_inbox WHERE to_identity_id=$1',
    neu: () => `SELECT i.id, i.from_agent AS agent_id, i.from_identity_id AS identity_id, s.rolle, i.project, i.content AS inhalt,
        i.created_at AS gesendet FROM specialist_inbox i LEFT JOIN agent_identitaeten s ON s.id=i.from_identity_id
       WHERE i.to_identity_id=$1 AND i.id>$2 AND i.processed=false ORDER BY i.id LIMIT ${JE_WEG}`,
  },
  chat: {
    max: 'SELECT COALESCE(MAX(id),0)::bigint AS m FROM chat_messages WHERE recipient_identity_id=$1',
    neu: (_modus, _adressiert, laufgebunden) => `SELECT c.id, c.sender_id AS agent_id, c.sender_identity_id AS identity_id, s.rolle, c.project, c.content AS inhalt,
        c.timestamp AS gesendet FROM chat_messages c LEFT JOIN agent_identitaeten s ON s.id=c.sender_identity_id
       WHERE c.recipient_identity_id=$1 AND c.id>$2 AND c.timestamp >= NOW() - interval '${CHAT_CHANNEL_MAX_ALTER}'
       ${laufgebunden ? `AND c.timestamp >= $3::timestamptz AND NOT EXISTS (SELECT 1 FROM agent_zustellungen z
         WHERE z.identity_id=$1 AND z.weg='chat' AND z.message_id=c.id)` : ''}
       ORDER BY c.id LIMIT ${JE_WEG}`,
  },
  event: {
    max: 'SELECT COALESCE(MAX(id),0)::bigint AS m FROM agent_events WHERE target_identity_id=$1',
    neu: (_modus, adressiert) => `SELECT e.id, e.source_id AS agent_id, e.source_identity_id AS identity_id, s.rolle, e.project,
        COALESCE(e.payload::text,'') AS inhalt, e.created_at AS gesendet, e.event_type AS event_typ, e.priority AS prioritaet
       FROM agent_events e LEFT JOIN agent_identitaeten s ON s.id=e.source_identity_id
       WHERE e.target_identity_id=$1 AND e.id>$2
         ${adressiert ? "AND e.event_type=ANY($3::text[])" : ''}
         AND NOT EXISTS (SELECT 1 FROM agent_identitaet_event_acks a WHERE a.event_id=e.id AND a.identity_id=$1)
       ORDER BY e.id LIMIT ${JE_WEG}`,
  },
  // P22-T223: nur Nachrichten ab dem Beitritt (k.joined_at). Der Wasserstand gilt ueber alle Channels der Identitaet; ohne
  // diese Grenze holte ein (Neu-)Beitritt alles ab dem alten Stand nach. Aeltere liest der Agent selbst (channel feed).
  channel: {
    max: `SELECT COALESCE(MAX(m.id),0)::bigint AS m FROM specialist_channel_messages m
            JOIN agent_identitaet_channel_mitglieder k ON k.channel_id=m.channel_id AND k.identity_id=$1
           WHERE m.created_at >= k.joined_at`,
    neu: (modus, adressiert, laufgebunden) => `SELECT m.id, m.sender AS agent_id, m.sender_identity_id AS identity_id, s.rolle, c.project, m.content AS inhalt,
        m.created_at AS gesendet, c.name AS channel
       FROM specialist_channel_messages m JOIN specialist_channels c ON c.id=m.channel_id
       JOIN agent_identitaet_channel_mitglieder k ON k.channel_id=m.channel_id AND k.identity_id=$1
       LEFT JOIN agent_identitaeten s ON s.id=m.sender_identity_id
       WHERE m.id>$2 AND m.created_at >= k.joined_at AND m.created_at >= NOW() - interval '${CHAT_CHANNEL_MAX_ALTER}' AND m.sender_identity_id IS DISTINCT FROM $1
         ${adressiert ? 'AND m.content ~* $3' : modus === 'erwaehnung' ? `AND m.content ILIKE '%@${HAUPTAGENT_AGENT_ID}%'` : ''}
       ${laufgebunden ? `AND m.created_at >= $4::timestamptz AND NOT EXISTS (SELECT 1 FROM agent_zustellungen z
         WHERE z.identity_id=$1 AND z.weg='channel' AND z.message_id=m.id)` : ''}
       ORDER BY m.id LIMIT ${JE_WEG}`,
  },
};

/** Hoechstalter fuer nachgeholte chat/channel-Zustellungen (Fix Nachrichtenflut 14.12.2026). Fester SQL-Ausdruck, keine Eingabe. */
export const CHAT_CHANNEL_MAX_ALTER = '24 hours';

/**
 * P22-T113 Abnahme R4: verlustfreie Erstuebernahme fuer Nicht-Main-Identitaeten. inbox (unverarbeitet) und event (ohne ACK)
 * beginnen VOR der aeltesten offenen Nachricht, damit bereits wartende zuerst zugestellt werden; chat/channel bleiben beim
 * kontrollierten Schnitt (hoechste vorhandene ID, keine Historie), weil sie keinen Erledigt-Stand haben.
 */
const VERLUSTFREI_START: Partial<Record<ZustellWeg, string>> = {
  inbox: `SELECT COALESCE((SELECT MIN(id)-1 FROM specialist_inbox WHERE to_identity_id=$1 AND processed=false),
            (SELECT COALESCE(MAX(id),0) FROM specialist_inbox WHERE to_identity_id=$1))::bigint AS m`,
  event: `SELECT COALESCE((SELECT MIN(e.id)-1 FROM agent_events e WHERE e.target_identity_id=$1
              AND NOT EXISTS (SELECT 1 FROM agent_identitaet_event_acks a WHERE a.event_id=e.id AND a.identity_id=$1)),
            (SELECT COALESCE(MAX(id),0) FROM agent_events WHERE target_identity_id=$1))::bigint AS m`,
};

async function wasserstand(identityId: string, weg: ZustellWeg, verlustfrei = false): Promise<number> {
  const w = await getPool().query<{ bis_id: string }>('SELECT bis_id FROM agent_zustell_wasserstaende WHERE identity_id=$1 AND weg=$2', [identityId, weg]);
  if (w.rows[0]) return Number(w.rows[0].bis_id);
  const start = verlustfrei ? VERLUSTFREI_START[weg] : undefined;
  const m = Number((await getPool().query<{ m: string }>(start ?? ABFRAGEN[weg].max, [identityId])).rows[0]?.m ?? 0);
  await getPool().query(
    'INSERT INTO agent_zustell_wasserstaende(identity_id,weg,bis_id) VALUES($1,$2,$3) ON CONFLICT (identity_id,weg) DO NOTHING', [identityId, weg, m]);
  return Number((await getPool().query<{ bis_id: string }>('SELECT bis_id FROM agent_zustell_wasserstaende WHERE identity_id=$1 AND weg=$2', [identityId, weg])).rows[0].bis_id);
}

/**
 * P22-T223: offene Channel-Zustellungen, deren Nachricht vor dem Beitritt liegt bzw. deren Mitgliedschaft fehlt, nicht mehr
 * zustellen (status 'fehler', letzter_grund 'vor_beitritt'; nichts geloescht). Raeumt den Altbestand vor dem Fix ab.
 */
export async function raeumeChannelVorBeitritt(identityId: string): Promise<number> {
  const r = await getPool().query(
    `UPDATE agent_zustellungen z SET status='fehler', letzter_grund='vor_beitritt'
      WHERE z.identity_id=$1 AND z.weg='channel' AND z.status='pending'
        AND NOT EXISTS (SELECT 1 FROM specialist_channel_messages m
          JOIN agent_identitaet_channel_mitglieder k ON k.channel_id=m.channel_id AND k.identity_id=$1
         WHERE m.id=z.message_id AND m.created_at >= k.joined_at)`, [identityId]);
  return r.rowCount ?? 0;
}

/**
 * Fix Nachrichtenflut (User-Befund 14.12.2026, koordinator-test-t107): chat/channel haben keinen Erledigt-Stand. Ein wochenlang
 * ungenutzter Wasserstand (Agent lief als API-Lauf ohne diese Zustellung) holte beim naechsten Container-Start 524 Channel-Nachrichten
 * seit dem 9.11. einzeln nach. Offene chat/channel-Zustellungen aelter als CHAT_CHANNEL_MAX_ALTER werden nicht mehr zugestellt
 * (status 'fehler', letzter_grund 'zu_alt'; nichts geloescht). Aeltere liest der Agent selbst (channel feed / chat get).
 */
export async function raeumeChatChannelZuAlt(identityId: string): Promise<number> {
  const r = await getPool().query(
    `UPDATE agent_zustellungen SET status='fehler', letzter_grund='zu_alt'
      WHERE identity_id=$1 AND weg IN ('channel','chat') AND status='pending'
        AND COALESCE((zustellung->>'gesendet_am')::timestamptz, erstellt_am) < NOW() - interval '${CHAT_CHANNEL_MAX_ALTER}'`, [identityId]);
  return r.rowCount ?? 0;
}

/** Neue Nachrichten an die Identitaet in den Ledger uebernehmen. Rueckgabe: neu aufgenommene Zustellungen. */
export async function sammleZustellungen(identityId: string, opt: ZustellOptionen = leseZustellOptionen(), empfaengerAgentId: string = HAUPTAGENT_AGENT_ID, verlustfrei = false): Promise<number> {
  let neu = 0;
  await raeumeChannelVorBeitritt(identityId);
  await raeumeChatChannelZuAlt(identityId);
  const lauf = opt.laufgebunden ? (await getPool().query<{ seit: Date }>(
    "SELECT erstellt_am AS seit FROM agent_identitaet_laeufe WHERE identity_id=$1 AND status='aktiv' ORDER BY erstellt_am DESC LIMIT 1",
    [identityId])).rows[0] : null;
  for (const weg of ZUSTELL_WEGE) {
    const laufgebunden = opt.laufgebunden === true && (weg === 'chat' || weg === 'channel');
    if (laufgebunden && !lauf) continue;
    // Eine PG-Sequenz-ID kann vor einer kleineren, noch uncommitteten ID sichtbar sein.
    // Im aktiven Container-Lauf zählen die Mitgliedschaft und das Ledger, kein Vorwärtssprung der ID.
    const bis = laufgebunden ? 0 : await wasserstand(identityId, weg, verlustfrei);
    const adressiert = opt.nur_adressiert === true || (laufgebunden && weg === 'channel');
    const params: Array<string | number | readonly string[] | Date> = [identityId, bis];
    if (adressiert && weg === 'channel') params.push(erwaehnungsMuster(empfaengerAgentId));
    if (adressiert && weg === 'event') params.push(MOD_INBOX_EVENT_TYPEN);
    if (laufgebunden && lauf) params.push(lauf.seit);
    const r = await getPool().query<Roh>(ABFRAGEN[weg].neu(opt.channel_modus, adressiert, laufgebunden), params);
    if (!r.rows.length && weg !== 'channel') continue;
    for (const z of r.rows) {
      const zustellung: Zustellung = {
        message_id: Number(z.id), weg,
        ...(z.channel ? { channel: z.channel } : {}), ...(z.event_typ ? { event_typ: z.event_typ } : {}),
        ...(z.prioritaet ? { prioritaet: z.prioritaet } : {}),
        absender: { agent_id: z.agent_id, identity_id: z.identity_id, rolle: z.rolle, project: z.project },
        empfaenger: { identity_id: identityId, agent_id: empfaengerAgentId },
        inhalt: z.inhalt, gesendet_am: z.gesendet ? new Date(z.gesendet).toISOString() : null,
      };
      const ins = await getPool().query(
        `INSERT INTO agent_zustellungen(identity_id,weg,message_id,zustellung) VALUES($1,$2,$3,$4::jsonb)
         ON CONFLICT (identity_id,weg,message_id) DO NOTHING`, [identityId, weg, z.id, JSON.stringify(zustellung)]);
      neu += ins.rowCount ?? 0;
    }
    if (laufgebunden) continue;
    // Wasserstand: bis zur hoechsten gesehenen ID. Bei Channel im Modus 'erwaehnung' auch ueber nicht erwaehnende hinweg.
    const hoechste = weg === 'channel'
      ? Number((await getPool().query<{ m: string }>(ABFRAGEN.channel.max, [identityId])).rows[0]?.m ?? bis)
      : Number(r.rows[r.rows.length - 1].id);
    if (weg === 'channel' && r.rows.length === JE_WEG) {
      // Mehr als eine Seite: nur bis zur letzten gelieferten, damit nichts uebersprungen wird.
      await getPool().query('UPDATE agent_zustell_wasserstaende SET bis_id=$3, aktualisiert_am=NOW() WHERE identity_id=$1 AND weg=$2 AND bis_id<$3',
        [identityId, weg, Number(r.rows[r.rows.length - 1].id)]);
    } else if (hoechste > bis) {
      await getPool().query('UPDATE agent_zustell_wasserstaende SET bis_id=$3, aktualisiert_am=NOW() WHERE identity_id=$1 AND weg=$2 AND bis_id<$3',
        [identityId, weg, hoechste]);
    }
  }
  return neu;
}

async function quittiere(identityId: string, z: Zustellung): Promise<void> {
  if (z.weg === 'inbox') {
    await getPool().query('UPDATE specialist_inbox SET processed=true WHERE id=$1 AND to_identity_id=$2', [z.message_id, identityId]);
  } else if (z.weg === 'event') {
    await getPool().query(
      `INSERT INTO agent_identitaet_event_acks(event_id,agent_id,identity_id,actor_identity_id,acked_at,reaction)
       VALUES($1,$2,$3,NULL,NOW(),'zugestellt (Container-Daemon)') ON CONFLICT (event_id,identity_id) DO NOTHING`,
      [z.message_id, HAUPTAGENT_AGENT_ID, identityId]);
  }
}

/**
 * unklar (P22-T144): Job eines abgeloesten Daemons, Uebergabe unbekannt -> mit Quittung als zugestellt gebucht (nur Erinnerung).
 * wartet (P22-T151): von der Mod angenommen, Turnstart steht aus (kein Versuch gezaehlt).
 */
export interface ZustellErgebnis {
  inbox_veraltet?: number; gesammelt: number; zugestellt: number; verschoben: number; fehler: number; unklar?: number; wartet?: number;
  /** P22-T328: Wiederholung uebersprungen, weil die Nachricht schon im Verlauf stand (Schalter zustellung_verlauf_beleg). */
  verlauf_belegt?: number;
  zustelljob_wartet?: number;
  inbox_bereits_gelesen?: number }

/**
 * Ein Takt: sammeln und faellige Zustellungen nacheinander an den Container-Daemon geben. Laeuft der Wrapper nicht,
 * bleibt alles pending (der Main wird hier nicht gestartet; das tut der Erstkontakt).
 */
export async function fuehreZustellungAus(o: {
  identity_id: string; runtime: SpecialistZielRuntime; optionen?: ZustellOptionen; max?: number;
}): Promise<ZustellErgebnis> {
  const opt = o.optionen ?? leseZustellOptionen();
  const erg: ZustellErgebnis = { gesammelt: 0, zugestellt: 0, verschoben: 0, fehler: 0 };
  if (!opt.aktiv) return erg;
  erg.gesammelt = await sammleZustellungen(o.identity_id, opt);
  // P22-T71: nur ein Wrapper auf der zugewiesenen Runtime bekommt Zustellungen (dorthin geht der Job).
  if ((await leseMainLauf(o.identity_id, o.runtime)).zustand !== 'laeuft') return erg;
  // P22-T144: Quittungs-ID je Zustellung (Schalter inbox_quittung).
  const mitQuittung = await inboxQuittungAktiv(HAUPTAGENT_PROJEKT);
  const faellig = await getPool().query<{ id: string; zustellung: Zustellung; versuche: number; erstellt_am: Date }>(
    `SELECT id, zustellung, versuche, erstellt_am FROM agent_zustellungen WHERE identity_id=$1 AND status='pending' AND naechster_versuch<=NOW()
      ORDER BY erstellt_am, id LIMIT $2`, [o.identity_id, Math.max(1, Math.min(20, o.max ?? 5))]);
  for (const z of faellig.rows) {
    let grund: string | null = null;
    let jobId: string | null = null;
    let jobMeldung: string | null = null; // P22-T367: Fehlertext des Jobs (z. B. daemon_auftrag_startidentitaet_falsch)
    try {
      const job = await enqueueSpecialistJob({ project: HAUPTAGENT_PROJEKT, action: 'zustellen',
        args: { name: HAUPTAGENT_AGENT_ID, identity_id: o.identity_id, target_runtime: o.runtime,
          zustellung: mitQuittung ? { ...z.zustellung, quittung: quittungsId(z.id) } : z.zustellung } });
      jobId = job.id;
      const r = await waitForSpecialistJob(job.id, opt.turn_warte_ms);
      const e = werkzeugErgebnis(r.result) ?? {};
      // Der Daemon meldet den Fehler als error 'specialist_exception' + message (Befund 45c236de); beide Felder lesen.
      jobMeldung = [r.error, r.message].filter((t): t is string => typeof t === 'string' && t !== '').join(' ') || null;
      if (r.status === 'done' && e.zugestellt === true) {
        await getPool().query("UPDATE agent_zustellungen SET status='zugestellt', zugestellt_am=NOW(), job_id=$2, letzter_grund=NULL, quittung_seit=CASE WHEN $3 THEN NOW() ELSE quittung_seit END WHERE id=$1", [z.id, jobId, mitQuittung]);
        await quittiere(o.identity_id, z.zustellung);
        // P22-T73: Einwurf aus dem Web-UI-Chat -> Antwort in die wartende Antwortzeile der User-Nachricht (wirft nie).
        const einwurf = z.zustellung.weg === 'inbox'
          && await schliesseEinwurfAb(o.identity_id, z.zustellung.message_id, { response: e.response, tokens: e.tokens as { input?: unknown; output?: unknown } | null });
        // P22-T63 A2: Nachricht + Antwort des Main in den Verlauf (Schalter verlauf_alle_richtungen; wirft nie).
        if (!einwurf) await schreibeZustellVerlauf(o.identity_id, z.id, z.zustellung, { response: e.response, tokens: e.tokens as { input?: unknown; output?: unknown } | null });
        erg.zugestellt++;
        continue;
      }
      grund = typeof e.grund === 'string' ? e.grund : r.status === 'done' ? 'unbekannt' : (r.error === 'expired' ? 'runtime_daemon_nicht_erreichbar' : r.status);
    } catch (err) {
      grund = (err as Error).message ?? 'fehler';
    }
    // P22-T367 (b)/(c): siehe bewerteZustellFehler (PC-Daemon ohne Wrapper = sofort fehler; beschaeftigt zaehlt nicht gegen MAX_VERSUCHE).
    const f = bewerteZustellFehler({ grund, meldung: jobMeldung, versuche: z.versuche, erstellt_am: z.erstellt_am });
    grund = f.grund;
    const versuche = f.versuche;
    const endgueltig = f.endgueltig;
    await getPool().query(
      `UPDATE agent_zustellungen SET versuche=$2, letzter_grund=$3, job_id=$4, status=$5,
         naechster_versuch=NOW() + ($6::integer * interval '1 millisecond') WHERE id=$1`,
      [z.id, versuche, String(grund).slice(0, 200), jobId, endgueltig ? 'fehler' : 'pending', f.wartet_ms]);
    if (endgueltig) erg.fehler++; else erg.verschoben++;
    // Beschaeftigt: die uebrigen warten auf den naechsten Takt (Reihenfolge bleibt).
    if (grund === 'beschaeftigt' || grund === 'nicht_verbunden') break;
  }
  return erg;
}

/**
 * P22-T113 Stufe 2: Zustellung an EINE beliebige Identitaet (Koordinator, Spezialist, Subagent) ueber den Daemon ihres
 * Startorts: Container-Daemon (target_runtime) oder PC-Daemon (target_hostname). Gleicher Ledger, Wasserstand und dieselbe
 * Quittung wie beim Main; ohne Main-Sonderwege (Web-UI-Einwurf, Main-Verlauf). Der Job 'zustellen' wird von jedem Daemon
 * ausgefuehrt (specialist-job-worker). Aufrufer: agent-startort-zustellung.ts (Schalter agent_start_ort).
 */
type IdentitaetsZustellauftrag = {
  identity_id: string; project: string; agent_id: string;
  ziel: { target_runtime: SpecialistZielRuntime } | { target_hostname: string };
  optionen?: ZustellOptionen; max?: number;
  cc_send_pid?: number;
};

const identitaetsZustellungLaeuft = new Set<string>();

export async function fuehreIdentitaetsZustellungAus(o: IdentitaetsZustellauftrag): Promise<ZustellErgebnis> {
  const leer = { gesammelt: 0, zugestellt: 0, verschoben: 0, fehler: 0 };
  if (identitaetsZustellungLaeuft.has(o.identity_id)) return leer;
  identitaetsZustellungLaeuft.add(o.identity_id);
  try {
    if (o.optionen?.laufgebunden && 'target_runtime' in o.ziel) return await stelleIdentitaetZu(o);
    const [native] = await leseGebundeneCliSitzungen(o.identity_id);
    if (!native) return await stelleIdentitaetZu(o);
    if (!native.aktiv) return leer;
    const { sitzungs_id, pid, boot, prozess_start } = native;
    return await stelleIdentitaetZu({ ...o, ziel: { target_hostname: native.host }, cc_send_pid: undefined },
      { sitzungs_id, pid, boot, prozess_start });
  } finally {
    identitaetsZustellungLaeuft.delete(o.identity_id);
  }
}

async function stelleIdentitaetZu(o: IdentitaetsZustellauftrag, native?: CliSitzung): Promise<ZustellErgebnis> {
  const opt = o.optionen ?? leseZustellOptionen();
  const erg: ZustellErgebnis = { gesammelt: 0, zugestellt: 0, verschoben: 0, fehler: 0 };
  if (opt.inbox_neustart_alter_sekunden !== undefined) {
    const { bereiteInboxNachNeustartVor } = await import('./inbox.js');
    const anzahl = await bereiteInboxNachNeustartVor(o.identity_id, o.agent_id, o.project, opt.inbox_neustart_alter_sekunden);
    if (anzahl) erg.inbox_veraltet = anzahl;
  }
  erg.gesammelt = await sammleZustellungen(o.identity_id, opt, o.agent_id, true);
  if (opt.laufgebunden) {
    const gelesen = await getPool().query(`UPDATE agent_zustellungen z SET status='ausgeblendet', letzter_grund='inbox_bereits_gelesen'
      FROM specialist_inbox i WHERE z.identity_id=$1 AND z.weg='inbox' AND z.status='pending'
        AND i.id=z.message_id AND i.to_identity_id=z.identity_id AND i.processed=true`, [o.identity_id]);
    if (gelesen.rowCount) erg.inbox_bereits_gelesen = gelesen.rowCount;
  }
  // User 14.12.2026: Channel-Nachrichten wecken den Agenten NICHT einzeln. Nur wer ihn mit @Name anspricht, bekommt einen eigenen Turn;
  // alle anderen sieht er ueber die Hinweise in seinen Werkzeug-Antworten (bzw. channel feed). Nicht adressierte offene Channel-
  // Zustellungen -> 'ausgeblendet' (nichts geloescht, gleicher Status wie P22-T223).
  await getPool().query(
    `UPDATE agent_zustellungen SET status='ausgeblendet', letzter_grund='channel_nicht_adressiert (kommt ueber Werkzeug-Hinweise)'
      WHERE identity_id=$1 AND weg='channel' AND status='pending' AND NOT (zustellung->>'inhalt' ~* $2)`,
    [o.identity_id, erwaehnungsMuster(o.agent_id)]);
  const mitQuittung = await inboxQuittungAktiv(o.project);
  const belegAn = await verlaufBelegAktiv(o.project);
  const faellig = await getPool().query<{ id: string; zustellung: Zustellung; versuche: number; erstellt_am: Date; faellig: boolean; offener_job: string | null }>(
    `SELECT z.id, z.zustellung, z.versuche, z.erstellt_am, z.naechster_versuch<=NOW() AS faellig,
      CASE WHEN z.letzter_grund='zustelljob_wartet' THEN z.job_id END AS offener_job FROM agent_zustellungen z
      WHERE z.identity_id=$1 AND z.status='pending' AND ($6::boolean OR z.naechster_versuch<=NOW())
        AND (NOT $3::boolean OR z.weg IN ('inbox','chat')
          OR (z.weg='event' AND z.zustellung->>'event_typ'=ANY($5::text[]))
          OR (z.weg='channel' AND z.zustellung->>'inhalt' ~* $4))
        AND NOT EXISTS (
          SELECT 1 FROM agent_identitaet_event_acks a
          WHERE z.weg='event' AND z.zustellung->>'event_typ'='SHELL_JOB_DONE'
            AND a.event_id=z.message_id AND a.identity_id=z.identity_id
        )
      ORDER BY CASE WHEN $6::boolean THEN COALESCE((z.zustellung->>'gesendet_am')::timestamptz,z.erstellt_am)
                    ELSE z.erstellt_am END, z.id LIMIT $2`,
    [o.identity_id, Math.max(1, Math.min(20, o.max ?? 5)), opt.nur_adressiert === true, erwaehnungsMuster(o.agent_id), MOD_INBOX_EVENT_TYPEN, opt.inbox_fifo === true]);
  for (const z of faellig.rows) {
    if (opt.inbox_fifo && !z.faellig) break;
    let grund: string | null = null;
    let jobId: string | null = null;
    let jobMeldung: string | null = null; // P22-T367: Fehlertext des Jobs (z. B. daemon_auftrag_startidentitaet_falsch)
    // P22-T328: Wiederholung nur, wenn die Nachricht NICHT schon beim Agenten angekommen ist (Verlaufsbeleg, z. B. nach Wake-Timeout).
    if (belegAn && z.versuche > 0 && await stehtImVerlauf(o.identity_id, z.zustellung, z.erstellt_am)) {
      await getPool().query(`UPDATE agent_zustellungen SET status='zugestellt', zugestellt_am=NOW(), letzter_grund='im_verlauf_belegt (P22-T328)',
        quittung_seit=CASE WHEN $2 THEN NOW() ELSE quittung_seit END WHERE id=$1 AND status='pending'`, [z.id, mitQuittung]);
      await quittiere(o.identity_id, z.zustellung);
      console.debug('[zustellung-verlauf-beleg] keine zweite Zustellung', { identity_id: o.identity_id, ledger_id: z.id, weg: z.zustellung.weg, message_id: z.zustellung.message_id, versuche: z.versuche });
      erg.zugestellt++;
      erg.verlauf_belegt = (erg.verlauf_belegt ?? 0) + 1;
      continue;
    }
    let zustellung = mitQuittung ? { ...z.zustellung, quittung: quittungsId(z.id) } : z.zustellung;
    let hinweisLauf: string | null = null;
    if (native) {
      const [aktuell] = await leseGebundeneCliSitzungen(o.identity_id);
      if (!aktuell?.aktiv || aktuell.sitzungs_id !== native.sitzungs_id) break;
      if (!aktuell.antwort_hinweis_gesendet) {
        const absender = zustellung.absender;
        const ziel = absender?.identity_id ? 'identity:' + absender.identity_id : absender?.agent_id;
        const hinweis = ziel ? 'Antworte in Synapse per chat(action:"send", recipient_id:' + JSON.stringify(ziel) + ').'
          : 'Antworte in Synapse per chat(action:"send") an den Absender.';
        zustellung = { ...zustellung, inhalt: zustellung.inhalt + '\n' + hinweis };
        hinweisLauf = aktuell.lauf_id;
      }
    }
    try {
      const args = { name:o.agent_id,identity_id:o.identity_id,...o.ziel,
        ...(native ? {cc_send_sitzung:native} : o.cc_send_pid ? {cc_send_pid:o.cc_send_pid} : {}),zustellung };
      const desktopJob = native ? await enqueueDesktopKontoZustellung(o.project,o.identity_id,native.sitzungs_id,args) : null;
      jobId = opt.laufgebunden ? z.offener_job : null;
      if (!jobId) {
        const job = desktopJob ?? await enqueueSpecialistJob({project:o.project,action:'zustellen',args});
        jobId = job.id;
        if (opt.laufgebunden) await getPool().query(
          "UPDATE agent_zustellungen SET job_id=$2, letzter_grund='zustelljob_wartet' WHERE id=$1 AND status='pending'",
          [z.id, jobId]);
      }
      if (!jobId) throw new Error('zustelljob_id_fehlt');
      const r = await waitForSpecialistJob(jobId, opt.laufgebunden ? Math.min(opt.turn_warte_ms, 5_000) : opt.turn_warte_ms);
      if (opt.laufgebunden && (r.status === 'pending' || r.status === 'running')) {
        erg.zustelljob_wartet = (erg.zustelljob_wartet ?? 0) + 1;
        break;
      }
      const e = werkzeugErgebnis(r.result) ?? {};
      // Der Daemon meldet den Fehler als error 'specialist_exception' + message (Befund 45c236de); beide Felder lesen.
      jobMeldung = [r.error, r.message].filter((t): t is string => typeof t === 'string' && t !== '').join(' ') || null;
      if (r.status === 'done' && e.zugestellt === true && (!native || (e.weg === 'cc_send' && e.zustell_beleg === 'pty'))) {
        const updateLedger = `UPDATE agent_zustellungen SET status='zugestellt', zugestellt_am=NOW(), job_id=$2, letzter_grund=$4,
          quittung_seit=CASE WHEN $3 THEN NOW() ELSE quittung_seit END WHERE id=$1`;
        const werte = [z.id, jobId, mitQuittung, e.weg === 'cc_send' ? 'cc_send' : null];
        if (native && hinweisLauf) {
          await getPool().query(`WITH quittiert AS (${updateLedger} RETURNING id)
            UPDATE cli_sitzungen SET antwort_hinweis_am=NOW()
            WHERE sitzungs_id=$5 AND lauf_id=$6 AND antwort_hinweis_am IS NULL AND EXISTS (SELECT 1 FROM quittiert)`,
          [...werte, native.sitzungs_id, hinweisLauf]);
        } else {
          await getPool().query(updateLedger, werte);
        }
        await quittiere(o.identity_id, z.zustellung);
        erg.zugestellt++;
        continue;
      }
      grund = typeof e.grund === 'string' ? e.grund : r.status === 'done' ? 'unbekannt'
        : (r.error === 'expired' ? 'daemon_nicht_erreichbar' : r.error === 'daemon_neugestartet' || r.error === 'daemon_nicht_mehr_aktiv' ? r.error : r.status);
      // Die Job-Queue vergibt 'expired' ausschließlich an nie geclaimte Pending-Jobs.
      if (native && r.status === 'rejected' && r.error === 'expired') {
        await getPool().query(
          "UPDATE agent_zustellungen SET letzter_grund='daemon_offline', job_id=$2, naechster_versuch=NOW() WHERE id=$1",
          [z.id, jobId]);
        erg.verschoben++;
        break;
      }
      if (native) grund = e.grund === 'native_sitzung_fehlt' ? 'native_sitzung_fehlt' : 'sitzung_unbestaetigt';
      // P22-T144 (Befund 3be49f2e, Doppelzustellung inbox:1066): Job eines abgeloesten Daemons freigegeben; ob die Mod den Turn
      // schon gestartet hatte, ist unbekannt. Mit Quittung keine zweite Vollzustellung: als zugestellt buchen (quittung_seit =
      // erstellt_am, also vor der Neuanmeldung), die Erinnerung nennt die ID. Ohne Quittung wie bisher erneut zustellen.
      if (!native && mitQuittung && (grund === 'daemon_neugestartet' || grund === 'daemon_nicht_mehr_aktiv')) {
        await getPool().query(`UPDATE agent_zustellungen SET status='zugestellt', zugestellt_am=NOW(), job_id=$2,
          letzter_grund=$3, quittung_seit=erstellt_am WHERE id=$1`, [z.id, jobId, grund + ': Uebergabe unklar, nur Erinnerung']);
        await quittiere(o.identity_id, z.zustellung);
        erg.unklar = (erg.unklar ?? 0) + 1;
        continue;
      }
      // P22-T151 (Doppelzustellung inbox:1100): Die Mod hat die Nachricht angenommen und startet den Turn, sobald die Sitzung
      // untaetig ist. Kein Fehlversuch (versuche bleibt, also nie 'fehler', solange die Mod-Sitzung lebt) und kein break: die
      // folgenden Nachrichten gehen im selben Takt an die Mod, die sie in Reihenfolge einreiht. Stirbt die Sitzung, verwirft der
      // Daemon die Uebergabe, und die naechste Nachfrage stellt normal zu.
      if (grund === 'uebergeben_wartet') {
        await getPool().query(`UPDATE agent_zustellungen SET letzter_grund='uebergeben_wartet', job_id=$2,
          naechster_versuch=NOW() + ($3::integer * interval '1 millisecond') WHERE id=$1`, [z.id, jobId, UEBERGEBEN_NACHFRAGE_MS]);
        erg.wartet = (erg.wartet ?? 0) + 1;
        if (opt.inbox_fifo) break;
        continue;
      }
    } catch (err) {
      if (opt.laufgebunden && jobId) {
        erg.zustelljob_wartet = (erg.zustelljob_wartet ?? 0) + 1;
        break;
      }
      grund = (err as Error).message ?? 'fehler';
    }
    // Nach Jobannahme kann das PTY geschrieben worden sein, selbst wenn Worker oder Antwort ausfallen.
    if (native && jobId) {
      const statusgrund = grund === 'native_sitzung_fehlt' ? grund : 'sitzung_unbestaetigt';
      await getPool().query(
        "UPDATE agent_zustellungen SET status='fehler', versuche=versuche+1, letzter_grund=$2, job_id=$3 WHERE id=$1",
        [z.id, statusgrund, jobId]);
      erg.fehler++;
      continue;
    }
    // P22-T367 (b)/(c): siehe bewerteZustellFehler (PC-Daemon ohne Wrapper = sofort fehler; beschaeftigt zaehlt nicht gegen MAX_VERSUCHE).
    const f = bewerteZustellFehler({ grund, meldung: jobMeldung, versuche: z.versuche, erstellt_am: z.erstellt_am });
    grund = f.grund;
    const versuche = f.versuche;
    const endgueltig = f.endgueltig;
    // Bei einem nachgewiesenen Container-Wrapper gilt der kurze Busy-Abstand statt des altersabhängigen Backoffs.
    const wartetMs = opt.laufgebunden && grund === 'beschaeftigt' ? Math.min(BESCHAEFTIGT_WARTE_MS, f.wartet_ms) : f.wartet_ms;
    await getPool().query(
      `UPDATE agent_zustellungen SET versuche=$2, letzter_grund=$3, job_id=$4, status=$5,
         naechster_versuch=NOW() + ($6::integer * interval '1 millisecond') WHERE id=$1`,
      [z.id, versuche, String(grund).slice(0, 200), jobId, endgueltig ? 'fehler' : 'pending', wartetMs]);
    if (endgueltig) erg.fehler++; else erg.verschoben++;
    if ((!endgueltig && opt.inbox_fifo) || grund === 'beschaeftigt' || grund === 'nicht_verbunden') break;
  }
  return erg;
}
