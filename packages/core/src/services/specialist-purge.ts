import type { PoolClient } from 'pg';
import { getPool } from '../db/client.js';
import { aktuellerAccountZugang } from './auth-account.js';
import { ProfilVerwaltungFehler } from './agent-profil-verwalter.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import type { W1bAkteur } from './agent-profil-vertrag.js';
import { postToInbox } from './inbox.js';
import { enqueueSpecialistJob, waitForSpecialistJob } from './specialist-queue.js';
import { istSkillAgentName } from './specialist-skill-name.js';
import { logToolCall } from './tool-call-log.js';

export const PURGE_HINWEIS = 'Purge nur mit Erlaubnis des Users. Wenn kein Grund vorliegt, frage den User.';
export const PURGE_DATEN = ['Agentenordner im Projekt-Share', 'Wissensteile und Laufartefakte', 'Wrapper-Status, Chat-Sitzung, Channels und Inbox'];

export type PurgeZiel = {
  startart: 'purge';
  anfrage_name: string;
  args: { name: string; identity_id?: string; hostname?: string };
};

export async function pruefePurgeSchalter(project: string) {
  const name = 'specialist_purge_bestaetigung';
  const s = await leseProfilProduktSchalter(name, project);
  return { schalter: name, aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle, letzter_fehler: s.letzter_fehler };
}

async function purgeZiel(project: string, name: string, hostname?: string): Promise<PurgeZiel> {
  const identity = name.startsWith('identity:') ? name.slice(9) : null;
  const r = await getPool().query<{ id: string; agent_id: string; account_id: string | null }>(
    `SELECT id,agent_id,account_id FROM agent_identitaeten
      WHERE project=$1 AND (CASE WHEN $3::text IS NULL THEN agent_id=$2 ELSE id=$3 END)`, [project,name,identity]);
  const z = r.rows[0];
  const konto = aktuellerAccountZugang()?.accountId;
  if (konto && z && z.account_id !== konto) throw new ProfilVerwaltungFehler('recht_fehlt');
  if ((!z && (identity !== null || konto)) || r.rows.length > 1) throw new ProfilVerwaltungFehler('purge_ziel_unbekannt');
  const agent = z?.agent_id ?? name;
  if (!istSkillAgentName(agent) || agent.includes('..')) throw new ProfilVerwaltungFehler('agent_ungueltig');
  return { startart:'purge', anfrage_name:name, args:{ name:agent, ...(z ? { identity_id:z.id } : {}), ...(hostname ? { hostname } : {}) } };
}

export async function bereitePurgeVor(project: string, eingabe: Record<string, unknown>, max: number): Promise<PurgeZiel[]> {
  const namen = Array.isArray(eingabe.name) ? eingabe.name : [eingabe.name];
  if (!namen.length || namen.length > max || !namen.every(n => istSkillAgentName(n) && !n.includes('..'))) {
    throw new ProfilVerwaltungFehler('agent_ungueltig');
  }
  const host = eingabe.hostname;
  if (host !== undefined && (typeof host !== 'string' || !host.trim())) throw new ProfilVerwaltungFehler('hostname_ungueltig');
  if (host && eingabe.ort === 'container') throw new ProfilVerwaltungFehler('zielhost_widerspruch');
  const ziele = await Promise.all(namen.map(n => purgeZiel(project, n, typeof host === 'string' ? host.trim() : undefined)));
  if (new Set(ziele.map(z => z.args.name)).size !== ziele.length) throw new ProfilVerwaltungFehler('agent_name_doppelt');
  return ziele;
}

export async function protokollierePurge(c: PoolClient, project: string, ziele: PurgeZiel[], akteur: W1bAkteur,
  id: string, grund: string, zeit: Date) {
  const principal = akteur.art === 'identitaet' ? akteur.principal : null;
  const kennung = principal ? (await c.query<{ token_offen: string }>(
    `SELECT token_offen FROM agent_identitaet_tokens WHERE identity_id=$1 AND token_offen IS NOT NULL AND widerrufen_am IS NULL
      AND (gueltig_bis IS NULL OR gueltig_bis>NOW()) ORDER BY zuletzt_benutzt DESC NULLS LAST, erstellt_am DESC LIMIT 1`,
    [principal.identity_id])).rows[0]?.token_offen : null;
  const agenten = ziele.map(z => z.args.name);
  const von = principal?.agent_id ?? 'user';
  const info = { agenten, kennung:kennung ?? null, von, projekt:project, zeit:zeit.toISOString(), bestaetigung_id:id };
  const identitaeten = ziele.map(z => z.args.identity_id).filter((id): id is string => !!id);
  await c.query(`INSERT INTO agent_identitaet_audit(identity_id,wer,aktion,neu,grund,actor_identity_id,wann)
    SELECT identity_id,$2,'specialist_purge_bestaetigt',$3::jsonb,$4,$5,$6 FROM unnest($1::text[]) AS ziel(identity_id)`,
  [identitaeten, principal?.identity_id ?? 'user', JSON.stringify(info), grund, principal?.identity_id ?? null, zeit]);
  const notice = await postToInbox('system', { art:'legacy', project, agent_id:'user' },
    `Purge bestätigt für ${agenten.join(', ')} im Projekt ${project}. Aufrufer ${von}${kennung ? ' (' + kennung + ')' : ''}. Zeitpunkt ${info.zeit}. Grund: ${grund}`,
    project, { transaktion:c, nachCommit:[] });
  return { ...info, inbox_id:notice.id };
}

export async function fuehreBestaetigtenPurgeAus(project: string, ziele: PurgeZiel[], grund: string,
  info: Awaited<ReturnType<typeof protokollierePurge>>) {
  const results: Array<Record<string, unknown>> = [];
  for (const z of ziele) {
    try {
      const aktuell = await purgeZiel(project, z.anfrage_name, z.args.hostname);
      if (aktuell.args.identity_id !== z.args.identity_id || aktuell.args.name !== z.args.name) throw new ProfilVerwaltungFehler('purge_ziel_geaendert');
      const { hostname, ...args } = z.args;
      const job = await enqueueSpecialistJob({ project, action:'purge', args, hostname });
      const r = await waitForSpecialistJob(job.id, 60_000);
      const ergebnis = r.status === 'done' ? r.result : { success:false, status:r.status, error:r.error, message:r.message };
      results.push({ ...ergebnis, success:ergebnis?.success === true, name:args.name, job_id:job.id, ...(job.hostname ? { hostname:job.hostname } : {}) });
    } catch (error) {
      results.push({ success:false, name:z.args.name, error:error instanceof ProfilVerwaltungFehler ? error.code : 'purge_fehlgeschlagen' });
    }
  }
  const success = results.every(r => r.success === true);
  await logToolCall({ project, agentId:info.von, tool:'specialist', action:'purge_bestaetigt',
    argsPreview:JSON.stringify({ ...info, grund }), ok:success });
  return { ...(results.length === 1 ? results[0] : {}), success, results, bestaetigung_id:info.bestaetigung_id, user_inbox_id:info.inbox_id };
}
