import type {PoolClient} from 'pg';
import {getPool} from '../db/client.js';
import {DAEMON_HEARTBEAT_ALIVE_SEC} from './daemon-heartbeat.js';
import type {BestaetigterAufrufKontext} from './agent-token-tools.js';
import {accountsErzwungen, BESTANDS_ACCOUNT_ID} from './auth-account.js';
import {
  leseTeilprojektDatei, leseTeilprojektVorschau,
  type TeilprojektAuswahl, type TeilprojektDatei,
} from './teilprojekt-auszug.js';

type Db = Pick<PoolClient, 'query'>;
type Ausweis = Pick<BestaetigterAufrufKontext, 'identity_id' | 'context_epoch' | 'project'>;
export interface TeilprojektAkteur { ausweis: Ausweis; accountId: string }
interface GeprueftesZiel { projekt: string; hostname: string }
interface GepruefterDaemon { hostname: string; daemonId: string; tokenHash: string }
interface Quellenachweis { quellprojekt: string; heimatprojekt: string; identity_id: string; account_id: string }
type PruefeQuellzugang = (nachweis: Quellenachweis) => Promise<boolean>;
interface GebundeneAuswahl extends Quellenachweis { id: string; eintraege: TeilprojektDatei[] }

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export class TeilprojektFreigabeFehler extends Error {
  constructor(readonly code: 'freigabe_verboten' | 'freigabe_ziel_nicht_eindeutig' | 'teilprojekt_vertrag_fehlt' | 'freigabe_abgelaufen' | 'teilprojekt_leer' | 'pfad_nicht_freigegeben',
    readonly httpStatus: number, message = code as string) {
    super(message);
    this.name = 'TeilprojektFreigabeFehler';
  }
}

// Q3/E7: Letzter authentifizierter Abruf je Host und Token, auch beim Rückzug.
// Nach Neustart der API muss der Daemon sich erst wieder melden.
const vertraege = new Map<string, {projekte: Set<string>; bis: number}>();
const vertragsSchluessel = (host: string, hash: string) => JSON.stringify([host, hash]);
export function merkeTeilprojektVertrag(host: string, projekte: string[], tokenHash?: string, aktiv = true): void {
  if (!tokenHash) return;
  const key = vertragsSchluessel(host, tokenHash);
  if (!aktiv) { vertraege.delete(key); return; }
  const jetzt = Date.now();
  for (const [name, v] of vertraege) if (v.bis <= jetzt) vertraege.delete(name);
  vertraege.set(key, {projekte: new Set(projekte), bis: jetzt + DAEMON_HEARTBEAT_ALIVE_SEC * 1000});
}

/** Vor INSERT, innerhalb derselben Transaktion. Die Bindung prüft danach noch einmal alle Bedingungen. */
export async function pruefeTeilprojektVertrag(db: Db, id: string, akteur: TeilprojektAkteur): Promise<void> {
  pruefeId(id);
  const {rows} = await db.query<{zielhost: string; ausfuehrungsprojekt: string; daemon_token_hash: string; gueltig: boolean}>(
    `SELECT zielhost, ausfuehrungsprojekt, daemon_token_hash, gueltig_bis > statement_timestamp() AS gueltig
       FROM teilprojekt_freigaben
      WHERE id=$1 AND identity_id=$2 AND context_epoch=$3 AND account_id=$4 AND shell_job_id IS NULL
      FOR UPDATE`, [id, akteur.ausweis.identity_id, akteur.ausweis.context_epoch, akteur.accountId]);
  const f = rows[0];
  if (!f) throw new TeilprojektFreigabeFehler('freigabe_verboten', 403);
  if (!f.gueltig) throw new TeilprojektFreigabeFehler('freigabe_abgelaufen', 410);
  const vertrag = vertraege.get(vertragsSchluessel(f.zielhost, f.daemon_token_hash));
  if (!vertrag || vertrag.bis <= Date.now() ||
      !vertrag.projekte.has(f.ausfuehrungsprojekt)) {
    throw new TeilprojektFreigabeFehler('teilprojekt_vertrag_fehlt', 409, 'Keine aktuelle Meldung des Teilprojekt-Vertrags vom Zielrechner.');
  }
}

function pruefeId(id: string) {
  if (!UUID.test(id)) throw new TeilprojektFreigabeFehler('freigabe_verboten', 403);
}

function bestandBeiAltemKontobetrieb() {
  return accountsErzwungen() ? null : BESTANDS_ACCOUNT_ID;
}

/** Nur ein bestätigter Ausweis im Quellprojekt und ein zuvor geprüftes Shell-Ziel dürfen hierher gelangen. */
export async function erstelleTeilprojektFreigabe(o: {
  quellprojekt: string; ziel: GeprueftesZiel; akteur: TeilprojektAkteur; auswahl: TeilprojektAuswahl;
}, pruefeQuellzugang: PruefeQuellzugang, db: Db = getPool()) {
  const {quellprojekt, ziel, akteur, auswahl} = o;
  const {ausweis, accountId} = akteur;
  if (!await pruefeQuellzugang({quellprojekt, heimatprojekt: ausweis.project, identity_id: ausweis.identity_id, account_id: accountId})) {
    throw new TeilprojektFreigabeFehler('freigabe_verboten', 403);
  }

  const vorschau = await leseTeilprojektVorschau(quellprojekt, auswahl, db);
  if (!vorschau.eintraege.length) throw new TeilprojektFreigabeFehler('teilprojekt_leer', 422);

  const {rows} = await db.query<{id: string; gueltig_bis: Date}>(`
    WITH abgelaufen AS (
      DELETE FROM teilprojekt_freigaben WHERE gueltig_bis <= statement_timestamp()
    ), tokens AS (
      SELECT t.token_hash
        FROM auth_tokens t JOIN daemon_restore_host_bindings b USING (token_hash)
       WHERE b.hostname = $4 AND t.kind = 'service'
         AND (t.scope = 'daemon' OR t.scope LIKE 'daemon:%')
         AND (t.expires_at IS NULL OR t.expires_at > statement_timestamp())
         AND COALESCE(t.account_id, $8::uuid) = $5::uuid
       LIMIT 2
    )
    INSERT INTO teilprojekt_freigaben
      (identity_id, context_epoch, account_id, quellprojekt, ausfuehrungsprojekt, zielhost, daemon_token_hash, eintraege, gueltig_bis)
    SELECT i.id, i.context_epoch, a.id, $3, $6, $4, t.token_hash, $7::jsonb, statement_timestamp() + interval '10 minutes'
      FROM agent_identitaeten i JOIN auth_accounts a ON COALESCE(i.account_id, $8::uuid) = a.id CROSS JOIN tokens t
     WHERE i.id = $1 AND i.context_epoch = $2 AND i.status = 'aktiv' AND i.project = $9
       AND a.id = $5 AND NOT a.gesperrt AND (SELECT count(*) FROM tokens) = 1
       AND EXISTS (SELECT 1 FROM projects p WHERE p.name = $3 AND p.enabled)
       AND EXISTS (SELECT 1 FROM projects p WHERE p.name = $6 AND p.enabled AND p.hostname = $4 AND p.path NOT LIKE '/virtual/%')
    RETURNING id, gueltig_bis`,
    [ausweis.identity_id, ausweis.context_epoch, quellprojekt, ziel.hostname,
      accountId, ziel.projekt, JSON.stringify(vorschau.eintraege), bestandBeiAltemKontobetrieb(), ausweis.project],
  );
  if (!rows.length) throw new TeilprojektFreigabeFehler('freigabe_ziel_nicht_eindeutig', 403);
  return {...vorschau, freigabe_id: rows[0].id, gueltig_bis: rows[0].gueltig_bis};
}

/** Im selben DB-Client und derselben Transaktion wie das Einreihen des frischen Shell-Jobs aufrufen. */
export async function bindeTeilprojektFreigabeAnJob(db: Db, o: {
  freigabeId: string; jobId: string; akteur: TeilprojektAkteur;
}): Promise<void> {
  const {freigabeId, jobId, akteur: {ausweis, accountId}} = o;
  pruefeId(freigabeId);
  pruefeId(jobId);
  const r = await db.query(`
    UPDATE teilprojekt_freigaben f SET shell_job_id = j.id
      FROM shell_jobs j, agent_identitaeten i, auth_accounts a
     WHERE f.id = $1 AND j.id = $2 AND j.teilprojekt_freigabe_id = f.id AND f.shell_job_id IS NULL
       AND f.identity_id = $3 AND f.context_epoch = $4 AND f.account_id = $5
       AND i.id = f.identity_id AND i.context_epoch = f.context_epoch AND i.status = 'aktiv' AND i.project = $6
       AND a.id = f.account_id AND NOT a.gesperrt AND COALESCE(i.account_id, $7::uuid) = a.id
       AND f.ausfuehrungsprojekt = j.project AND f.zielhost = j.target_hostname
       AND j.status = 'pending' AND j.cancelled_at IS NULL AND f.gueltig_bis > statement_timestamp()
    RETURNING f.id`,
    [freigabeId, jobId, ausweis.identity_id, ausweis.context_epoch, accountId, ausweis.project, bestandBeiAltemKontobetrieb()],
  );
  if (!r.rowCount) throw new TeilprojektFreigabeFehler('freigabe_verboten', 403);
}

async function leseGebundeneAuswahl(
  jobId: string, daemon: GepruefterDaemon, pruefeQuellzugang: PruefeQuellzugang, db: Db,
): Promise<GebundeneAuswahl> {
  pruefeId(jobId);
  const {rows} = await db.query<GebundeneAuswahl>(`
    SELECT f.id, f.quellprojekt, i.project AS heimatprojekt, f.identity_id, f.account_id, f.eintraege
      FROM teilprojekt_freigaben f
      JOIN shell_jobs j ON j.id = f.shell_job_id AND j.teilprojekt_freigabe_id = f.id
      JOIN agent_identitaeten i ON i.id = f.identity_id
      JOIN auth_accounts a ON a.id = f.account_id
      JOIN auth_tokens t ON t.token_hash = f.daemon_token_hash
      JOIN daemon_restore_host_bindings b ON b.token_hash = t.token_hash
     WHERE j.id = $1 AND f.zielhost = $2 AND j.claimed_by = $3 AND t.token_hash = $4
       AND b.hostname = f.zielhost AND j.target_hostname = f.zielhost AND j.project = f.ausfuehrungsprojekt
       AND j.status = 'running' AND j.cancelled_at IS NULL AND f.gueltig_bis > statement_timestamp()
       AND i.status = 'aktiv' AND i.context_epoch = f.context_epoch AND NOT a.gesperrt
       AND COALESCE(i.account_id, $5::uuid) = a.id AND COALESCE(t.account_id, $5::uuid) = a.id
       AND t.kind = 'service' AND (t.scope = 'daemon' OR t.scope LIKE 'daemon:%')
       AND (t.expires_at IS NULL OR t.expires_at > statement_timestamp())
       AND EXISTS (SELECT 1 FROM projects p WHERE p.name = f.quellprojekt AND p.enabled)
       AND EXISTS (SELECT 1 FROM projects p WHERE p.name = j.project AND p.enabled AND p.hostname = j.target_hostname AND p.path NOT LIKE '/virtual/%')`,
    [jobId, daemon.hostname, daemon.daemonId, daemon.tokenHash, bestandBeiAltemKontobetrieb()],
  );
  const auswahl = rows[0];
  if (!auswahl || !await pruefeQuellzugang({
    quellprojekt: auswahl.quellprojekt, heimatprojekt: auswahl.heimatprojekt,
    identity_id: auswahl.identity_id, account_id: auswahl.account_id,
  })) throw new TeilprojektFreigabeFehler('freigabe_verboten', 403);
  return auswahl;
}

/** Host, Daemon-ID und Token-Hash stammen aus der authentifizierten Daemon-Route. */
export async function leseTeilprojektManifestFuerJob(jobId: string, daemon: GepruefterDaemon,
  pruefeQuellzugang: PruefeQuellzugang, db: Db = getPool()) {
  const auswahl = await leseGebundeneAuswahl(jobId, daemon, pruefeQuellzugang, db);
  return {freigabe_id: auswahl.id, quellprojekt: auswahl.quellprojekt, quelle: 'pg_utf8' as const, eintraege: auswahl.eintraege};
}

export async function leseTeilprojektBytesFuerJob(jobId: string, pfad: string, daemon: GepruefterDaemon,
  pruefeQuellzugang: PruefeQuellzugang, db: Db = getPool()) {
  const auswahl = await leseGebundeneAuswahl(jobId, daemon, pruefeQuellzugang, db);
  const eintrag = auswahl.eintraege.find(datei => datei.pfad === pfad);
  if (!eintrag) throw new TeilprojektFreigabeFehler('pfad_nicht_freigegeben', 404);
  return leseTeilprojektDatei(auswahl.quellprojekt, eintrag, db);
}
