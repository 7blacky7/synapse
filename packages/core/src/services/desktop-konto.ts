import { getPool } from '../db/client.js';
import { istVirtuellesProjekt } from './virtuelle-projekte.js';
import { accountsErzwungen, aktuellerAccountZugang, BESTANDS_ACCOUNT_ID } from './auth-account.js';

export function desktopKontoAusAufruf(): string | null {
  return aktuellerAccountZugang()?.accountId ?? (accountsErzwungen() ? null : BESTANDS_ACCOUNT_ID);
}

const berechtigtePc = `SELECT b.hostname, t.token_hash, t.last_used_at
  FROM daemon_restore_host_bindings b
  JOIN auth_tokens t ON t.token_hash=b.token_hash
  JOIN auth_accounts a ON a.id=t.account_id AND NOT a.gesperrt
  WHERE t.account_id=$1 AND t.kind='service' AND (t.scope='daemon' OR t.scope LIKE 'daemon:%')
    AND (t.expires_at IS NULL OR t.expires_at>NOW())`;

export async function meldeDesktopKontoAbruf(accountId: string, host: string, tokenHash: string): Promise<boolean> {
  const r = await getPool().query(`INSERT INTO desktop_konto_abrufe(account_id,hostname,token_hash,zuletzt)
    SELECT $1,pc.hostname,pc.token_hash,NOW() FROM (${berechtigtePc}) pc WHERE pc.hostname=$2 AND pc.token_hash=$3
    ON CONFLICT (account_id,hostname,token_hash) DO UPDATE SET zuletzt=EXCLUDED.zuletzt`, [accountId,host,tokenHash]);
  return (r.rowCount ?? 0) > 0;
}

export async function desktopKontoAbrufFrisch(accountId: string, host: string): Promise<boolean> {
  const r = await getPool().query(`SELECT 1 FROM (${berechtigtePc}) pc
    JOIN desktop_konto_abrufe d ON d.account_id=$1 AND d.hostname=pc.hostname AND d.token_hash=pc.token_hash
    WHERE pc.hostname=$2 AND d.zuletzt>NOW()-interval '70 seconds' LIMIT 1`, [accountId,host]);
  return !!r.rows.length;
}

const projektHatKontoIdentitaet = `EXISTS (SELECT 1 FROM agent_identitaeten i
  WHERE i.project=p.name AND i.account_id=$1 AND i.status='aktiv')`;

const desktopProjektZugeordnet = `(${projektHatKontoIdentitaet} OR ($3
  AND EXISTS (SELECT 1 FROM (${berechtigtePc}) pc WHERE pc.hostname=p.hostname)
  AND NOT EXISTS (SELECT 1 FROM agent_identitaeten fremd
    WHERE fremd.project=p.name AND fremd.account_id<>$1 AND fremd.status='aktiv')))`;

function desktopBestandsZuordnung(accountId: string): boolean {
  return accountId === BESTANDS_ACCOUNT_ID && !accountsErzwungen();
}

/** Bestands- und Kontorechte gelten nur für konkrete Desktop-Starts in diesem Konto. */
export async function desktopProjektImKonto(project:string,konto:string): Promise<boolean> {
  if (istVirtuellesProjekt(project)) return false;
  const r = await getPool().query(`SELECT 1 FROM projects p
    WHERE p.name=$2 AND p.enabled AND ${desktopProjektZugeordnet} LIMIT 1`,
    [konto, project, desktopBestandsZuordnung(konto)]);
  return !!r.rows.length;
}

export async function desktopStartKontoRolle(token:string,project:string,aktion:unknown,e:Record<string,unknown>) {
  const accountId = desktopKontoAusAufruf();
  if (!accountId || istVirtuellesProjekt(project)) return null;
  if (aktion === 'bestaetigen') {
    if (typeof e.id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(e.id)) return null;
    const r = await getPool().query(`SELECT 1 FROM agenten_start_bestaetigungen
      WHERE id=$1 AND projekt=$2 AND bestaetigt_am IS NULL AND gueltig_bis>NOW() AND jsonb_array_length(agents)>0
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(agents) s WHERE s->>'startart' IS DISTINCT FROM 'desktop_cli')`,[e.id,project]);
    if (!r.rows.length) return null;
  } else {
    if (aktion !== 'spawn' && aktion !== 'spawn_batch') return null;
    const eintraege = e.agents ?? (aktion === 'spawn_batch' ? e.specialists : [e]);
    if (!Array.isArray(eintraege) || !eintraege.length ||
        eintraege.some(v => !v || typeof v !== 'object' || v.startart !== 'desktop_cli')) return null;
  }
  const r = await getPool().query<{rolle:'main'|'koordinator'}>(
    `SELECT i.rolle FROM agent_identitaeten i JOIN agent_identitaet_tokens k ON k.identity_id=i.id
      JOIN auth_accounts a ON i.account_id=a.id AND NOT a.gesperrt
     WHERE k.token_offen=$4 AND i.account_id=$1 AND i.status='aktiv'
       AND i.rolle IN ('main','koordinator') AND k.widerrufen_am IS NULL AND (k.gueltig_bis IS NULL OR k.gueltig_bis>NOW())
       AND EXISTS (SELECT 1 FROM projects p WHERE p.name=$2 AND p.enabled AND ${desktopProjektZugeordnet})
       LIMIT 1`, [accountId, project, desktopBestandsZuordnung(accountId), token]);
  return r.rows[0]?.rolle ?? null;
}

export async function listeDesktopKontoDaemons() {
  const accountId = desktopKontoAusAufruf();
  if (!accountId) return [];
  const r = await getPool().query<{hostname:string; projects:number; lastSeen:string|null; desktop_konto:boolean}>(
    `WITH pcs AS (${berechtigtePc}), konto_pc AS (
       SELECT pc.hostname,max(pc.last_used_at)::text AS "lastSeen",
              COALESCE(bool_or(d.zuletzt>NOW()-interval '70 seconds'),false) AS desktop_konto
       FROM pcs pc LEFT JOIN desktop_konto_abrufe d ON d.account_id=$1 AND d.hostname=pc.hostname AND d.token_hash=pc.token_hash
       GROUP BY pc.hostname
     ), alte AS (
       SELECT p.hostname, count(*)::int AS projects, max(p.last_access)::text AS "lastSeen"
       FROM projects p WHERE p.path NOT LIKE '/virtual/%' AND (NOT $2 OR ${projektHatKontoIdentitaet})
       GROUP BY p.hostname
     )
     SELECT COALESCE(k.hostname,p.hostname) AS hostname,COALESCE(p.projects,0) AS projects,
            COALESCE(k."lastSeen",p."lastSeen") AS "lastSeen",COALESCE(k.desktop_konto,false) AS desktop_konto
     FROM konto_pc k FULL JOIN alte p ON k.hostname=p.hostname
     WHERE k.hostname IS NOT NULL OR NOT $2
     ORDER BY "lastSeen" DESC NULLS LAST,hostname`, [accountId,accountsErzwungen()]);
  return r.rows;
}
