/**
 * P24-T17 (User 26.11.2026, Koordinator-Go): Nutzlast der work_jobs - allgemein fuer alle Auftragsarten (pruefjob jetzt,
 * embedding_wissen/embedding_suche spaeter). work_jobs fuehrt nur Referenzen (ApiObjektReferenz); Inhalt und Ergebnis
 * liegen hier (Tabelle work_job_nutzlast, gzip, sha256 ueber das JSON).
 *
 * REFERENZ: {scope:'work_job_nutzlast', id:<uuid>, revision:'1', sha256}. Eingabe entsteht VOR dem Einreihen (job_id NULL),
 *   verknuepfeNutzlast setzt danach die job_id. Ausgabe legt der Knoten mit gueltigem Claim ab (job_id gesetzt).
 * GRENZE: SYNAPSE_WORK_NUTZLAST_MAX_MB (Standard 64, unkomprimiertes JSON) -> NutzlastFehler 'nutzlast_zu_gross'.
 * AUFRAEUMEN: raeumeNutzlastAuf loescht Nutzlast abgeschlossener/abgelaufener Auftraege nach
 *   SYNAPSE_WORK_NUTZLAST_HALTEN_MIN (Standard 30) und nie verknuepfte Eingaben nach 60 min.
 * ZUGRIFF der Knoten nur mit gueltigem Lease (nutzlastLeaseGueltig: Besitzer, Boot, Token-Hash, claimToken, lease_until).
 * SCHALTER: knotenAuftragSchalter liest Produkt-Schalter aus PG (pruefknoten, pruefcontainer_server_aus; Lesefehler -> AUS).
 */
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { getPool } from '../db/client.js';
import type { ApiObjektReferenz } from '../vertrag/api-vertrag.js';

export const NUTZLAST_SCOPE = 'work_job_nutzlast';

interface Q { query<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, v?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }> }

export class NutzlastFehler extends Error {
  constructor(readonly code: string, meldung?: string) { super(meldung ?? code); this.name = 'NutzlastFehler'; }
}

const envZahl = (name: string, std: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : std;
};

/** Groessengrenze des unkomprimierten JSON in Bytes. */
export function nutzlastMaxBytes(): number {
  return Math.round(envZahl('SYNAPSE_WORK_NUTZLAST_MAX_MB', 64) * 1024 * 1024);
}

export async function speichereNutzlast(daten: unknown, opt: { richtung: 'eingabe' | 'ausgabe'; jobId?: string | null }, db: Q = getPool() as unknown as Q): Promise<ApiObjektReferenz> {
  const json = Buffer.from(JSON.stringify(daten ?? null), 'utf8');
  if (json.length > nutzlastMaxBytes()) {
    throw new NutzlastFehler('nutzlast_zu_gross', `${json.length} Bytes > ${nutzlastMaxBytes()} (SYNAPSE_WORK_NUTZLAST_MAX_MB)`);
  }
  const sha256 = createHash('sha256').update(json).digest('hex');
  const id = randomUUID();
  await db.query('INSERT INTO work_job_nutzlast(id,job_id,richtung,inhalt,bytes,sha256) VALUES($1,$2::uuid,$3,$4,$5,$6)',
    [id, opt.jobId ?? null, opt.richtung, gzipSync(json), json.length, sha256]);
  return { scope: NUTZLAST_SCOPE, id, revision: '1', sha256 };
}

export async function verknuepfeNutzlast(ref: ApiObjektReferenz, jobId: string, db: Q = getPool() as unknown as Q): Promise<boolean> {
  const r = await db.query('UPDATE work_job_nutzlast SET job_id=$2::uuid WHERE id=$1::uuid AND job_id IS NULL', [ref.id, jobId]);
  return (r.rowCount ?? 0) > 0;
}

export async function leseNutzlast(ref: ApiObjektReferenz, db: Q = getPool() as unknown as Q): Promise<unknown> {
  if (ref.scope !== NUTZLAST_SCOPE) throw new NutzlastFehler('nutzlast_scope', `scope ${ref.scope}`);
  const r = await db.query<{ inhalt: Buffer; sha256: string }>('SELECT inhalt, sha256 FROM work_job_nutzlast WHERE id=$1::uuid', [ref.id]);
  const z = r.rows[0];
  if (!z) throw new NutzlastFehler('nutzlast_fehlt');
  const json = gunzipSync(z.inhalt);
  const sha = createHash('sha256').update(json).digest('hex');
  if (sha !== z.sha256 || sha !== ref.sha256) throw new NutzlastFehler('nutzlast_sha');
  return JSON.parse(json.toString('utf8'));
}

/** Gehoert die Referenz zu diesem Auftrag und dieser Richtung (Hooks inputStillCurrent/outputIsStaged)? */
export async function nutzlastPasst(ref: ApiObjektReferenz, opt: { jobId: string; richtung: 'eingabe' | 'ausgabe' }, db: Q = getPool() as unknown as Q): Promise<boolean> {
  if (ref.scope !== NUTZLAST_SCOPE) return false;
  const r = await db.query('SELECT 1 FROM work_job_nutzlast WHERE id=$1::uuid AND sha256=$2 AND richtung=$3 AND (job_id=$4::uuid OR job_id IS NULL)',
    [ref.id, ref.sha256, opt.richtung, opt.jobId]);
  return r.rows.length > 0;
}

/** Gueltiger Lease des aufrufenden Knotens? Rueckgabe input_ref des Auftrags, sonst null. */
export async function nutzlastLeaseGueltig(a: { jobId: string; nodeId: string; bootGeneration: string; authHash: string; claimToken: string },
  db: Q = getPool() as unknown as Q): Promise<{ input_ref: ApiObjektReferenz; kind: string; scope: string } | null> {
  const r = await db.query<{ input_ref: ApiObjektReferenz; kind: string; scope: string }>(
    `SELECT input_ref,kind,scope FROM work_jobs WHERE id=$1::uuid AND owner_node=$2 AND boot_generation=$3::uuid AND owner_auth_hash=$4
       AND claim_token=$5::uuid AND state IN ('leased','staged') AND lease_until>clock_timestamp()`,
    [a.jobId, a.nodeId, a.bootGeneration, a.authHash, a.claimToken]);
  return r.rows[0] ?? null;
}

/** Aufraeumen: Nutzlast abgeschlossener/abgelaufener Auftraege und nie verknuepfte Eingaben. Wirft nie. */
export async function raeumeNutzlastAuf(db: Q = getPool() as unknown as Q): Promise<number> {
  try {
    const r = await db.query(
      `DELETE FROM work_job_nutzlast n
        WHERE (n.job_id IS NULL AND n.erstellt_am < now() - interval '60 minutes')
           OR EXISTS (SELECT 1 FROM work_jobs j WHERE j.id = n.job_id
                        AND j.state IN ('completed','failed','cancelled','expired')
                        AND j.updated_at < now() - make_interval(mins => $1))`,
      [Math.round(envZahl('SYNAPSE_WORK_NUTZLAST_HALTEN_MIN', 30))]);
    return r.rowCount ?? 0;
  } catch (err) {
    console.error('[work-job-nutzlast] Aufraeumen fehlgeschlagen:', err instanceof Error ? err.message : err);
    return 0;
  }
}

/**
 * P24-T18 Folge (User 26.11.2026 21:00): Server-aus-Schalter fuer Container der API auf ihrem lokalen Docker.
 * workspace_server_aus: global ODER projekt (global ist radikal: AN sperrt alle Projekte, ein Projekt-AUS hebt es nicht auf).
 * reverse_server_aus: nur global. Lesefehler -> false (Bestand).
 */
export async function serverAusSchalter(funktion: 'workspace_server_aus' | 'reverse_server_aus', project: string | null = null): Promise<{ aus: boolean; ebene: 'global' | 'projekt' | null }> {
  try {
    const { leseProfilProduktSchalterGepuffert } = await import('./agent-profil-schalter.js');
    if ((await leseProfilProduktSchalterGepuffert(funktion, null)).aktiv === true) return { aus: true, ebene: 'global' };
    if (project && funktion === 'workspace_server_aus' && (await leseProfilProduktSchalterGepuffert(funktion, project)).aktiv === true) return { aus: true, ebene: 'projekt' };
    return { aus: false, ebene: null };
  } catch {
    return { aus: false, ebene: null };
  }
}

/** Produkt-Schalter der Knoten-Auftraege (PG, global). Lesefehler -> false. */
export async function knotenAuftragSchalter(funktion: 'pruefknoten' | 'pruefcontainer_server_aus' | 'embedding_knoten_auftrag' | 'runtime_server_aus' | 'runtime_knoten' | 'tray_endpunkt_auftrag'): Promise<boolean> {
  try {
    const { leseProfilProduktSchalterGepuffert } = await import('./agent-profil-schalter.js');
    return (await leseProfilProduktSchalterGepuffert(funktion, null)).aktiv === true;
  } catch {
    return false;
  }
}
