import { agentBezugFuer, aktuellerAgentAufruf, loeseAgentZiel, type AgentZiel } from './agent-bezug.js';
import { getPool } from '../db/client.js';
import { istAusweisFormat } from './agent-ausweis-format.js';
import { aktuellerAccountZugang, BESTANDS_ACCOUNT_ID } from './auth-account.js';

/** Eigene Leser dürfen den verifizierten Principal verwenden; fremde Namen bleiben Legacy. */
export function kommunikationsAgent(project: string, agent: string | AgentZiel): AgentZiel {
  if (typeof agent !== 'string') {
    if (agent.project !== project) throw new Error('agent_ziel_projekt_falsch');
    if (agent.art === 'identity' && !agentBezugAktiv()) throw new Error('agent_bezug_nicht_freigegeben');
    return agent;
  }
  return agentBezugFuer(project, agent);
}
export function agentBezugAktiv(): boolean {
  const k = aktuellerAgentAufruf();
  return !!k && k.bezug.modus !== 'alt';
}
export function eigenerKommunikationsAgent(agent: string): AgentZiel {
  return kommunikationsAgent(aktuellerAgentAufruf()?.principal?.project ?? '', agent);
}
/** Zielnamen bezeichnen immer den Legacy-Namensraum, niemals zufällig den Actor. */
export function kommunikationsZiel(project: string, agent: string | AgentZiel): AgentZiel {
  return typeof agent === 'string' ? { art: 'legacy', project, agent_id: agent }
    : kommunikationsAgent(project, agent);
}
/** Kanonische ID-Ziele passen auch durch vorhandene String-Transportparameter. */
export async function aufgeloestesKommunikationsZiel(project:string,agent:string|AgentZiel,eigen=false): Promise<AgentZiel> {
  if (typeof agent === 'string' && agent.startsWith('identity:')) {
    if (!agentBezugAktiv()) throw new Error('agent_bezug_nicht_freigegeben');
    return loeseAgentZiel(project,{identity_id:agent.slice(9)});
  }
  const z=eigen ? kommunikationsAgent(project,agent) : kommunikationsZiel(project,agent);
  return z.art === 'identity' ? loeseAgentZiel(project,{identity_id:z.identity_id,agent_id:z.agent_id}) : z;
}
type ChatKandidat = { id: string; kennung: string | null; agent_id: string; rolle: string; host: string | null };

export class ChatEmpfaengerFehler extends Error {
  constructor(public readonly code: string, public readonly kandidaten?: Omit<ChatKandidat, 'id'>[]) {
    super(code);
  }
  antwort() {
    return { success: false as const, error: this.code, ...(this.kandidaten ? { kandidaten: this.kandidaten } : {}) };
  }
}

const aktiveKennung = `t.widerrufen_am IS NULL AND t.token_offen IS NOT NULL
  AND (t.gueltig_bis IS NULL OR t.gueltig_bis>NOW())`;

export async function lesbarerStartKoordinator(project: string, identityId: string, auftragId?: string) {
  const { rows } = await getPool().query<ChatKandidat>(
    `SELECT k.id,k.agent_id,k.rolle,t.token_offen AS kennung,k.start_ziel AS host
     FROM agent_identitaeten i
     LEFT JOIN LATERAL (
       SELECT j.actor_identity_id,j.args FROM specialist_jobs j
       WHERE j.project=i.project AND j.target_identity_id=i.id AND j.action IN ('spawn','spawn_batch')
         AND (($3::uuid IS NOT NULL AND j.id=$3 AND j.status='running') OR
              ($3::uuid IS NULL AND (j.status='running' OR (j.status='done' AND j.result->>'success'='true'))))
       ORDER BY j.created_at DESC,j.id DESC LIMIT 1
     ) j ON TRUE
     JOIN agent_identitaeten k ON k.account_id=i.account_id AND k.project=i.project AND k.status='aktiv' AND k.rolle='koordinator'
       AND k.id=CASE WHEN j.actor_identity_id IS NOT NULL OR j.args->>'start_akteur_belegt'='true'
                     THEN j.actor_identity_id ELSE COALESCE(i.erstellt_von_identity_id,i.erstellt_von) END
     LEFT JOIN agent_identitaet_tokens t ON t.identity_id=k.id AND ${aktiveKennung}
     WHERE i.project=$1 AND i.id=$2 AND i.status='aktiv'`,
    [project, identityId, auftragId ?? null],
  );
  return rows[0] ?? null;
}

async function chatKandidaten(project: string, name: string | null, kennung: string | null, identityId?: string) {
  const principal = aktuellerAgentAufruf()?.principal;
  const { rows } = await getPool().query<ChatKandidat>(
    `SELECT i.id, t.token_offen AS kennung, i.agent_id, i.rolle,
       COALESCE(s.host,CASE WHEN i.start_ort='daemon' THEN i.start_ziel END) AS host
     FROM agent_identitaeten i
     LEFT JOIN agent_identitaet_tokens t ON t.identity_id=i.id AND ${aktiveKennung}
     LEFT JOIN LATERAL (
       SELECT s.host FROM cli_sitzungen s JOIN agent_identitaet_laeufe l ON l.id=s.lauf_id
       WHERE l.identity_id=i.id AND l.status='aktiv' AND s.gueltig_bis>NOW()
       ORDER BY s.gueltig_bis DESC LIMIT 1
     ) s ON TRUE
     WHERE i.project=$1 AND i.status='aktiv' AND
       i.account_id=COALESCE($4::uuid,(SELECT account_id FROM agent_identitaeten WHERE id=$5),$6::uuid)
       AND (($2::text IS NOT NULL AND (i.name=$2 OR i.agent_id=$2)) OR t.token_offen=$3 OR
            ($7::text IS NOT NULL AND i.name=(SELECT name FROM agent_identitaeten WHERE id=$7)))
     ORDER BY i.agent_id,i.id`,
    [project, name, kennung, aktuellerAccountZugang()?.accountId ?? null,
      principal?.art === 'identity' ? principal.identity_id : identityId ?? null, BESTANDS_ACCOUNT_ID, identityId ?? null],
  );
  return rows;
}

function chatKandidatenAusgabe(rows: ChatKandidat[]) {
  return rows.map(({ kennung, agent_id, rolle, host }) => ({ kennung, agent_id, rolle, host }));
}

export type ChatNamenswarnung = { code: 'agentenname_doppelt_aktiv'; kandidaten: Omit<ChatKandidat, 'id'>[] };

export async function warnungAktiverChatName(project: string, identityId: string): Promise<ChatNamenswarnung | null> {
  const rows = await chatKandidaten(project, null, null, identityId);
  return rows.length > 1 ? { code: 'agentenname_doppelt_aktiv', kandidaten: chatKandidatenAusgabe(rows) } : null;
}

async function chatSendeZiel(project: string, name: string, senderId?: string): Promise<AgentZiel | null> {
  const hart = name.startsWith('sai_');
  if (hart && !istAusweisFormat(name)) throw new ChatEmpfaengerFehler('empfaenger_kennung_ungueltig');
  const principal = aktuellerAgentAufruf()?.principal;
  const eigenerAbsender = principal?.art === 'identity' && principal.project === project && principal.agent_id === senderId;
  if (name === 'koordinator' && eigenerAbsender) {
    const k = await lesbarerStartKoordinator(project, principal.identity_id);
    if (!k) throw new ChatEmpfaengerFehler('start_koordinator_unbekannt');
    return { art: 'identity', project, identity_id: k.id, agent_id: k.agent_id };
  }
  const rows = await chatKandidaten(project, hart ? null : name, hart ? name : null);
  if (rows.length > 1) throw new ChatEmpfaengerFehler('empfaenger_mehrdeutig', chatKandidatenAusgabe(rows));
  if (!rows[0] && (hart || eigenerAbsender)) {
    const legacy = !hart && (await getPool().query(
      'SELECT 1 FROM agent_sessions WHERE project=$1 AND id=$2 AND identity_id IS NULL', [project, name],
    )).rows.length > 0;
    if (!legacy) throw new ChatEmpfaengerFehler('empfaenger_unbekannt');
  }
  return rows[0] ? { art: 'identity', project, identity_id: rows[0].id, agent_id: rows[0].agent_id } : null;
}

/**
 * Chat-PNs nach Namen bevorzugen die eindeutige aktive Identität des Projekts, auch bei einer gleichnamigen Legacy-Sitzung.
 * Für Inbox-Nachrichten gilt die bestehende Regel P22-T31 (623b0b95): gültiger Ausweis und keine aktive Legacy-Sitzung.
 * Nur bei aktivem Agentenbezug. Lesen und Eigenbezug bleiben bei aufgeloestesKommunikationsZiel.
 */
export async function aufgeloestesSendeZiel(project: string, agent: string | AgentZiel, weg: 'chat' | 'inbox' = 'inbox', senderId?: string): Promise<AgentZiel> {
  const z = await aufgeloestesKommunikationsZiel(project, agent);
  if (typeof agent !== 'string' || z.art !== 'legacy' || !agentBezugAktiv()) return z;
  const name = agent.trim();
  if (!name) return z;
  if (weg === 'chat') return await chatSendeZiel(project, name, senderId) ?? z;
  try {
    const r = await getPool().query<{ id: string; agent_id: string }>(
      `SELECT i.id, i.agent_id FROM agent_identitaeten i
        WHERE i.project=$1 AND i.agent_id=$2 AND i.status='aktiv'
          AND (
            EXISTS (SELECT 1 FROM agent_identitaet_tokens t WHERE t.identity_id=i.id AND t.widerrufen_am IS NULL AND t.token_offen IS NOT NULL
                      AND (t.gueltig_bis IS NULL OR t.gueltig_bis > NOW()))
            AND NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.project=$1 AND s.id=$2 AND s.identity_id IS NULL AND s.status='active')
          )`,
      [project, name]);
    if (r.rows.length === 1) return { art: 'identity', project, identity_id: r.rows[0].id, agent_id: r.rows[0].agent_id };
  } catch { /* Inbox-Altpfad bleibt bei seinem Legacy-Ziel. */ }
  return z;
}
export function bezugsWert(z: AgentZiel): string {
  return z.art === 'identity' ? z.identity_id : z.agent_id;
}
export function kommunikationsKey(agent: string): string {
  const z = eigenerKommunikationsAgent(agent);
  return z.art === 'identity' ? 'identity:' + z.identity_id : agent;
}
