import { getPool } from '../db/client.js'
import { kommunikationsAgent, aufgeloestesKommunikationsZiel, aufgeloestesSendeZiel, bezugsWert, agentBezugAktiv } from './kommunikation-agent.js'
import type { AgentZiel } from './agent-bezug.js'
import type { InboxMessage } from '../types/index.js'
import { wakeAntwortIdentitaetAktiv, rueckadresseFuer, projektfreiesLesenErlaubt } from './wake-rueckadresse.js'
import { aktuellerAgentAufruf, aktuellerAgentPrincipal, leseAgentBezugModus, mitAgentAufrufKontext } from './agent-bezug.js'
import { inboxNichtAusgeblendet } from './warteschlangen-altbestand.js'

/**
 * P22-T210 (Beleg dd53f09e, memory wissen-koordinatoren-anderer-projekte-erreichen): chat(inbox_send) an einen Namen, den es im
 * Zielprojekt nicht gibt, schrieb still eine Zeile mit to_identity_id NULL und meldete success:true (z. B. ohne project an einen
 * Koordinator eines anderen Projekts). Mit Schalter inbox_empfaenger_pruefen (Produkt-Schalter im ZIELprojekt, Standard AUS bis
 * Abnahme, nur ausdruecklich) prueft der TOOL-Eingang (opts.pruefeEmpfaenger, nur REST/stdio chat inbox_send) den Namen:
 * unbekannt -> InboxEmpfaengerFehler 'empfaenger_unbekannt' mit Kandidaten aus anderen Projekten, nichts geschrieben.
 * Bekannt = aktive Identitaet, Legacy-Sitzung oder Wrapper-Zeile dieses Namens im Projekt. Interne Aufrufer bleiben unveraendert.
 * DEBUG: Erfolgsantwort traegt empfaenger {art, agent_id, identity_id, project}. Lesefehler der Pruefung -> Bestand (kein Fehler).
 */
export const INBOX_EMPFAENGER_FUNKTION = 'inbox_empfaenger_pruefen' as const
export interface InboxEmpfaenger { art: 'identity' | 'legacy'; agent_id: string; identity_id: string | null; project: string }
export class InboxEmpfaengerFehler extends Error {
  constructor(public readonly code: 'empfaenger_unbekannt', public readonly details: Record<string, unknown>) { super(code) }
}
async function inboxEmpfaengerPruefungAktiv(project: string): Promise<boolean> {
  try {
    const { leseProfilProduktSchalter } = await import('./agent-profil-schalter.js')
    const s = await leseProfilProduktSchalter(INBOX_EMPFAENGER_FUNKTION, project)
    return s.aktiv && !s.letzter_fehler
  } catch { return false }
}
/** Kennt das Projekt den Namen (Identitaet, Legacy-Sitzung, Wrapper)? Sonst Kandidaten aus anderen Projekten. Lesefehler -> bekannt. */
export async function inboxEmpfaengerBekannt(project: string, name: string): Promise<{ bekannt: boolean; kandidaten: Array<{ project: string; agent_id: string; identity_id: string | null }> }> {
  try {
    const pool = getPool()
    const r = await pool.query<{ bekannt: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM agent_identitaeten WHERE project = $1 AND agent_id = $2 AND status = 'aktiv')
           OR EXISTS (SELECT 1 FROM agent_sessions WHERE project = $1 AND id = $2)
           OR EXISTS (SELECT 1 FROM agent_identitaet_wrapper_status WHERE project = $1 AND agent_name = $2)
           OR EXISTS (SELECT 1 FROM wrapper_status WHERE project = $1 AND agent_name = $2) AS bekannt`, [project, name])
    if (r.rows[0]?.bekannt) return { bekannt: true, kandidaten: [] }
    const k = await pool.query<{ project: string; agent_id: string; identity_id: string | null }>(
      `SELECT project, agent_id, id::text AS identity_id FROM agent_identitaeten WHERE agent_id = $1 AND status = 'aktiv' AND project <> $2
       UNION SELECT project, id AS agent_id, NULL::text AS identity_id FROM agent_sessions WHERE id = $1 AND project <> $2 AND identity_id IS NULL
       LIMIT 10`, [name, project])
    return { bekannt: false, kandidaten: k.rows }
  } catch {
    return { bekannt: true, kandidaten: [] }
  }
}

function mapRow(row: Record<string, unknown>): InboxMessage {
  return {
    id: row.id as number,
    fromAgent: row.from_agent as string,
    toAgent: row.to_agent as string,
    ...(agentBezugAktiv() ? {fromIdentityId:row.from_identity_id as string|null,toIdentityId:row.to_identity_id as string|null} : {}),
    content: row.content as string,
    processed: row.processed as boolean,
    createdAt: row.created_at as Date,
  }
}

/**
 * P22-T120: lesende Identitaets-Abfragen projektuebergreifend (Schalter wake_antwort_identitaet im Leseprojekt), R1: NUR fuer
 * die eigene Identitaet des verifizierten Principals; fremde explizite Identitaetsziele bleiben beim Projektfilter (Bestand).
 */
async function identitaetProjektfrei(z: AgentZiel, project: string): Promise<boolean> {
  if (z.art !== 'identity') return false
  if (!projektfreiesLesenErlaubt(z.identity_id, aktuellerAgentPrincipal() as { art?: string; identity_id?: string } | null)) {
    if (await wakeAntwortIdentitaetAktiv(project)) console.debug('[wake-antwort-identitaet] projektfrei abgewiesen: fremde Identitaet', { project, ziel: z.identity_id })
    return false
  }
  return wakeAntwortIdentitaetAktiv(project)
}

/** opts.fromIdentityId: P22-T120 R2 - serverseitig bestimmte Rueckadresse (wakeRueckadresseVorab), atomar im INSERT. Nie aus Toolargs. */
export async function postToInbox(fromAgent: string | AgentZiel, toAgent: string | AgentZiel, content: string, project: string, opts?: { fromIdentityId?: string | null; transaktion?: Pick<import('pg').PoolClient,'query'>; nachCommit?: Array<()=>void>; pruefeEmpfaenger?: boolean }): Promise<{ id: number; createdAt: Date; empfaenger?: InboxEmpfaenger }> {
  // P22-T376 (Befund P22-T210, Thought a113f308): agentBezugAktiv() haengt am AsyncLocalStorage-Aufrufkontext. Ohne Kontext (Neustart, Timer, Hintergrundlaeufe ohne Request) wuerde ein NAME nie zur Identitaet aufgeloest:
  // die Zeile bekaeme to_identity_id NULL und bliebe fuer einen Agenten MIT Ausweis unsichtbar (checkInbox liest bei aktivem Bezug nur to_identity_id), ohne Wecken. Darum: String-Empfaenger und KEIN Kontext -> Bezugsmodus selbst lesen
  // und unter eigenem Kontext (principal null, wie user-inbox.ts) erneut senden. Modus alt, Lesefehler (leseAgentBezugModus faellt auf den Standard zurueck) oder vorhandener Kontext: unveraendertes Verhalten. Der Absender bleibt der uebergebene Name.
  if (typeof toAgent === 'string' && !aktuellerAgentAufruf()) {
    const bezug = await leseAgentBezugModus()
    if (bezug.modus !== 'alt') return mitAgentAufrufKontext({ principal: null, bezug }, () => postToInbox(fromAgent, toAgent, content, project, opts))
  }
  // P22-T195: derselbe Inbox-Weg, optional atomar mit Quellenanmerkungen; Wake erst nach COMMIT.
  const db = opts?.transaktion ?? getPool()
  const melden = (ziel: unknown) => { const f = () => apiLaufZustellung(project,ziel,content,sender.agent_id); if(opts?.nachCommit)opts.nachCommit.push(f);else f() }
  const sender = kommunikationsAgent(project, fromAgent)
  let ziel = await aufgeloestesSendeZiel(project, toAgent)
  // P22-T120 (Schalter wake_antwort_identitaet): Antwort an den Wecker aus anderem Projekt -> dessen Identitaet (Rueckadresse).
  if (agentBezugAktiv() && ziel.art === 'legacy' && typeof toAgent === 'string' && await wakeAntwortIdentitaetAktiv(project)) {
    const r = await rueckadresseFuer(project, toAgent, sender.agent_id)
    console.debug('[wake-antwort-identitaet] Antwortziel', { project, ziel: toAgent, antwortender: sender.agent_id, rueckadresse: r })
    if (r) ziel = { art: 'identity', project, identity_id: r.identity_id, agent_id: r.agent_id } as AgentZiel
  }
  // P22-T210: Tool-Eingang mit Schalter inbox_empfaenger_pruefen -> unbekannter Name ist ein Fehler statt stiller NULL-Zeile.
  let empfaenger: InboxEmpfaenger | undefined
  if (opts?.pruefeEmpfaenger && typeof toAgent === 'string' && await inboxEmpfaengerPruefungAktiv(project)) {
    if (ziel.art !== 'identity') {
      const b = await inboxEmpfaengerBekannt(project, ziel.agent_id)
      if (!b.bekannt) {
        const orte = [...new Set(b.kandidaten.map(k => k.project))]
        throw new InboxEmpfaengerFehler('empfaenger_unbekannt', { project, to_agent: ziel.agent_id, kandidaten: b.kandidaten,
          message: 'Im Projekt "' + project + '" gibt es keinen Agenten "' + ziel.agent_id + '". '
            + (orte.length ? 'Den Namen gibt es in: ' + orte.join(', ') + ' - sende mit project:"<Projekt>". ' : '') + 'Nichts wurde gesendet.' })
      }
    }
    empfaenger = { art: ziel.art === 'identity' ? 'identity' : 'legacy', agent_id: ziel.agent_id,
      identity_id: ziel.art === 'identity' ? ziel.identity_id : null, project }
  }
  if (agentBezugAktiv()) {
    const { rows } = await db.query(
      `INSERT INTO specialist_inbox(from_agent,to_agent,content,project,from_identity_id,to_identity_id)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING id,created_at`,
      [sender.agent_id,ziel.agent_id,content,project,sender.art === 'identity' ? sender.identity_id : (opts?.fromIdentityId ?? null),ziel.art === 'identity' ? ziel.identity_id : null])
    melden(ziel)
    return { id: rows[0].id, createdAt: rows[0].created_at, ...(empfaenger ? { empfaenger } : {}) }
  }
  toAgent = ziel.agent_id
  const result = await db.query(
    opts?.fromIdentityId
      ? `INSERT INTO specialist_inbox (from_agent, to_agent, content, project, from_identity_id) VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`
      : `INSERT INTO specialist_inbox (from_agent, to_agent, content, project) VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
    opts?.fromIdentityId ? [sender.agent_id, toAgent, content, project, opts.fromIdentityId] : [sender.agent_id, toAgent, content, project],
  )
  const row = result.rows[0]
  melden(toAgent)
  return { id: row.id as number, createdAt: row.created_at as Date, ...(empfaenger ? { empfaenger } : {}) }
}

/** P22-T183 B7c: Inbox an einen API-Agenten mit Lauf in der synapse-api -> Eingang (Schalter api_agenten_lauf_intern); wirft nie, wartet nicht. */
function apiLaufZustellung(project: string, ziel: unknown, content: string, absender: string): void {
  void import('./api-agent-einstieg.js').then(m => m.stelleApiLaufZu(project, ziel, content, 'inbox', absender)).catch(() => undefined)
}

export async function checkInbox(agentName: string | AgentZiel, project: string): Promise<InboxMessage[]> {

  const z = await aufgeloestesKommunikationsZiel(project, agentName, true)
  if (agentBezugAktiv()) {
    const frei = await identitaetProjektfrei(z, project)
    const result = await getPool().query(`UPDATE specialist_inbox SET processed=true WHERE ($3::boolean OR project=$2) AND ${z.art === 'identity' ? 'to_identity_id=$1' : 'to_agent=$1 AND to_identity_id IS NULL'} AND processed=false RETURNING *`, [bezugsWert(z), project, frei])
    return result.rows.map(mapRow)
  }
  agentName = z.agent_id
  const result = await getPool().query(
    `UPDATE specialist_inbox SET processed = true WHERE to_agent = $1 AND to_identity_id IS NULL AND project = $2 AND processed = false RETURNING id, from_agent, to_agent, content, processed, created_at`,
    [agentName, project],
  )
  return result.rows.map(mapRow)
}

export async function getNewInboxMessages(agentName: string | AgentZiel, sinceId: number, project: string): Promise<InboxMessage[]> {

  const z = await aufgeloestesKommunikationsZiel(project, agentName, true)
  if (agentBezugAktiv()) {
    const frei = await identitaetProjektfrei(z, project)
    const result = await getPool().query(`SELECT * FROM specialist_inbox WHERE ($4::boolean OR project=$3) AND ${z.art === 'identity' ? 'to_identity_id=$1' : 'to_agent=$1 AND to_identity_id IS NULL'} AND processed=false AND id>$2 ORDER BY id ASC`, [bezugsWert(z), sinceId, project, frei])
    return result.rows.map(mapRow)
  }
  agentName = z.agent_id
  const result = await getPool().query(
    `SELECT id, from_agent, to_agent, content, processed, created_at FROM specialist_inbox WHERE to_agent = $1 AND to_identity_id IS NULL AND project = $3 AND processed = false AND id > $2 ORDER BY id ASC`,
    [agentName, sinceId, project],
  )
  return result.rows.map(mapRow)
}

export async function getInboxHistory(agentName: string | AgentZiel, project: string, limit = 50): Promise<InboxMessage[]> {
  // P27-T11: ausgeblendeter Altbestand (admin warteschlangen_aufraeumen) erscheint nicht im Verlauf, solange der Schalter EIN ist.
  const ohneAusgeblendete = await inboxNichtAusgeblendet('specialist_inbox.id')

  const z = await aufgeloestesKommunikationsZiel(project, agentName, true)
  if (agentBezugAktiv()) {
    const frei = await identitaetProjektfrei(z, project)
    const result = await getPool().query(`SELECT * FROM specialist_inbox WHERE ($4::boolean OR project=$2) AND ${z.art === 'identity' ? 'to_identity_id=$1' : 'to_agent=$1 AND to_identity_id IS NULL'} AND ${ohneAusgeblendete} ORDER BY id DESC LIMIT $3`, [bezugsWert(z), project, limit, frei])
    return result.rows.map(mapRow)
  }
  agentName = z.agent_id
  const result = await getPool().query(
    `SELECT id, from_agent, to_agent, content, processed, created_at FROM specialist_inbox WHERE to_agent = $1 AND to_identity_id IS NULL AND project = $2 AND ${ohneAusgeblendete} ORDER BY id DESC LIMIT $3`,
    [agentName, project, limit],
  )
  return result.rows.map(mapRow)
}

export async function removeInboxForAgent(agentName: string | AgentZiel, project: string): Promise<number> {

  const z = await aufgeloestesKommunikationsZiel(project, agentName, true)
  if (agentBezugAktiv()) {
    const result = await getPool().query(`DELETE FROM specialist_inbox WHERE project=$2 AND ${z.art === 'identity' ? 'to_identity_id=$1' : 'to_agent=$1 AND to_identity_id IS NULL'} RETURNING id`, [bezugsWert(z), project])
    return result.rowCount ?? result.rows.length
  }
  agentName = z.agent_id
  const result = await getPool().query(
    `DELETE FROM specialist_inbox WHERE to_agent = $1 AND to_identity_id IS NULL AND project = $2 RETURNING id`,
    [agentName, project],
  )
  return result.rowCount ?? result.rows.length
}
