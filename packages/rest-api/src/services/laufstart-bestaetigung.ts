import { createHash, randomUUID } from 'node:crypto';
import { getPool } from '@synapse/core';

export class LaufstartFehler extends Error {
  constructor(public readonly code: string, public readonly status = 400) { super(code); }
}

export function laufstartAufrufer(authorization: string | undefined, route: 'main-cli' | 'api-laufwahl', identityId?: string): string {
  if (!authorization || !/^Bearer\s+\S+$/i.test(authorization)) throw new LaufstartFehler('start_aufrufer_nicht_authentifiziert',401);
  return route + ':' + createHash('sha256').update(JSON.stringify([authorization,identityId ?? null])).digest('hex');
}

export async function laufstartVorschau(aufrufer: string, projekt: string, auftrag: Record<string, unknown>, vorschau: Record<string, unknown>) {
  const id = randomUUID();
  const r = await getPool().query<{gueltig_bis: Date}>(
    `WITH abgelaufen AS (
       UPDATE agenten_start_bestaetigungen SET agents=NULL WHERE agents IS NOT NULL AND gueltig_bis<=NOW()
     )
     INSERT INTO agenten_start_bestaetigungen(id,projekt,aufrufer,agents,gueltig_bis)
     VALUES($1,$2,$3,$4::jsonb,NOW()+interval '10 minutes') RETURNING gueltig_bis`,
    [id,projekt,aufrufer,JSON.stringify(auftrag)]);
  return { success:true, gestartet:false, stufe:'rueckfrage', bestaetigung_id:id,
    gueltig_bis:r.rows[0].gueltig_bis, vorschau, fall_skill:'fall-agent-start-startart' };
}

export async function bestaetigeLaufstart(aufrufer: string, body: Record<string, unknown>) {
  if (Object.keys(body).some(k => k !== 'action' && k !== 'id' && k !== 'grund'))
    throw new LaufstartFehler('bestaetigung_enthaelt_startdaten');
  const id = body.id;
  const grund = typeof body.grund === 'string' ? body.grund.trim() : '';
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    throw new LaufstartFehler('bestaetigung_ungueltig');
  if (grund.length < 10 || grund.length > 1000) throw new LaufstartFehler('grund_ungueltig');
  const r = await getPool().query<{auftrag:Record<string, unknown>}>(
    `WITH offen AS (
       SELECT id,agents FROM agenten_start_bestaetigungen
       WHERE id=$1 AND aufrufer=$2 AND bestaetigt_am IS NULL AND gueltig_bis>NOW() FOR UPDATE
     )
     UPDATE agenten_start_bestaetigungen b SET bestaetigt_am=NOW(), agents=NULL, grund=$3
     FROM offen WHERE b.id=offen.id RETURNING offen.agents AS auftrag`,[id,aufrufer,grund]);
  if (!r.rows[0]) throw new LaufstartFehler('bestaetigung_unbekannt_oder_abgelaufen',409);
  return { id, grund, auftrag:r.rows[0].auftrag };
}
