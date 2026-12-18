import { getPool } from '../db/client.js';
import { isDaemonAliveForProject } from './daemon-heartbeat.js';
import { accountsErzwungen, aktuellerAccountZugang } from './auth-account.js';

export interface DaemonProjektZiel {
  hostname: string;
  path: string;
}

export class DaemonZielhostFehler extends Error {
  constructor(public readonly code: 'hostname_ungueltig' | 'zielhost_widerspruch' | 'projekt_nicht_auf_diesem_host' | 'projekt_host_uneindeutig' | 'fremd_shell_verboten' | 'kein_pc_daemon' | 'agent_zielhost_unbekannt',
              public readonly statusCode: number, message: string = code) {
    super(message);
    this.name = 'DaemonZielhostFehler';
  }
}

/** Desktop-Ziel mit eigener Konto-Queue. Andere Daemon-Aufträge bleiben projektgebunden. */
export async function daemonDesktopZiel(project: string, hostname: string) {
  const { desktopKontoAusAufruf, desktopKontoAbrufFrisch, desktopProjektImKonto } = await import('./desktop-konto.js');
  const konto = desktopKontoAusAufruf();
  const { rows } = await getPool().query<{path:string}>(
    "SELECT path FROM projects WHERE name=$1 AND hostname=$2 AND enabled AND path NOT LIKE '/virtual/%'", [project,hostname]);
  if (konto && await desktopKontoAbrufFrisch(konto,hostname) && await desktopProjektImKonto(project,konto)) {
    if (!rows[0]) return {hostname,path:null,konto, kontoTray:true};
    const lokal = await daemonProjektZiel(project,{hostname,heartbeatPruefen:true});
    return lokal && {...lokal,kontoTray:true};
  }
  return daemonProjektZiel(project,{hostname,heartbeatPruefen:true});
}

export async function daemonProjektZiel(project: string, o: {
  hostname?: unknown;
  actorIdentityId?: string | null;
  zielAgent?: { identityId: string | null; name?: string };
  heartbeatPruefen?: boolean;
} = {}): Promise<DaemonProjektZiel | null> {
  const explizit = o.hostname;
  if (explizit !== undefined && (typeof explizit !== 'string' || !explizit || explizit.length > 200 || /[\s/\\\x00]/.test(explizit))) {
    throw new DaemonZielhostFehler('hostname_ungueltig', 400);
  }
  const pool = getPool();
  const { rows } = await pool.query<DaemonProjektZiel>(
    `SELECT hostname,path FROM projects
       WHERE name=$1 AND enabled AND path NOT LIKE '/virtual/%'
         ORDER BY hostname`, [project],
  );
  if (!rows.length) {
    if (explizit !== undefined || o.zielAgent || accountsErzwungen()) {
      throw new DaemonZielhostFehler('projekt_nicht_auf_diesem_host', 409);
    }
    if (o.heartbeatPruefen) throw new DaemonZielhostFehler('kein_pc_daemon', 409, 'Kein PC-Daemon für dieses Projekt erreichbar.');
    return null;
  }
  const identitaet = o.zielAgent?.identityId ?? (o.zielAgent ? null : o.actorIdentityId);
  const name = o.zielAgent?.name;
  const ort = (o.zielAgent || (explizit === undefined && rows.length > 1)) && (identitaet || name)
    ? await pool.query<{ start_ziel: string }>(
      `SELECT start_ziel FROM agent_identitaeten
        WHERE project=$1 AND status='aktiv' AND start_ort='daemon' AND start_ort_quelle='specialist_jobs:claim'
          AND (CASE WHEN $2::text IS NOT NULL THEN id=$2 ELSE agent_id=$3 END)
        LIMIT 2`,
      [project, identitaet ?? null, name ?? null],
    ) : null;
  const belegterHost = ort?.rows.length === 1 ? ort.rows[0].start_ziel : undefined;
  if (o.zielAgent && belegterHost && explizit !== undefined && belegterHost !== explizit) {
    throw new DaemonZielhostFehler('zielhost_widerspruch', 409, 'Der Zielagent läuft auf einem anderen gebundenen Rechner.');
  }
  if (o.zielAgent && !belegterHost && explizit === undefined && rows.length > 1) {
    throw new DaemonZielhostFehler('agent_zielhost_unbekannt', 409, 'Der Rechner des Zielagenten ist nicht belegt. Gib hostname an.');
  }
  const zielHost = belegterHost ?? explizit ?? (rows.length === 1 ? rows[0].hostname : undefined);
  if (!zielHost) {
    const hostListe = accountsErzwungen() ? '' : ' Gebundene Rechner: ' + rows.map(row => row.hostname).join(', ') + '.';
    throw new DaemonZielhostFehler('projekt_host_uneindeutig', 409, 'Der Rechner des Aufrufers ist nicht belegt. Gib hostname an.' + hostListe);
  }
  const ziel = rows.find(row => row.hostname === zielHost);
  if (!ziel) throw new DaemonZielhostFehler('projekt_nicht_auf_diesem_host', 409);
  if (accountsErzwungen()) {
    const account = aktuellerAccountZugang();
    if (!account) throw new DaemonZielhostFehler('fremd_shell_verboten', 403);
    const { rows: freigabe } = await pool.query<{ erlaubt: boolean }>(
      `SELECT COALESCE(bool_and(t.account_id IS NOT DISTINCT FROM $2::uuid),false) AS erlaubt
         FROM daemon_restore_host_bindings b JOIN auth_tokens t ON t.token_hash=b.token_hash
        WHERE b.hostname=$1 AND t.kind='service' AND (t.scope='daemon' OR t.scope LIKE 'daemon:%')
          AND (t.expires_at IS NULL OR t.expires_at>NOW())`, [ziel.hostname, account.accountId],
    );
    // Eine Projektfreigabe enthält keine Freigabe zur Fern-Shell. Geräte-Grants folgen in P31.
    if (!freigabe[0]?.erlaubt) throw new DaemonZielhostFehler('fremd_shell_verboten', 403);
  }
  if (o.heartbeatPruefen && !(await isDaemonAliveForProject(project, ziel.hostname))) {
    throw new DaemonZielhostFehler('kein_pc_daemon', 409, 'Der PC-Daemon auf ' + ziel.hostname + ' ist für dieses Projekt nicht erreichbar.');
  }
  return ziel;
}
