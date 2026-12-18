import { createHash } from 'node:crypto';
import { setTimeout as warte } from 'node:timers/promises';
import { getPool } from '../db/client.js';

export interface CliSitzung {
  sitzungs_id: string;
  pid: number;
  boot: string;
  prozess_start: string;
}

export interface BezeugteCliSitzung extends CliSitzung {
  bind_hash: string;
}

interface CliHostPrincipal {
  accountId: string;
  host: string;
}

/** Nur der bereits geprüfte Konto-/Host-Principal darf dieselbe Prozessgeneration erneuern. */
export async function meldeCliSitzungen(principal: CliHostPrincipal, sitzungen: BezeugteCliSitzung[]): Promise<number> {
  const r = await getPool().query(
    `INSERT INTO cli_sitzungen AS s (sitzungs_id, account_id, host, pid, boot, prozess_start, bind_hash, gueltig_bis)
     SELECT q.sitzungs_id, $1, $2, q.pid, q.boot, q.prozess_start, q.bind_hash, NOW() + interval '30 seconds'
     FROM jsonb_to_recordset($3::jsonb) AS q(sitzungs_id text, pid int, boot uuid, prozess_start text, bind_hash text)
     ORDER BY q.sitzungs_id
     ON CONFLICT (sitzungs_id) DO UPDATE SET gueltig_bis=EXCLUDED.gueltig_bis
     WHERE (s.account_id, s.host, s.pid, s.boot, s.prozess_start, s.bind_hash)
        = (EXCLUDED.account_id, EXCLUDED.host, EXCLUDED.pid, EXCLUDED.boot, EXCLUDED.prozess_start, EXCLUDED.bind_hash)`,
    [principal.accountId, principal.host, JSON.stringify(sitzungen)]);
  return r.rowCount ?? 0;
}

/** Verbraucht den Beleg für genau einen Lauf. Eine identische Wiederholung ist nach Antwortverlust möglich. */
export async function bindeCliSitzung(principal: CliHostPrincipal, identityId: string, laufId: string,
  sitzungsId: string, bindBeleg: string): Promise<boolean> {
  return fuehreCliBindungAus(principal.accountId, principal.host, null, identityId, laufId,
    sitzungsId, createHash('sha256').update(bindBeleg).digest('hex'));
}

/** HTTP kennt keinen lokalen Host. Nur die bezeugte Prozessgeneration liefert ihn. */
export async function bindeCliSitzungBeiAnmeldung(konto: string | null, projekt: string, identityId: string,
  laufId: string, sitzungsId: string, bindBeleg: string): Promise<boolean> {
  const hash = createHash('sha256').update(bindBeleg).digest('hex');
  // Das periodische Daemon-Snapshot kann bei einem neuen Wrapper noch unterwegs sein.
  for (const pause of [0,250,750,2000,3000,5000]) {
    if (pause) await warte(pause);
    const { rows:[stand] } = await getPool().query<{gemeldet:boolean; aktiv:boolean; desktop_start:boolean}>(
      `SELECT EXISTS (SELECT 1 FROM cli_sitzungen WHERE sitzungs_id=$1) AS gemeldet,
        EXISTS (SELECT 1 FROM agent_identitaet_laeufe WHERE id=$2 AND identity_id=$3 AND status='aktiv') AS aktiv,
        EXISTS (SELECT 1 FROM specialist_jobs WHERE target_identity_id=$3 AND desktop_konto_id IS NOT NULL AND action='spawn' AND status='running') AS desktop_start`,
      [sitzungsId, laufId, identityId]);
    if (!stand.aktiv) return false;
    if (stand.gemeldet) {
      if (await fuehreCliBindungAus(konto,null,projekt,identityId,laufId,sitzungsId,hash)) return true;
      if (!stand.desktop_start) return false;
    }
  }
  return false;
}

async function fuehreCliBindungAus(konto: string | null, host: string | null, projekt: string | null,
  identityId: string, laufId: string, sitzungsId: string, hash: string): Promise<boolean> {
  try {
    const r = await getPool().query(
      `WITH bindung AS (
         UPDATE cli_sitzungen s SET lauf_id=l.id
         FROM agent_identitaet_laeufe l JOIN agent_identitaeten i ON i.id=l.identity_id
         WHERE s.sitzungs_id=$1 AND ($2::uuid IS NULL OR s.account_id=$2) AND ($3::text IS NULL OR s.host=$3)
           AND s.bind_hash=$4
           AND ($7::text IS NULL OR EXISTS (SELECT 1 FROM projects p
             WHERE p.name=$7 AND p.hostname=s.host AND p.enabled AND p.path NOT LIKE '/virtual/%')
             OR EXISTS (SELECT 1 FROM specialist_jobs j
               WHERE j.project=$7 AND i.project=$7 AND j.target_identity_id=i.id AND j.desktop_konto_id=s.account_id
                 AND j.args->>'target_hostname'=s.host AND j.result->>'pid'=s.pid::text
                 AND j.action='spawn' AND j.status='done' AND j.result->>'success'='true'
                 AND ((j.result->'desktop_sitzung'->>'sitzungs_id'=s.sitzungs_id
                    AND j.result->'desktop_sitzung'->>'boot'=s.boot::text
                    AND j.result->'desktop_sitzung'->>'prozess_start'=s.prozess_start)
                   OR (j.result->'desktop_sitzung' IS NULL AND j.completed_at>NOW()-interval '2 minutes'))))
           AND s.gueltig_bis>NOW() AND (s.lauf_id IS NULL OR s.lauf_id=l.id)
           AND i.id=$5 AND i.account_id=s.account_id AND i.status='aktiv'
           AND l.id=$6 AND l.status='aktiv'
         RETURNING i.id
       ), wasserstaende AS (
         INSERT INTO agent_zustell_wasserstaende(identity_id,weg,bis_id)
         SELECT id, 'chat', (SELECT COALESCE(MAX(m.id),0) FROM chat_messages m WHERE m.recipient_identity_id=b.id)
         FROM bindung b
         UNION ALL
         SELECT id, 'channel', (SELECT COALESCE(MAX(m.id),0) FROM specialist_channel_messages m
           JOIN agent_identitaet_channel_mitglieder k ON k.channel_id=m.channel_id
           WHERE k.identity_id=b.id AND m.created_at>=k.joined_at)
         FROM bindung b
         ON CONFLICT (identity_id,weg) DO NOTHING
       )
       SELECT id FROM bindung`,
      [sitzungsId, konto, host, hash, identityId, laufId, projekt]);
    return r.rowCount === 1;
  } catch (error) {
    // Zweite Sitzung konkurriert um die exklusive Laufbindung.
    if ((error as { code?: string }).code === '23505') return false;
    throw error;
  }
}

interface GebundeneCliSitzung extends CliSitzung {
  identity_id: string;
  host: string;
  aktiv: boolean;
  lauf_id: string;
  antwort_hinweis_gesendet: boolean;
}

export async function leseGebundeneCliSitzungen(identitaeten?: string | string[]): Promise<GebundeneCliSitzung[]> {
  try {
    const r = await getPool().query<GebundeneCliSitzung>(
      `SELECT i.id AS identity_id, s.host, s.sitzungs_id, s.pid, s.boot, s.prozess_start,
         s.gueltig_bis>NOW() AS aktiv, s.lauf_id, s.antwort_hinweis_am IS NOT NULL AS antwort_hinweis_gesendet
       FROM cli_sitzungen s JOIN agent_identitaet_laeufe l ON l.id=s.lauf_id
       JOIN agent_identitaeten i ON i.id=l.identity_id AND i.account_id=s.account_id
       WHERE i.status='aktiv' AND l.status='aktiv' AND ($1::text[] IS NULL OR i.id=ANY($1))`,
      [typeof identitaeten === 'string' ? [identitaeten] : identitaeten ?? null]);
    return r.rows;
  } catch (error) {
    // Übergang bei API-Update vor Einspielen der additiven Migration.
    if ((error as { code?: string }).code === '42P01') return [];
    throw error;
  }
}

