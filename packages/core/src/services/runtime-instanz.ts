/** P35-T46 Stufe 1: Standort, Inventar und Konto-Freigaben für Runtime-Container. */
import { getPool } from '../db/client.js';
import { normalisiereInstanz, type InstanzRef } from './cli-katalog-dienst.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';

export const RUNTIME_INSTANZEN_FUNKTION = 'runtime_container_instanzen' as const;
export const RUNTIME_KNOTEN_CAPABILITY = 'agent_runtime';
/** Dieselbe Policy wie im Runtime-Claim; der Aufrufer bindet die Zeile p an den Zielknoten. */
export const RUNTIME_KNOTEN_POLICY_SQL = `COALESCE(p.ausfuehrungsfreigabe,false) AND COALESCE((p.usersperre->>'${RUNTIME_KNOTEN_CAPABILITY}')::boolean,false)=false
  AND COALESCE((p.faehigkeit_schalter->>'${RUNTIME_KNOTEN_CAPABILITY}')::boolean,true)
  AND (COALESCE(p.modus,'automatik')<>'manuell' OR COALESCE((p.faehigkeit_schalter->>'${RUNTIME_KNOTEN_CAPABILITY}')::boolean,false))`;

const RECHTE = ['nutzen', 'steuern', 'einsehen'] as const;
export type RuntimeInstanzRecht = typeof RECHTE[number];
type CliStand = 'bereit' | 'nicht_angemeldet' | 'fehler';
type InstanzStand = 'bereit' | 'angehalten' | 'fehler';
interface InstanzInventar { zustand: InstanzStand; clis: Readonly<Record<string, CliStand>> }
export interface RuntimeInstanz extends InstanzInventar, Record<string, unknown> {
  id: string;
  ort: InstanzRef['ort'];
  knoten_id: string;
  container_name: string;
  besitzer: string;
  generation: number;
}
interface RuntimeFreigabe extends Record<string, unknown> {
  freigegeben_an: string;
  rechte: RuntimeInstanzRecht[];
  gueltig_bis: Date | null;
  widerrufen_am: Date | null;
}
type InstanzDb = Pick<import('./work-jobs.js').WorkJobClient, 'query'>;
interface InstanzDeps {
  db?: InstanzDb;
  /** Nur unter der Transaktion des Claims. */
  sperren?: boolean;
  schalter?: (name: typeof RUNTIME_INSTANZEN_FUNKTION | 'runtime_knoten') => Promise<boolean>;
}

export class RuntimeInstanzFehler extends Error {
  constructor(readonly code: string) { super(code); this.name = 'RuntimeInstanzFehler'; }
}
const fehler = (code: string): never => { throw new RuntimeInstanzFehler(code); };

async function schalter(name: typeof RUNTIME_INSTANZEN_FUNKTION | 'runtime_knoten'): Promise<boolean> {
  const z = await leseProfilProduktSchalter(name, null);
  return z.aktiv && !z.letzter_fehler;
}

export function runtimeInstanzenAktiv(name: typeof RUNTIME_INSTANZEN_FUNKTION | 'runtime_knoten' = RUNTIME_INSTANZEN_FUNKTION): Promise<boolean> {
  return schalter(name);
}

async function registerDb(d: InstanzDeps): Promise<InstanzDb> {
  if (!(await (d.schalter ?? schalter)(RUNTIME_INSTANZEN_FUNKTION))) fehler('funktion_aus');
  return d.db ?? getPool();
}

function uuid(v: unknown): string {
  if (typeof v !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v)) return fehler('id_ungueltig');
  return v.toLowerCase();
}

function inventar(i: InstanzInventar): string {
  if (!['bereit', 'angehalten', 'fehler'].includes(i.zustand) || !i.clis || typeof i.clis !== 'object' ||
      Array.isArray(i.clis) || Object.entries(i.clis).some(([cli, stand]) =>
        !/^[a-z][a-z0-9-]{1,20}$/.test(cli) || !['bereit', 'nicht_angemeldet', 'fehler'].includes(stand))) {
    fehler('inventar_ungueltig');
  }
  return JSON.stringify(i.clis);
}

const SPALTEN = 'id, ort, knoten_id, container_name, besitzer, generation, zustand, clis';
const SICHT_SPALTEN = SPALTEN.split(', ').map(s => 'i.' + s).join(', ');
const FREIGABE_SPALTEN = 'freigegeben_an, rechte, gueltig_bis, widerrufen_am';

const KNOTEN_BESITZ_SQL = `SELECT 1 FROM embedding_knoten n JOIN auth_tokens t ON t.token_hash = n.service_token_hash
  WHERE n.node_id = i.knoten_id AND t.account_id = i.besitzer AND t.kind = 'service'
    AND t.scope = 'compute-node:' || n.node_id AND (t.expires_at IS NULL OR t.expires_at > statement_timestamp())`;

/** Nur nach bezeugter Bereitstellung im internen Provisionierungsweg aufrufen. */
export async function registriereRuntimeInstanz(ref: InstanzRef, besitzer: string, stand: InstanzInventar, d: InstanzDeps = {}): Promise<RuntimeInstanz> {
  const db = await registerDb(d);
  const i = normalisiereInstanz(ref);
  const r = await db.query<RuntimeInstanz>(`WITH i AS (
    SELECT $1::text AS ort, $2::text AS knoten_id, $3::text AS container_name, $4::uuid AS besitzer
  )
    INSERT INTO runtime_container_instanzen (ort, knoten_id, container_name, besitzer, zustand, clis)
    SELECT i.ort, i.knoten_id, i.container_name, i.besitzer, $5, $6::jsonb FROM i
    JOIN auth_accounts a ON a.id = i.besitzer AND NOT a.gesperrt
    WHERE i.ort = 'server' OR EXISTS (${KNOTEN_BESITZ_SQL})
    ON CONFLICT (ort, knoten_id, container_name) DO NOTHING
    RETURNING ${SPALTEN}`, [i.ort, i.knoten_id, i.container, uuid(besitzer), stand.zustand, inventar(stand)]);
  return r.rows[0] ?? fehler('registrierung_abgelehnt');
}

/** Eine Meldung der alten Generation kann einen ersetzten Container nicht aktualisieren. */
export async function meldeRuntimeInstanzStand(id: string, besitzer: string, generation: number, stand: InstanzInventar,
  ersetzt: boolean, d: InstanzDeps = {}): Promise<RuntimeInstanz | null> {
  const db = await registerDb(d);
  if (!Number.isInteger(generation) || generation < 1 || generation > 2147483647 - Number(ersetzt)) fehler('generation_ungueltig');
  const r = await db.query<RuntimeInstanz>(`UPDATE runtime_container_instanzen i
    SET generation = $3 + $4::integer, zustand = $5, clis = $6::jsonb, geaendert_am = clock_timestamp()
    FROM auth_accounts a WHERE i.id = $1 AND i.besitzer = $2 AND i.generation = $3
      AND a.id = i.besitzer AND NOT a.gesperrt AND (i.ort = 'server' OR EXISTS (${KNOTEN_BESITZ_SQL}))
    RETURNING ${SICHT_SPALTEN}`, [uuid(id), uuid(besitzer), generation, Number(ersetzt), stand.zustand, inventar(stand)]);
  return r.rows[0] ?? null;
}

async function sichtbareRuntimeInstanzen(konto: string, recht: RuntimeInstanzRecht,
  bindung: { id: string; generation: number; cli?: string } | null, d: InstanzDeps): Promise<RuntimeInstanz[]> {
  const db = await registerDb(d);
  if (!RECHTE.includes(recht)) fehler('recht_ungueltig');
  const knotenAktiv = recht !== 'einsehen' && await (d.schalter ?? schalter)('runtime_knoten');
  const r = await db.query<RuntimeInstanz>(`SELECT ${SICHT_SPALTEN} FROM runtime_container_instanzen i
    JOIN auth_accounts b ON b.id = i.besitzer AND NOT b.gesperrt
    JOIN auth_accounts a ON a.id = $1 AND NOT a.gesperrt
    WHERE (i.besitzer = a.id OR EXISTS (
      SELECT 1 FROM konto_ressource_freigaben f
      WHERE f.ressource_art = 'container' AND f.ressource_id = i.id AND f.freigegeben_an = a.id
        AND $2 = ANY(f.rechte) AND f.widerrufen_am IS NULL
        AND (f.gueltig_bis IS NULL OR f.gueltig_bis > statement_timestamp())
      ${d.sperren ? 'FOR SHARE OF f' : ''}
    ))
    AND ($3::uuid IS NULL OR (i.id = $3 AND i.generation = $4))
    AND ($2 <> 'nutzen' OR (i.zustand = 'bereit' AND
      CASE WHEN $5::text IS NULL THEN EXISTS (SELECT 1 FROM jsonb_each_text(i.clis) c WHERE c.value = 'bereit')
        ELSE i.clis->>$5 = 'bereit' END))
    AND ($2 = 'einsehen' OR i.ort = 'server' OR ($6 AND EXISTS (${KNOTEN_BESITZ_SQL}${d.sperren ? ' FOR SHARE OF n, t' : ''}) AND EXISTS (
      SELECT 1 FROM embedding_knoten n JOIN compute_node_policy p ON p.node_id = n.node_id
      WHERE n.node_id = i.knoten_id AND NOT n.gesperrt_vom_user
        AND (n.capabilities::jsonb @> '[{"id":"${RUNTIME_KNOTEN_CAPABILITY}"}]'::jsonb)
        AND (${RUNTIME_KNOTEN_POLICY_SQL})
      ${d.sperren ? 'FOR SHARE OF n, p' : ''}
    )))
    ORDER BY i.ort = 'knoten', i.knoten_id, i.container_name
    ${d.sperren ? 'FOR SHARE OF i, b, a' : ''}`,
  [uuid(konto), recht, bindung ? uuid(bindung.id) : null, bindung?.generation ?? null, bindung?.cli ?? null, knotenAktiv]);
  return r.rows;
}

/** Nur sichtbare Metadaten; die Auswahl zum Start verwendet das Recht nutzen. */
export function listeRuntimeInstanzen(konto: string, recht: RuntimeInstanzRecht = 'einsehen', d: InstanzDeps = {}): Promise<RuntimeInstanz[]> {
  return sichtbareRuntimeInstanzen(konto, recht, null, d);
}

/** Zugriff für eine konkrete Generation frisch entscheiden. Der Folgeauftrag braucht dieselbe Bindung. */
export async function pruefeRuntimeInstanz(konto: string, recht: RuntimeInstanzRecht,
  bindung: { id: string; generation: number; cli?: string }, d: InstanzDeps = {}): Promise<RuntimeInstanz | null> {
  return (await sichtbareRuntimeInstanzen(konto, recht, bindung, d))[0] ?? null;
}

/** Freigaben selbst sind nur für den Besitzer sichtbar. */
export async function listeRuntimeInstanzFreigaben(id: string, besitzer: string, d: InstanzDeps = {}): Promise<RuntimeFreigabe[]> {
  const db = await registerDb(d);
  const r = await db.query<RuntimeFreigabe & { freigabe_fehlt: boolean }>(`SELECT f.freigegeben_an, f.rechte, f.gueltig_bis, f.widerrufen_am,
      f.freigegeben_an IS NULL AS freigabe_fehlt
    FROM runtime_container_instanzen i JOIN auth_accounts a ON a.id = i.besitzer AND NOT a.gesperrt
    LEFT JOIN konto_ressource_freigaben f ON f.ressource_art = 'container' AND f.ressource_id = i.id
    WHERE i.id = $1 AND i.besitzer = $2 ORDER BY f.freigegeben_an`, [uuid(id), uuid(besitzer)]);
  if (!r.rows.length) fehler('instanz_unbekannt');
  return r.rows.flatMap(({freigabe_fehlt, ...f}) => freigabe_fehlt ? [] : [f]);
}

export async function setzeRuntimeInstanzFreigabe(id: string, besitzer: string, empfaenger: string,
  rechte: unknown, gueltigBis: unknown, d: InstanzDeps = {}): Promise<RuntimeFreigabe> {
  const db = await registerDb(d);
  if (!Array.isArray(rechte) || !rechte.length || rechte.some(r => !RECHTE.includes(r))) fehler('recht_ungueltig');
  const freigabeRechte = (rechte as RuntimeInstanzRecht[]).filter((r, i, a) => a.indexOf(r) === i);
  let bis: Date | null = null;
  if (gueltigBis != null) {
    if (typeof gueltigBis !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/i.test(gueltigBis)) return fehler('frist_ungueltig');
    bis = new Date(gueltigBis);
    if (!Number.isFinite(bis.getTime()) || bis.getTime() <= Date.now()) fehler('frist_ungueltig');
  }
  const r = await db.query<RuntimeFreigabe>(`INSERT INTO konto_ressource_freigaben
    (ressource_art, ressource_id, besitzer, freigegeben_an, rechte, gueltig_bis)
    SELECT 'container', i.id, i.besitzer, a.id, $4::text[], $5::timestamptz FROM runtime_container_instanzen i
    JOIN auth_accounts b ON b.id = i.besitzer AND NOT b.gesperrt
    JOIN auth_accounts a ON a.id = $3 AND NOT a.gesperrt AND a.id <> b.id
    WHERE i.id = $1 AND i.besitzer = $2 AND ($5 IS NULL OR $5 > statement_timestamp())
    ON CONFLICT (ressource_art, ressource_id, freigegeben_an) DO UPDATE
    SET rechte = EXCLUDED.rechte, gueltig_bis = EXCLUDED.gueltig_bis, widerrufen_am = NULL, geaendert_am = clock_timestamp()
    RETURNING ${FREIGABE_SPALTEN}`, [uuid(id), uuid(besitzer), uuid(empfaenger), freigabeRechte, bis]);
  return r.rows[0] ?? fehler('freigabe_abgelehnt');
}

export async function widerrufeRuntimeInstanzFreigabe(id: string, besitzer: string, empfaenger: string, d: InstanzDeps = {}): Promise<boolean> {
  const db = await registerDb(d);
  const r = await db.query(`UPDATE konto_ressource_freigaben f SET widerrufen_am = clock_timestamp(), geaendert_am = clock_timestamp()
    FROM auth_accounts b WHERE f.ressource_art = 'container' AND f.ressource_id = $1 AND f.besitzer = $2
      AND b.id = f.besitzer AND NOT b.gesperrt AND f.freigegeben_an = $3 AND f.widerrufen_am IS NULL`,
  [uuid(id), uuid(besitzer), uuid(empfaenger)]);
  return r.rowCount === 1;
}
