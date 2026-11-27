/**
 * MODUL: intern work_jobs_beenden (User 26.11.2026 21:30 + Praezisierungen 21:45): haengende work_jobs nachvollziehbar beenden.
 * URSACHE der Haenger: createWorkJobService().reclaim() wird nirgends periodisch aufgerufen (nur scripts/test-work-jobs-p20-t14.mjs).
 *   User-Entscheid: KEIN automatischer Aufruf - Beenden nur manuell ueber diese Aktion.
 * ABLAUF zweistufig (wie admin agenten_aufraeumen):
 *   1. Vorschau (Standard): Liste der Kandidaten + bestaetigung = Hash aus Filtern (work_kind, ids, minuten) UND den Kandidaten-IDs.
 *   2. ausfuehren:true nur mit dieser bestaetigung; aendert sich die Kandidatenliste dazwischen -> bestaetigung_veraltet, nichts geschieht.
 * KANDIDAT (nur wirklich haengend): state pending/leased/staged UND (lease_until bzw. deadline abgelaufen) UND seit mindestens
 *   `minuten` (Einstellwert, Parameter minuten bzw. Env SYNAPSE_WORK_JOBS_HAENGT_MINUTEN, Standard 10) kein Fortschritt (updated_at).
 *   Ein Auftrag mit GUELTIGER Lease (lease_until > jetzt) ist nie Kandidat.
 * BEENDEN = state 'expired', error_code 'lease_abgelaufen', Lease-Felder NULL. NIE DELETE. Je Auftrag work_job_audit
 *   (event 'manuell_beendet', detail {vorher, wer, rolle, identity_id, grund, bestaetigung}).
 * RECHTE ausfuehren: User und Koordinator (darfKoordinatorOderUser, Rolle aus dem Principal) ODER ein Agent mit ausdruecklicher
 *   Freigabe fuer seine Kennung: Profil-Schalter work_jobs_beenden mit ziel_ebene 'identitaet' (P22-T287, setzt User/Koordinator,
 *   Audit gesetzt_von/gesetzt_am), befristet auf SYNAPSE_WORK_JOBS_FREIGABE_STUNDEN (Standard 24) ab gesetzt_am. Alle anderen: nicht_erlaubt.
 *   Vorschau darf jeder.
 */
import { randomUUID, createHash } from 'node:crypto';
import { getPool } from '../db/client.js';
import { darfKoordinatorOderUser } from './rollen-pruefung.js';
import { aktuellerAgentPrincipal } from './agent-bezug.js';

export const WORK_JOBS_ACTIONS = ['work_jobs_beenden'] as const;
export type WorkJobsAction = (typeof WORK_JOBS_ACTIONS)[number];
export function istWorkJobsAction(action: string): action is WorkJobsAction {
  return (WORK_JOBS_ACTIONS as readonly string[]).includes(action);
}
export const WORK_JOBS_FREIGABE_FUNKTION = 'work_jobs_beenden';
export const WORK_JOBS_BESCHREIBUNG =
  'WORK_JOBS: work_jobs_beenden (work_kind, ids, minuten, ausfuehren, bestaetigung, grund): wirklich haengende work_jobs (pending/leased/' +
  'staged, Lease bzw. Frist abgelaufen UND seit minuten [Einstellwert, Standard 10; einstellen:true setzt ihn] kein Fortschritt; gueltige Lease nie). Vorschau liefert Liste + ' +
  'bestaetigung; ausfuehren:true nur mit dieser bestaetigung -> state expired, error_code lease_abgelaufen, nie loeschen, Audit. ' +
  'Ausfuehren: User, Koordinator oder Kennung mit Freigabe (Profil-Schalter work_jobs_beenden, ziel_ebene identitaet, befristet). ';
export const WORK_JOBS_PARAMETER: Record<string, unknown> = {
  work_kind: { type: 'string', description: 'work_jobs_beenden: nur dieser kind (z. B. pruefjob, embedding)' },
  minuten: { type: 'number', description: 'work_jobs_beenden: seit so vielen Minuten kein Fortschritt (ohne = Einstellwert, Standard 10); mit einstellen:true neuer Einstellwert' },
  einstellen: { type: 'boolean', description: 'work_jobs_beenden: Einstellwert minuten setzen (nur User/Koordinator, grund Pflicht)' },
};

const envZahl = (n: string, std: number): number => { const v = Number(process.env[n]); return Number.isFinite(v) && v > 0 ? v : std; };
export const haengtMinutenStandard = (): number => envZahl('SYNAPSE_WORK_JOBS_HAENGT_MINUTEN', 10);

/**
 * P24-T21: Mindestalter als Einstellwert in PG - selbe Tabelle/Muster wie die Schwelle des Warteschlangen-Altbestands
 * (warteschlangen_altbestand_einstellungen, name 'work_jobs_haengt_minuten', gesetzt_von/gesetzt_am/grund). Rangfolge:
 * Einstellung > Env SYNAPSE_WORK_JOBS_HAENGT_MINUTEN > 10. Tabelle fehlt -> Standard. Setzen nur User/Koordinator (einstellen:true).
 */
export const WORK_JOBS_MINUTEN_NAME = 'work_jobs_haengt_minuten';
export const WORK_JOBS_MINUTEN_MIN = 1;
export const WORK_JOBS_MINUTEN_MAX = 10080;
export async function leseWorkJobsMinuten(): Promise<{ minuten: number; quelle: 'standard' | 'env' | 'einstellung'; gesetzt_von: string | null; gesetzt_am: string | null }> {
  const env = Number(process.env.SYNAPSE_WORK_JOBS_HAENGT_MINUTEN);
  const basis = Number.isFinite(env) && env > 0
    ? { minuten: env, quelle: 'env' as const, gesetzt_von: null, gesetzt_am: null }
    : { minuten: 10, quelle: 'standard' as const, gesetzt_von: null, gesetzt_am: null };
  try {
    const r = await getPool().query<{ wert: unknown; gesetzt_von: string; gesetzt_am: Date }>(
      'SELECT wert, gesetzt_von, gesetzt_am FROM warteschlangen_altbestand_einstellungen WHERE name = $1', [WORK_JOBS_MINUTEN_NAME]);
    const z = r.rows[0];
    const n = Number(z?.wert);
    if (z && Number.isInteger(n) && n >= WORK_JOBS_MINUTEN_MIN && n <= WORK_JOBS_MINUTEN_MAX) {
      return { minuten: n, quelle: 'einstellung', gesetzt_von: z.gesetzt_von, gesetzt_am: new Date(z.gesetzt_am).toISOString() };
    }
  } catch { /* Tabelle fehlt (Schema alt): Standard */ }
  return basis;
}
export async function setzeWorkJobsMinuten(o: { minuten: unknown; grund: string; wer: string }): Promise<Record<string, unknown>> {
  const n = Number(o.minuten);
  if (!Number.isInteger(n) || n < WORK_JOBS_MINUTEN_MIN || n > WORK_JOBS_MINUTEN_MAX) {
    return { success: false, action: 'work_jobs_beenden', error: 'minuten_ungueltig', message: `minuten ganzzahlig ${WORK_JOBS_MINUTEN_MIN}..${WORK_JOBS_MINUTEN_MAX}` };
  }
  if (!o.grund || o.grund.trim().length < 10) return { success: false, action: 'work_jobs_beenden', error: 'grund_fehlt', message: 'grund mit mindestens 10 Zeichen' };
  await getPool().query(`INSERT INTO warteschlangen_altbestand_einstellungen(name, wert, gesetzt_von, grund) VALUES ($1, $2::jsonb, $3, $4)
    ON CONFLICT (name) DO UPDATE SET wert = EXCLUDED.wert, gesetzt_von = EXCLUDED.gesetzt_von, gesetzt_am = NOW(), grund = EXCLUDED.grund`,
    [WORK_JOBS_MINUTEN_NAME, JSON.stringify(n), o.wer, o.grund.trim()]);
  return { success: true, action: 'work_jobs_beenden', eingestellt: true, einstellung: await leseWorkJobsMinuten() };
}

export const WORK_JOBS_HAENGT_SQL = `state IN ('pending','leased','staged')
  AND NOT (lease_until IS NOT NULL AND lease_until > clock_timestamp())
  AND ((lease_until IS NOT NULL AND lease_until <= clock_timestamp()) OR (deadline IS NOT NULL AND deadline <= clock_timestamp()))
  AND updated_at <= clock_timestamp() - make_interval(mins => $3::int)`;

export function workJobsBestaetigung(f: { kind?: string; ids?: string[]; minuten: number }, jobIds: string[]): string {
  return createHash('sha256').update(JSON.stringify({ k: f.kind ?? null, i: [...(f.ids ?? [])].sort(), m: f.minuten, j: [...jobIds].sort() })).digest('hex').slice(0, 24);
}

/** Freigabe je Kennung: Profil-Schalter work_jobs_beenden mit ziel_ebene identitaet, aktiv, juenger als die Frist. */
export async function hatWorkJobsFreigabe(identityId: string | null | undefined, project: string | null | undefined): Promise<{ ok: boolean; grund: string }> {
  if (!identityId || !project) return { ok: false, grund: 'keine Kennung' };
  try {
    const { leseZielTreffer } = await import('./agent-profil-schalter-ziel.js');
    const t = await leseZielTreffer(WORK_JOBS_FREIGABE_FUNKTION, project, { identity_id: identityId });
    if (!t || t.ebene !== 'identitaet' || !t.aktiv) return { ok: false, grund: 'keine Freigabe fuer diese Kennung' };
    const stunden = envZahl('SYNAPSE_WORK_JOBS_FREIGABE_STUNDEN', 24);
    if (Date.now() - new Date(t.gesetzt_am).getTime() > stunden * 3_600_000) return { ok: false, grund: `Freigabe aelter als ${stunden} h (gesetzt ${t.gesetzt_am} von ${t.gesetzt_von})` };
    return { ok: true, grund: `Freigabe von ${t.gesetzt_von} am ${t.gesetzt_am}` };
  } catch (e) {
    return { ok: false, grund: `Freigabe nicht lesbar: ${(e as Error).message.slice(0, 120)}` };
  }
}

export async function workJobsBeenden(o: { kind?: string; ids?: string[]; minuten?: number; limit?: number; ausfuehren?: boolean;
  bestaetigung?: string; wer?: Record<string, unknown>; grund?: string }): Promise<Record<string, unknown>> {
  const limit = Math.min(Math.max(1, Math.trunc(o.limit ?? 200)), 1000);
  const einstellung = o.minuten === undefined ? await leseWorkJobsMinuten() : null;
  const minuten = Math.max(1, Math.trunc(o.minuten ?? einstellung?.minuten ?? haengtMinutenStandard()));
  const minutenQuelle = einstellung ? einstellung.quelle : 'parameter';
  const ids = o.ids && o.ids.length ? o.ids : null;
  const params: unknown[] = [o.kind ?? null, ids, minuten, limit];
  const filter = `${WORK_JOBS_HAENGT_SQL} AND ($1::text IS NULL OR kind=$1) AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))`;
  const pool = getPool();
  if (!o.ausfuehren) {
    const r = await pool.query(`SELECT id::text, kind, state, owner_node, lease_until, deadline, updated_at, created_at FROM work_jobs WHERE ${filter}
      ORDER BY created_at LIMIT $4`, params);
    const bestaetigung = workJobsBestaetigung({ kind: o.kind, ids: o.ids, minuten }, r.rows.map((z: { id: string }) => z.id));
    return { success: true, action: 'work_jobs_beenden', vorschau: true, minuten, minuten_quelle: minutenQuelle, anzahl: r.rows.length, jobs: r.rows, bestaetigung,
      hinweis: r.rows.length ? 'Ausfuehren mit denselben Filtern + ausfuehren:true + bestaetigung (+ grund). Nur User, Koordinator oder Kennung mit Freigabe.' : 'Keine haengenden Auftraege.' };
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query<{ id: string; kind: string; state: string; owner_node: string | null; lease_until: Date | null; deadline: Date | null; updated_at: Date }>(
      `SELECT id::text, kind, state, owner_node, lease_until, deadline, updated_at FROM work_jobs WHERE ${filter} ORDER BY created_at LIMIT $4 FOR UPDATE`, params);
    const jobIds = r.rows.map((z) => z.id);
    const soll = workJobsBestaetigung({ kind: o.kind, ids: o.ids, minuten }, jobIds);
    if (!o.bestaetigung || o.bestaetigung !== soll) {
      await client.query('ROLLBACK');
      return { success: false, action: 'work_jobs_beenden', error: o.bestaetigung ? 'bestaetigung_veraltet' : 'bestaetigung_fehlt',
        message: 'Erst Vorschau mit denselben Filtern holen und deren bestaetigung mitgeben (Kandidatenliste muss gleich sein).', anzahl: jobIds.length };
    }
    if (jobIds.length) {
      await client.query(`UPDATE work_jobs SET state='expired', error_code='lease_abgelaufen', owner_node=NULL, boot_generation=NULL,
        owner_auth_hash=NULL, claim_token=NULL, lease_until=NULL, staged_output_ref=NULL, updated_at=clock_timestamp() WHERE id = ANY($1::uuid[])`, [jobIds]);
      await client.query(`INSERT INTO work_job_audit(id,job_id,event,detail)
        SELECT x.id,x.job_id,'manuell_beendet',x.detail FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,job_id uuid,detail jsonb)`,
        [JSON.stringify(r.rows.map((z) => ({ id: randomUUID(), job_id: z.id, detail: { vorher: z, ...(o.wer ?? {}), grund: o.grund ?? null, bestaetigung: soll, aktion: 'intern work_jobs_beenden' } })))]);
    }
    await client.query('COMMIT');
    return { success: true, action: 'work_jobs_beenden', ausgefuehrt: true, beendet: jobIds.length, jobs: r.rows };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

export async function fuehreWorkJobsAus(action: WorkJobsAction, a: Record<string, unknown>, agentId?: string): Promise<Record<string, unknown>> {
  try {
    const ausfuehren = a.ausfuehren === true || a.ausfuehren === 'true';
    // P24-T21: Einstellwert Mindestalter setzen (nur User/Koordinator, grund Pflicht).
    if (a.einstellen === true || a.einstellen === 'true') {
      if (!darfKoordinatorOderUser(agentId)) return { success: false, action, error: 'nicht_erlaubt', message: 'einstellen nur fuer User oder Koordinator.' };
      return await setzeWorkJobsMinuten({ minuten: a.minuten, grund: typeof a.grund === 'string' ? a.grund : '', wer: agentId ?? 'unbekannt' });
    }
    const p = aktuellerAgentPrincipal() as { art?: string; identity_id?: string; rolle?: string; project?: string } | undefined;
    const wer: Record<string, unknown> = { wer: agentId ?? null, rolle: p?.rolle ?? null, identity_id: p?.identity_id ?? null };
    if (ausfuehren && !darfKoordinatorOderUser(agentId)) {
      const f = await hatWorkJobsFreigabe(p?.art === 'identity' ? p.identity_id : null, p?.project ?? (typeof a.project === 'string' ? a.project : null));
      if (!f.ok) return { success: false, action, error: 'nicht_erlaubt', message: `ausfuehren nur fuer User, Koordinator oder Kennung mit Freigabe (Profil-Schalter ${WORK_JOBS_FREIGABE_FUNKTION}, ziel_ebene identitaet): ${f.grund}. Vorschau ist fuer alle erlaubt.` };
      wer.freigabe = f.grund;
    }
    const kind = typeof a.work_kind === 'string' && a.work_kind.trim() ? a.work_kind.trim() : undefined;
    const roh = Array.isArray(a.ids) ? a.ids : typeof a.ids === 'string' ? a.ids.split(',') : [];
    const ids = roh.map((x) => String(x).trim()).filter((x) => /^[0-9a-f-]{36}$/i.test(x));
    if (roh.length && ids.length !== roh.length) return { success: false, action, error: 'ids_ungueltig', message: 'ids muessen volle UUIDs sein.' };
    const minuten = typeof a.minuten === 'number' ? a.minuten : undefined;
    const limit = typeof a.limit === 'number' ? a.limit : undefined;
    const bestaetigung = typeof a.bestaetigung === 'string' ? a.bestaetigung : undefined;
    const grund = typeof a.grund === 'string' ? a.grund : undefined;
    return await workJobsBeenden({ kind, ids, minuten, limit, ausfuehren, bestaetigung, wer, grund });
  } catch (e) {
    return { success: false, action, error: 'work_jobs_fehler', message: (e as Error).message.slice(0, 300) };
  }
}
