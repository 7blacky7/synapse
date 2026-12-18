/** P33-T8: genau ein gebundener Tray-Knoten je Endpunkt. Nutzdaten bleiben im API-Prozess. */
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as warte } from 'node:timers/promises';
import {
  EndpunktFehler, leseEndpunkteSchalter, knotenAuftragSchalter, getPool, tokenHash, entschluesseleAgentToken,
  createWorkJobService, computeResourceBinding, nutzlastLeaseGueltig,
  type WorkIdentity, type WorkJobClient, type WorkJob, type WorkNodeAuthority,
} from '@synapse/core';
import { registriereWorkJobHooks } from './reverse-executor.js';

export const TRAY_JOB_KIND = 'endpunkt_aufruf';
const CAPABILITY = 'endpunkt';
const NUTZLAST_SCOPE = 'tray_endpunkt';
const REQUEST_LIMIT = 1024 * 1024;
const RESPONSE_LIMIT = 4 * 1024 * 1024;
const GESAMT_MS = 30_000;
const CLAIM_MS = 5_000;
const FEHLER = new Set(['zeitlimit','antwort_zu_gross','ungueltige_antwort','ziel_nicht_erreichbar','redirect','abgebrochen']);

type Abfrage = Pick<WorkJobClient, 'query'>;
type Operation = 'models' | 'embeddings';
type Nutzlast = { v: 1; endpunkt_id: string; operation: Operation; body?: Record<string, unknown> };
type Zugriffsbeleg = { konto: string; token?: never } | { token: string; konto?: never };
type Inhalt = { status: number; body: Record<string, unknown> };
type Ziel = {
  node_id: string; revision: string; basis: string; chiffre: string | null; schluessel_id: string | null;
};
type Referenz = { scope: string; id: string; revision: string; sha256: string };
type Auftrag = {
  ziel: Ziel; zugriff: { konto?: string; hash?: string }; eingabe: Nutzlast;
  inputRef: Referenz; frist: number; gestartet: boolean;
  ausgabe?: { ref: Referenz; ergebnis: Inhalt | { fehler: string } };
};
const auftraege = new Map<string, Auftrag>();
const belegteEndpunkte = new Set<string>();
let hooksAktiv = false;
const fehler = (code: string): never => { throw new EndpunktFehler(code); };

function objekt(wert: unknown): wert is Record<string, unknown> {
  return typeof wert === 'object' && wert !== null && !Array.isArray(wert) && !Buffer.isBuffer(wert);
}
function referenz(wert: unknown): Referenz {
  return { scope: NUTZLAST_SCOPE, id: randomUUID(), revision: '1',
    sha256: createHash('sha256').update(JSON.stringify(wert)).digest('hex') };
}
function referenzGleich(a: Referenz, b: Referenz): boolean {
  return a.scope === b.scope && a.id === b.id && a.revision === b.revision && a.sha256 === b.sha256;
}
function domain(id: string): string {
  return computeResourceBinding(id)?.hostResourceDomain ?? 'pruefknoten:' + id;
}

/** Die Web-Einrichtung sieht nur Knoten des authentifizierten Besitzerkontos. */
export async function trayEndpunktKnoten(konto: string | null) {
  if (!konto || !await knotenAuftragSchalter('tray_endpunkt_auftrag')) return [];
  const r = await getPool().query<{ node_id: string; host: string; zustand: string }>(
    `SELECT n.node_id, n.host, CASE
       WHEN n.letzter_kontakt <= clock_timestamp()-interval '90 seconds' THEN 'offline'
       WHEN n.gesperrt_vom_user THEN 'pausiert' ELSE n.status END AS zustand
     FROM embedding_knoten n JOIN auth_tokens t ON t.token_hash=n.service_token_hash
     JOIN auth_accounts a ON a.id=t.account_id AND NOT a.gesperrt
     LEFT JOIN modell_endpunkt_tray_knoten b ON b.node_id=n.node_id
     WHERE (b.account_id IS NULL OR b.account_id=t.account_id) AND t.account_id=$1 AND t.kind='service' AND t.scope='compute-node:' || n.node_id
       AND (t.expires_at IS NULL OR t.expires_at > NOW())
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(n.capabilities) c WHERE c->>'id'='endpunkt')
     ORDER BY n.host,n.node_id`, [konto]);
  return r.rows;
}

// Die Freigabekette stammt aus T6. Bei einer Testanfrage ist das authentifizierte
// Besitzerkonto der Beleg. Kein Klartext-Token im Auftragskontext.
async function zielLesen(
  id: string, zugriff: Auftrag['zugriff'], db: Abfrage,
): Promise<Ziel | undefined> {
  const r = await db.query<Ziel>(
    `SELECT e.tray_node_id AS node_id, e.geaendert_am::text AS revision, e.tray_basis_url AS basis,
       e.chiffre, e.schluessel_id
     FROM modell_endpunkte e
     JOIN modell_endpunkt_tray_knoten b ON b.node_id=e.tray_node_id AND b.account_id=e.account_id
     JOIN embedding_knoten n ON n.node_id=b.node_id
     JOIN auth_tokens nt ON nt.token_hash=n.service_token_hash
     JOIN auth_accounts u ON u.id=e.account_id AND NOT u.gesperrt
     WHERE e.id=$1 AND e.aktiv AND e.herkunft='tray' AND e.typ='embedding' AND e.tray_basis_url IS NOT NULL
       AND nt.account_id=e.account_id AND nt.kind='service' AND nt.scope='compute-node:' || n.node_id
       AND (nt.expires_at IS NULL OR nt.expires_at > NOW())
       AND n.status IN ('ready','busy') AND NOT n.gesperrt_vom_user
       AND n.letzter_kontakt > clock_timestamp()-interval '90 seconds'
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(n.capabilities) c WHERE c->>'id'='endpunkt')
       AND (e.account_id=$2 OR EXISTS (
         SELECT 1 FROM modell_endpunkt_token t
         JOIN modell_endpunkt_projektfreigaben_aktiv f ON f.id=t.projektfreigabe_id
           AND f.endpunkt_id=t.endpunkt_id AND f.project=t.project
         JOIN agent_identitaeten a ON a.id=t.identity_id::text AND a.project=t.project AND a.status='aktiv'
         JOIN auth_accounts k ON k.id=a.account_id AND NOT k.gesperrt
         WHERE t.hash=$3 AND t.endpunkt_id=e.id AND t.ablauf>NOW()
           AND (f.konto_freigabe_id IS NULL OR f.freigebendes_konto_id=k.id)
       ))`, [id, zugriff.konto ?? null, zugriff.hash ?? null]);
  return r.rows[0];
}
async function aktuell(a: Auftrag, db: Abfrage): Promise<boolean> {
  if (Date.now() >= a.frist || !(await knotenAuftragSchalter('tray_endpunkt_auftrag')) ||
      !(await leseEndpunkteSchalter()).aktiv) return false;
  const z = await zielLesen(a.eingabe.endpunkt_id, a.zugriff, db);
  return !!z && z.node_id === a.ziel.node_id && z.revision === a.ziel.revision;
}

function registriereHooks(): void {
  if (hooksAktiv) return;
  registriereWorkJobHooks(CAPABILITY, {
    resourceDomain: domain,
    async authorizeJob(node: WorkNodeAuthority, job: WorkJob, db: WorkJobClient) {
      const a = auftraege.get(job.id);
      if (!a || a.gestartet || job.kind !== TRAY_JOB_KIND || job.attempt !== 0 ||
          job.scope !== 'knoten:' + node.node_id || a.ziel.node_id !== node.node_id ||
          !await aktuell(a, db)) return null;
      return { resourceDomain: domain(node.node_id), maxConcurrent: Math.max(1, Number(node.max_concurrency) || 1),
        budget: { cpu: Math.max(1, Number(node.cpu_cores) || 1), ram: Math.max(64, Number(node.system_memory_mb) || 64), vram: 0, gpu: false } };
    },
    async inputStillCurrent(job: WorkJob, db: WorkJobClient) {
      const a = auftraege.get(job.id);
      return !!a && referenzGleich(job.inputRef, a.inputRef) && aktuell(a, db);
    },
    async outputIsStaged(job: WorkJob, ref: Referenz, db: WorkJobClient) {
      const a = auftraege.get(job.id);
      return !!a?.ausgabe && referenzGleich(ref, a.ausgabe.ref) && aktuell(a, db);
    },
  });
  hooksAktiv = true;
}

function pruefeEingabe(id: string, methode: string, rest: string, body: unknown): Nutzlast {
  if (methode === 'GET' && rest === 'models' && body == null) return { v: 1, endpunkt_id: id, operation: 'models' };
  if (methode !== 'POST' || rest !== 'embeddings') return fehler('tray_endpunkt_operation_ungueltig');
  if (!objekt(body) || typeof body.model !== 'string' || !body.model.trim() || body.model.length > 200 ||
      !Object.keys(body).every(k => ['model','input','encoding_format','dimensions'].includes(k)) ||
      (body.encoding_format !== undefined && body.encoding_format !== 'float' && body.encoding_format !== 'base64') ||
      (body.dimensions !== undefined && (!Number.isSafeInteger(body.dimensions) || Number(body.dimensions) < 1))) {
    return fehler('tray_endpunkt_eingabe_ungueltig');
  }
  const tokenIds = (v: unknown) => Array.isArray(v) && v.length > 0 &&
    v.every(x => Number.isSafeInteger(x) && Number(x) >= 0);
  const input = body.input;
  if (typeof input !== 'string' && !tokenIds(input) &&
      !(Array.isArray(input) && input.length > 0 && (input.every(x => typeof x === 'string') || input.every(tokenIds)))) {
    return fehler('tray_endpunkt_eingabe_ungueltig');
  }
  const eingabe: Nutzlast = { v: 1, endpunkt_id: id, operation: 'embeddings', body };
  if (Buffer.byteLength(JSON.stringify(eingabe)) > REQUEST_LIMIT) return fehler('tray_endpunkt_eingabe_zu_gross');
  return eingabe;
}

export async function trayEndpunktAuftrag(
  id: string, projekt: string, beleg: Zugriffsbeleg, methode: string, rest: string, body?: unknown, abgebrochen?: () => boolean,
) {
  if (!(await knotenAuftragSchalter('tray_endpunkt_auftrag'))) return fehler('tray_endpunkt_aus');
  const eingabe = pruefeEingabe(id, methode, rest, body);
  const zugriff = beleg.token ? { hash: tokenHash(beleg.token) } : { konto: beleg.konto };
  const db = getPool();
  const ziel = await zielLesen(id, zugriff, db);
  if (!ziel) return fehler('tray_endpunkt_nicht_verfuegbar');
  if (belegteEndpunkte.has(id)) return fehler('tray_endpunkt_belegt');
  registriereHooks();
  const service = createWorkJobService();
  const beginn = Date.now();
  const a: Auftrag = { ziel, zugriff, eingabe, inputRef: referenz(eingabe), frist: beginn + GESAMT_MS, gestartet: false };
  belegteEndpunkte.add(id);
  let jobId: string | undefined;
  try {
    const job = await service.enqueue({
      kind: TRAY_JOB_KIND, capability: CAPABILITY, project: projekt, scope: 'knoten:' + ziel.node_id,
      inputRef: a.inputRef, resourceNeed: { cpu: 1, ram: 64, vram: 0, gpu: false },
      priority: 'interaktiv', idempotencyKey: 'endpunkt:' + randomUUID(), deadline: new Date(a.frist).toISOString(),
    });
    jobId = job.id;
    auftraege.set(job.id, a);
    for (;;) {
      if (abgebrochen?.()) return fehler('tray_endpunkt_abgebrochen');
      if (!await aktuell(a, db)) return fehler(Date.now() >= a.frist ? 'tray_endpunkt_zeitlimit' : 'tray_endpunkt_nicht_verfuegbar');
      const j = await service.get(job.id, projekt);
      if (j?.state === 'completed' && j.outputRef && a.ausgabe && referenzGleich(j.outputRef, a.ausgabe.ref)) {
        const ergebnis = a.ausgabe.ergebnis;
        if ('fehler' in ergebnis) return fehler('tray_endpunkt_' + ergebnis.fehler);
        const {status, body: ausgabe} = ergebnis;
        return { status, ok: status < 300, headers: new Map([['content-type', 'application/json']]),
          json: async () => ausgabe, arrayBuffer: async () => Uint8Array.from(Buffer.from(JSON.stringify(ausgabe))).buffer };
      }
      if (!j || !['pending','leased','staged'].includes(j.state) ||
          (j.state === 'pending' && Date.now() >= beginn + CLAIM_MS)) return fehler('tray_endpunkt_nicht_verfuegbar');
      await warte(150);
    }
  } finally {
    if (jobId) {
      auftraege.delete(jobId);
      await db.query("UPDATE work_jobs SET state='cancelled', updated_at=clock_timestamp() WHERE id=$1 AND state IN ('pending','leased','staged')", [jobId])
        .catch(() => undefined);
    }
    belegteEndpunkte.delete(id);
  }
}

export function istTrayEndpunktNutzlast(ref: Referenz): boolean { return ref.scope === NUTZLAST_SCOPE; }

/** Auf jeder Route zusätzlich zum Work-Job-Lease live prüfen; ausgefallene Boots sind sofort ausgeschlossen. */
export async function trayEndpunktLease(who: WorkIdentity, jobId: string, claimToken: string): Promise<Auftrag | null> {
  const a = auftraege.get(jobId);
  if (!a || a.ziel.node_id !== who.nodeId) return null;
  const db = getPool();
  const lease = await nutzlastLeaseGueltig({ ...who, jobId, claimToken });
  if (!lease || !referenzGleich(lease.input_ref, a.inputRef)) return null;
  const n = await db.query('SELECT 1 FROM embedding_knoten WHERE node_id=$1 AND boot_id=$2 AND service_token_hash=$3',
    [who.nodeId, who.bootGeneration, who.authHash]);
  return n.rows.length && await aktuell(a, db) ? a : null;
}

export function trayEndpunktStart(a: Auftrag): Record<string, unknown> | null {
  if (a.gestartet) return null;
  a.gestartet = true;
  try {
    const schluessel = a.ziel.chiffre
      ? entschluesseleAgentToken(a.ziel.chiffre, 'modell-endpunkt:' + a.eingabe.endpunkt_id, a.ziel.schluessel_id) : null;
    return { operation: a.eingabe.operation, basis_url: a.ziel.basis, schluessel, deadline: new Date(a.frist).toISOString() };
  } catch {
    return null;
  }
}
export function trayEndpunktAusgabe(a: Auftrag, daten: unknown): Referenz | null {
  if (!a.gestartet || a.ausgabe || !objekt(daten) || daten.v !== 1) return null;
  const roh = JSON.stringify(daten);
  if (Buffer.byteLength(roh) > RESPONSE_LIMIT) return null;
  let ergebnis: Inhalt | { fehler: string };
  if (typeof daten.fehler === 'string' && FEHLER.has(daten.fehler)) {
    ergebnis = { fehler: daten.fehler };
  } else {
    if (typeof daten.status !== 'number' || !Number.isInteger(daten.status) || daten.status < 200 || daten.status > 599 ||
        (daten.status >= 300 && daten.status < 400) || !objekt(daten.body) || [204,205].includes(daten.status)) return null;
    try {
      const key = a.ziel.chiffre
        ? entschluesseleAgentToken(a.ziel.chiffre, 'modell-endpunkt:' + a.eingabe.endpunkt_id, a.ziel.schluessel_id) : null;
      const json = JSON.stringify(daten.body);
      const escapedKey = key ? JSON.stringify(key).slice(1,-1) : '';
      const basis = JSON.stringify(a.ziel.basis).slice(1,-1);
      const maskiert = json.split(basis).join('***');
      ergebnis = { status: daten.status, body: JSON.parse(escapedKey ? maskiert.split(escapedKey).join('***') : maskiert) as Record<string, unknown> };
    } catch { return null; }
  }
  const ref = referenz(ergebnis);
  a.ausgabe = { ref, ergebnis };
  return ref;
}
