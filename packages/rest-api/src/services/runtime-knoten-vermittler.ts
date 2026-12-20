/**
 * P24-T23 Schritt 2b (Entwurf thought 8620f3ee, User 26.11.2026): Vermittlung der Agenten-Runtime-Auftraege an Tray-Knoten.
 *
 * WEG (Muster pruefknoten-vermittler.ts, kein LAN-Steuerweg, kein Docker-Socket uebers Netz): Die API legt jede Operation am
 *   Runtime-Container (agent-runtime/knoten-zugriff.ts) als work_job kind 'runtime_auftrag', capability 'agent_runtime',
 *   scope 'knoten:<node_id>' mit Nutzlast ab. Genau DIESER Knoten (Ziel-Bindung im authorizeJob) holt ihn per Claim mit seinem
 *   Knoten-Token, fuehrt ihn lokal aus (compute-node-agent runtimeknoten.ts) und legt das Ergebnis per API ab ({ergebnis}).
 * FREIGABE: Produkt-Schalter runtime_knoten AN; Knoten meldet Faehigkeit agent_runtime (nur mit Tray-Haken 'Agenten-Runtime');
 *   nicht gesperrt_vom_user; mit SYNAPSE_COMPUTE_POLICY_ENABLED=1 zusaetzlich compute_node_policy wie bei den Claims.
 * FRISTEN (PG-Einstellwerte der Runtime-Ueberwachung): knoten_claim_ms (15000) bis zur Uebernahme, knoten_op_frist_ms (120000)
 *   bzw. knoten_lange_op_frist_ms (900000, anlegen/pull) gesamt. Nicht uebernommen -> runtime_knoten_nicht_erreichbar (kein Rueckfall).
 * GEHEIMNISSE: stdin-Inhalte nur im Prozessspeicher (je Job, einmalig abrufbar, hoechstens 120 s), Route
 *   POST /api/embedding-nodes/:nodeId/work/jobs/:jobId/geheimnis (routes/work-jobs.ts, nur mit gueltigem Lease).
 * STATUS: knotenStand() liest die Faehigkeit agent_runtime aus dem letzten Heartbeat (embedding_knoten.capabilities).
 * DEBUG: intern(status) Quelle runtime_knoten_vermittler (Zaehler, letzter Auftrag, offene Geheimnisse).
 */
import { randomUUID } from 'node:crypto';
import { Duplex } from 'node:stream';
import {
  getPool, createWorkJobService, speichereNutzlast, verknuepfeNutzlast, leseNutzlast, nutzlastPasst, raeumeNutzlastAuf,
  knotenAuftragSchalter, registriereInternQuelle, computeResourceBinding, leseRuntimeUeberwachungWerte,
  RUNTIME_KNOTEN_CAPABILITY, RUNTIME_KNOTEN_POLICY_SQL, RUNTIME_INSTANZ_JOB_KIND,
  bindeRuntimeInstanzWorkJob, pruefeRuntimeInstanzWorkZiel, runtimeInstanzWorkJobErlaubt, runtimeInstanzWorkScope,
  pruefeRuntimeInstanzProvision, runtimeInstanzProvisionJobErlaubt, runtimeInstanzProvisionScope, RUNTIME_INSTANZ_PROVISION_KIND,
  type RuntimeInstanzWorkZiel, type WorkJobClient,
  type WorkJobHooks, type WorkJob, type WorkJobGrant,
} from '@synapse/core';

export const RUNTIME_KIND = 'runtime_auftrag';
export const RUNTIME_CAPABILITY = RUNTIME_KNOTEN_CAPABILITY;
const RUNTIME_PROJEKT = 'runtime-knoten';
export const RUNTIME_SCOPE_PRAEFIX = 'knoten:';

const envZahl = (name: string, std: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : std;
};

const zaehler: Record<string, number> = { auftraege: 0, fertig: 0, knoten_fehler: 0, nicht_uebernommen: 0, frist: 0, schalter_aus: 0,
  geheimnis_abgeholt: 0, geheimnis_verfallen: 0, abgelehnt_fremder_knoten: 0 };
let letzter: Record<string, unknown> | null = null;
let hooksAbmelden: (() => void) | null = null;
let hooksAnmeldung: Promise<void> | null = null;

export class RuntimeKnotenFehler extends Error {
  constructor(readonly code: string, message: string) { super(`${code}: ${message}`); this.name = 'RuntimeKnotenFehler'; }
}

// ---------------------------------------------------------------------------------------------
// Geheimnisse (nur Prozessspeicher, einmalig)
// ---------------------------------------------------------------------------------------------
const GEHEIMNIS_MAX_MS = 120_000;
const geheimnisse = new Map<string, { inhalt: Buffer; bis: number }>();
function raeumeGeheimnisseAuf(jetzt = Date.now()): void {
  for (const [k, v] of geheimnisse) if (v.bis < jetzt) { geheimnisse.delete(k); zaehler.geheimnis_verfallen++; }
}
export function legeRuntimeGeheimnisAb(jobId: string, inhalt: Buffer, ms = GEHEIMNIS_MAX_MS): void {
  raeumeGeheimnisseAuf();
  geheimnisse.set(jobId, { inhalt, bis: Date.now() + Math.min(GEHEIMNIS_MAX_MS, Math.max(1_000, ms)) });
}
/** Einmalig: danach ist das Geheimnis weg. */
export function holeRuntimeGeheimnis(jobId: string): Buffer | null {
  raeumeGeheimnisseAuf();
  const g = geheimnisse.get(jobId);
  if (!g) return null;
  geheimnisse.delete(jobId);
  zaehler.geheimnis_abgeholt++;
  return g.inhalt;
}

export function runtimeKnotenVermittlerZustand(): Record<string, unknown> {
  return { ...zaehler, letzter, hooks: !!hooksAbmelden, geheimnisse_offen: geheimnisse.size, terminals_offen: relais.size };
}

// ---------------------------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------------------------
interface KnotenZeile { node_id: string; capabilities: unknown; cpu_cores: number | null; system_memory_mb: number | null }
type Abfrage = { query: <T>(sql: string, params: unknown[]) => Promise<{ rows: T[] }> };

function faehigkeit(caps: unknown): { parameters?: Record<string, unknown> } | null {
  if (!Array.isArray(caps)) return null;
  const c = caps.find((x) => !!x && typeof x === 'object' && (x as { id?: unknown }).id === RUNTIME_CAPABILITY);
  return (c as { parameters?: Record<string, unknown> } | undefined) ?? null;
}

const policyAktiv = (): boolean => process.env.SYNAPSE_COMPUTE_POLICY_ENABLED === '1';
const POLICY_SQL = RUNTIME_KNOTEN_POLICY_SQL;

/** Domain wie in der Claim-Route (routes/work-jobs.ts): Betreiberbindung, sonst 'pruefknoten:<id>'. Muss gleich sein, sonst kein Claim. */
function knotenDomain(nodeId: string): string {
  try { return computeResourceBinding(nodeId)?.hostResourceDomain ?? `pruefknoten:${nodeId}`; } catch { return `pruefknoten:${nodeId}`; }
}

/** Freigabe eines Claims (exportiert fuer Tests). Nur der Ziel-Knoten des Auftrags (scope knoten:<id>). */
export async function autorisiereRuntimeJob(
  node: { node_id: string; capabilities: unknown; cpu_cores?: number | null; system_memory_mb?: number | null },
  job: Pick<WorkJob, 'kind' | 'capability' | 'scope'>,
  client: Abfrage | null,
  schalter: () => Promise<boolean> = () => knotenAuftragSchalter('runtime_knoten'),
): Promise<WorkJobGrant | null> {
  if (job.kind !== RUNTIME_KIND || job.capability !== RUNTIME_CAPABILITY) return null;
  if (!(await schalter())) return null;
  if (job.scope !== RUNTIME_SCOPE_PRAEFIX + node.node_id) { zaehler.abgelehnt_fremder_knoten++; return null; }
  if (!faehigkeit(node.capabilities)) return null;
  if (policyAktiv() && client) {
    const p = await client.query<{ ok: boolean }>(
      `SELECT (${POLICY_SQL}) AS ok FROM (SELECT $1::text AS node_id) k LEFT JOIN compute_node_policy p ON p.node_id=k.node_id`, [node.node_id]);
    if (p.rows[0]?.ok !== true) return null;
  }
  const cpu = Math.max(1, Number(node.cpu_cores) || 4);
  const ram = Math.max(1024, Number(node.system_memory_mb) || 8192);
  return runtimeKnotenGrant(node.node_id, cpu, ram);
}

function runtimeKnotenGrant(nodeId: string, cpu: number, ram: number): WorkJobGrant {
  // Reserve wie beim Pruefknoten, dazu Platz fuer einen Terminal-Auftrag neben den kurzen Operationen.
  const reserve = Math.max(0, Math.trunc(Number(process.env.SYNAPSE_WORK_INTERACTIVE_RESERVE ?? 1)) || 0);
  return { resourceDomain: knotenDomain(nodeId), maxConcurrent: reserve + Math.trunc(envZahl('SYNAPSE_RUNTIME_KNOTEN_PARALLEL', 3)), budget: { cpu, ram, vram: 0, gpu: false } };
}

async function runtimeInstanzWorkNochGueltig(job: WorkJob, client: WorkJobClient): Promise<boolean> {
  if (job.kind === RUNTIME_KIND) return true;
  if (!job.ownerNode) return false;
  return job.kind === RUNTIME_INSTANZ_PROVISION_KIND
    ? runtimeInstanzProvisionJobErlaubt(job.id,job.ownerNode,job.scope,client,true)
    : job.kind === RUNTIME_INSTANZ_JOB_KIND && await runtimeInstanzWorkJobErlaubt(job.id, job.ownerNode, job.scope, client, true);
}

export const RUNTIME_KNOTEN_HOOKS: WorkJobHooks = {
  resourceDomain: knotenDomain,
  async authorizeJob(node, job, client) {
    if (job.kind === RUNTIME_KIND) return autorisiereRuntimeJob(node as unknown as KnotenZeile, job, client as unknown as Abfrage);
    if (job.capability !== RUNTIME_CAPABILITY) return null;
    const erlaubt = job.kind === RUNTIME_INSTANZ_PROVISION_KIND
      ? await runtimeInstanzProvisionJobErlaubt(job.id,node.node_id,job.scope,client,true)
      : job.kind === RUNTIME_INSTANZ_JOB_KIND && await runtimeInstanzWorkJobErlaubt(job.id,node.node_id,job.scope,client,true);
    if (!erlaubt) return null;
    return runtimeKnotenGrant(node.node_id, Math.max(1, Number(node.cpu_cores) || 4), Math.max(1024, Number(node.system_memory_mb) || 8192));
  },
  async inputStillCurrent(job, client) {
    // Beim Claim existiert noch kein Lease. authorizeJob hat die Knoten-/Instanzbindung im selben SQL-Lauf geprüft.
    const aktuell = job.ownerNode ? await runtimeInstanzWorkNochGueltig(job, client)
      : [RUNTIME_KIND,RUNTIME_INSTANZ_JOB_KIND,RUNTIME_INSTANZ_PROVISION_KIND].includes(job.kind);
    return aktuell && nutzlastPasst(job.inputRef, { jobId: job.id, richtung: 'eingabe' }, client);
  },
  async outputIsStaged(job, out, client) {
    return await runtimeInstanzWorkNochGueltig(job, client) && nutzlastPasst(out, { jobId: job.id, richtung: 'ausgabe' }, client);
  },
};

/** Hooks anmelden (einmal je Prozess; Aufruf im AgentRuntimeManager und vor jedem Auftrag). */
export function starteRuntimeKnotenVermittler(): Promise<void> {
  if (hooksAnmeldung) return hooksAnmeldung;
  hooksAnmeldung = (async () => {
    // Dynamisch: reverse-executor.ts ist gross; die Driver sollen ihn nicht schon beim Import laden.
    const { registriereWorkJobHooks } = await import('./reverse-executor.js');
    hooksAbmelden = registriereWorkJobHooks(RUNTIME_CAPABILITY, RUNTIME_KNOTEN_HOOKS);
    try { registriereInternQuelle('runtime_knoten_vermittler', () => runtimeKnotenVermittlerZustand()); } catch { /* Diagnose optional */ }
  })().catch((e) => { hooksAnmeldung = null; throw e; });
  return hooksAnmeldung;
}

// ---------------------------------------------------------------------------------------------
// Auftraege
// ---------------------------------------------------------------------------------------------
export interface RuntimeAuftrag {
  nodeId: string;
  runtime: string;
  nachricht: Record<string, unknown>;
  instanz?: RuntimeInstanzWorkZiel;
  bereitstellung?: {konto:string};
  /** anlegen/pull: lange Frist (knoten_lange_op_frist_ms). */
  lang?: boolean;
  /** stdin-Inhalt: nur Prozessspeicher, Abruf einmalig mit dem claimToken. */
  geheimnis?: Buffer;
  /** Gesamtfrist ueberschreiben (ms). */
  fristMs?: number;
}

const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function enqueueRuntimeInstanzAuftrag(
  a: RuntimeAuftrag, ziel: RuntimeInstanzWorkZiel,
  basis: Pick<import('@synapse/core').WorkJobInput, 'capability' | 'project' | 'resourceNeed' | 'priority' | 'idempotencyKey' | 'deadline'>,
  service: ReturnType<typeof createWorkJobService>,
): Promise<WorkJob> {
  const db = await getPool().connect();
  let geheimnisJob: string | null = null;
  try {
    await db.query('BEGIN');
    const b = await pruefeRuntimeInstanzWorkZiel(ziel, db, true);
    if (!b || b.knoten_id !== a.nodeId || a.nachricht.name !== b.container_name)
      throw new RuntimeKnotenFehler('runtime_instanz_verboten', 'Konto, Knoten oder Generation nicht berechtigt');
    const ref = await speichereNutzlast({ typ: RUNTIME_INSTANZ_JOB_KIND, nachricht: {
      ...a.nachricht, runtime: a.runtime, instanz: { id: b.id, generation: b.generation, docker_id: b.docker_id },
    } }, { richtung: 'eingabe' }, db);
    const job = await service.enqueue({ ...basis, kind: RUNTIME_INSTANZ_JOB_KIND, scope: runtimeInstanzWorkScope(b), inputRef: ref }, db);
    await bindeRuntimeInstanzWorkJob(job.id, b, db);
    await verknuepfeNutzlast(ref, job.id, db);
    if (a.geheimnis) {
      geheimnisJob = job.id;
      legeRuntimeGeheimnisAb(job.id,a.geheimnis,Math.max(1_000,Date.parse(basis.deadline ?? '') - Date.now() - 30_000));
    }
    await db.query('COMMIT');
    return job;
  } catch (e) {
    await db.query('ROLLBACK').catch(() => undefined);
    if (geheimnisJob) geheimnisse.delete(geheimnisJob);
    throw e;
  } finally { db.release(); }
}

async function enqueueRuntimeInstanzProvision(a:RuntimeAuftrag,konto:string,frist:number,service:ReturnType<typeof createWorkJobService>) {
  const db=await getPool().connect();
  try {
    await db.query('BEGIN');
    if (!await pruefeRuntimeInstanzProvision(konto,a.nodeId,db,true))
      throw new RuntimeKnotenFehler('runtime_instanz_provision_verboten','Konto oder Knoten-Policy lehnt Bereitstellung ab');
    const ref=await speichereNutzlast({typ:RUNTIME_INSTANZ_PROVISION_KIND,nachricht:a.nachricht},{richtung:'eingabe'},db);
    const job=await service.enqueue({kind:RUNTIME_INSTANZ_PROVISION_KIND,capability:RUNTIME_CAPABILITY,project:RUNTIME_PROJEKT,
      scope:runtimeInstanzProvisionScope(a.nodeId),inputRef:ref,resourceNeed:{cpu:1,ram:64,vram:0,gpu:false},
      priority:'interaktiv',idempotencyKey:'runtime-provision:'+randomUUID(),deadline:new Date(Date.now()+frist+30_000).toISOString()},db);
    await db.query('INSERT INTO runtime_instanz_provision_auftraege(job_id,knoten_id,konto_id) VALUES ($1,$2,$3)',[job.id,a.nodeId,konto]);
    await verknuepfeNutzlast(ref,job.id,db);
    await db.query('COMMIT');
    return job;
  } catch(e) { await db.query('ROLLBACK').catch(()=>undefined); throw e; }
  finally { db.release(); }
}

/** Ein Auftrag an genau einen Knoten; Rueckgabe = Ergebnis des Knotens ({ok, ...}). Wirft RuntimeKnotenFehler bei Transportproblemen. */
export async function runtimeAuftrag(a: RuntimeAuftrag): Promise<Record<string, unknown>> {
  if (!(await knotenAuftragSchalter('runtime_knoten'))) {
    zaehler.schalter_aus++;
    throw new RuntimeKnotenFehler('runtime_knoten_aus', 'Produkt-Schalter runtime_knoten AUS');
  }
  await starteRuntimeKnotenVermittler();
  const w = await leseRuntimeUeberwachungWerte();
  const claimMs = w.knoten_claim_ms;
  const gesamtMs = a.fristMs ?? (a.lang ? w.knoten_lange_op_frist_ms : w.knoten_op_frist_ms);
  zaehler.auftraege++;
  const t0 = Date.now();
  void raeumeNutzlastAuf();
  const service = createWorkJobService();
  const job = a.instanz
    ? await enqueueRuntimeInstanzAuftrag(a, a.instanz, {
      capability: RUNTIME_CAPABILITY, project: RUNTIME_PROJEKT,
      resourceNeed: { cpu: 1, ram: 64, vram: 0, gpu: false }, priority: 'interaktiv', idempotencyKey: 'runtime:' + randomUUID(),
      deadline: new Date(Date.now() + gesamtMs + 30_000).toISOString(),
    }, service)
    : a.bereitstellung ? await enqueueRuntimeInstanzProvision(a,a.bereitstellung.konto,gesamtMs,service)
    : await (async () => {
      const ref = await speichereNutzlast({ typ: 'runtime_auftrag', nachricht: { ...a.nachricht, runtime: a.runtime } }, { richtung: 'eingabe' });
      const job = await service.enqueue({
        kind: RUNTIME_KIND, capability: RUNTIME_CAPABILITY, project: RUNTIME_PROJEKT, scope: RUNTIME_SCOPE_PRAEFIX + a.nodeId, inputRef: ref,
        resourceNeed: { cpu: 1, ram: 64, vram: 0, gpu: false }, priority: 'interaktiv', idempotencyKey: 'runtime:' + randomUUID(),
        deadline: new Date(Date.now() + gesamtMs + 30_000).toISOString(),
      });
      await verknuepfeNutzlast(ref, job.id);
      return job;
    })();
  if (a.geheimnis && !a.instanz) legeRuntimeGeheimnisAb(job.id, a.geheimnis, gesamtMs);
  const op = String(a.nachricht.op ?? '?');
  try {
    for (;;) {
      await warte(envZahl('SYNAPSE_RUNTIME_KNOTEN_POLL_MS', 250));
      const j = await service.get(job.id, RUNTIME_PROJEKT);
      if (!j) throw new RuntimeKnotenFehler('runtime_knoten_auftrag_weg', `Auftrag ${job.id} nicht mehr vorhanden`);
      if (j.state === 'completed' && j.outputRef) {
        const aus = await leseNutzlast(j.outputRef) as { ergebnis?: Record<string, unknown> } | null;
        if (!aus?.ergebnis) { zaehler.knoten_fehler++; throw new RuntimeKnotenFehler('runtime_knoten_ohne_ergebnis', `Knoten ${a.nodeId} lieferte kein Ergebnis (${op})`); }
        zaehler.fertig++;
        letzter = { job: job.id, op, knoten: a.nodeId, ms: Date.now() - t0, ok: aus.ergebnis.ok === true };
        return aus.ergebnis;
      }
      if (['failed', 'cancelled', 'expired'].includes(j.state)) {
        zaehler.knoten_fehler++;
        letzter = { job: job.id, op, knoten: a.nodeId, state: j.state, fehler: j.errorCode };
        throw new RuntimeKnotenFehler('runtime_knoten_auftrag_' + j.state, `Auftrag ${job.id} (${op}) ${j.state}${j.errorCode ? ' (' + j.errorCode + ')' : ''} auf Knoten ${a.nodeId}`);
      }
      const offen = j.state === 'pending';
      if ((offen && Date.now() - t0 > claimMs) || Date.now() - t0 > gesamtMs) {
        await getPool().query("UPDATE work_jobs SET state='cancelled',updated_at=clock_timestamp() WHERE id=$1 AND state='pending'", [job.id]).catch(() => undefined);
        letzter = { job: job.id, op, knoten: a.nodeId, state: j.state, fehler: offen ? 'nicht uebernommen' : 'Frist' };
        if (offen) {
          zaehler.nicht_uebernommen++;
          throw new RuntimeKnotenFehler('runtime_knoten_nicht_erreichbar', `Knoten ${a.nodeId} hat '${op}' nicht innerhalb von ${claimMs} ms uebernommen (Tray-Haken Agenten-Runtime, Heartbeat, Schalter pruefen)`);
        }
        zaehler.frist++;
        throw new RuntimeKnotenFehler('runtime_knoten_frist', `Knoten ${a.nodeId} hat '${op}' nicht innerhalb von ${gesamtMs} ms abgeschlossen`);
      }
    }
  } finally {
    geheimnisse.delete(job.id);
  }
}

// ---------------------------------------------------------------------------------------------
// Terminal-Relais (Long-Poll ueber die bestehende Knoten-Verbindung)
// ---------------------------------------------------------------------------------------------
/**
 * Ein Terminal ist ein langer runtime_auftrag (op 'terminal'). Der Knoten schickt die Ausgabe per
 * POST /api/embedding-nodes/:nodeId/runtime-terminal/:jobId/ausgabe und holt Eingabe/Groesse/Schliessen per Long-Poll
 * POST .../eingabe (hoechstens 25 s). Relais nur im Prozessspeicher DIESER API (ein API-Prozess); nach einem API-Neustart
 * meldet die Route terminal_unbekannt und der Knoten beendet die Sitzung. Der Duplex-Strom hat die Form, die
 * terminal-sessions.ts erwartet (data/end/error, write, end/destroy).
 */
interface RelaisSitzung {
  stream: Duplex;
  eingabe: Buffer[];
  groesse: { cols: number; rows: number } | null;
  geschlossen: boolean;
  exitCode: number | null;
  wartende: Array<() => void>;
}
const relais = new Map<string, RelaisSitzung>();
function wecke(s: RelaisSitzung): void { for (const f of s.wartende.splice(0)) f(); }

export interface TerminalRelaisAuftrag {
  nodeId: string; runtime: string; name: string; cmd: string[]; env: string[]; workingDir: string; cols: number; rows: number;
}
export interface TerminalRelaisVerbindung {
  stream: NodeJS.ReadWriteStream;
  exec: { resize(options: { h: number; w: number }): Promise<unknown>; inspect(): Promise<{ ExitCode?: number | null }> };
}

/** Relais-Sitzung anlegen (exportiert fuer Tests); jobId = work_job des Terminals. */
export function legeTerminalRelaisAn(jobId: string): TerminalRelaisVerbindung {
  const s: RelaisSitzung = { stream: null as unknown as Duplex, eingabe: [], groesse: null, geschlossen: false, exitCode: null, wartende: [] };
  s.stream = new Duplex({
    read() { /* Ausgabe kommt per terminalAusgabe */ },
    write(chunk: Buffer | string, _enc, cb) {
      if (s.geschlossen) { cb(new Error('Terminal-Sitzung ist geschlossen')); return; }
      s.eingabe.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      wecke(s);
      cb();
    },
    final(cb) { s.geschlossen = true; wecke(s); cb(); },
    destroy(err, cb) { s.geschlossen = true; wecke(s); cb(err); },
  });
  relais.set(jobId, s);
  return {
    stream: s.stream,
    exec: {
      resize: async ({ h, w }) => { s.groesse = { cols: w, rows: h }; wecke(s); },
      inspect: async () => ({ ExitCode: s.exitCode }),
    },
  };
}

/** Ausgabe bzw. Ende vom Knoten. false = Sitzung unbekannt (Knoten beendet). */
export function terminalAusgabe(jobId: string, daten: Buffer | null, ende: { exitCode: number | null } | null): boolean {
  const s = relais.get(jobId);
  if (!s) return false;
  if (daten && daten.length) s.stream.push(daten);
  if (ende) {
    s.exitCode = ende.exitCode;
    s.geschlossen = true;
    wecke(s);
    s.stream.push(null);
    relais.delete(jobId);
  }
  return true;
}

/** Long-Poll des Knotens: wartet bis Eingabe/Groesse/Schliessen oder warteMs. null = Sitzung unbekannt. */
export async function terminalEingabe(jobId: string, warteMs: number): Promise<{ eingabe: string[]; groesse: { cols: number; rows: number } | null; schliessen: boolean } | null> {
  const s = relais.get(jobId);
  if (!s) return null;
  if (!s.eingabe.length && !s.groesse && !s.geschlossen && warteMs > 0) {
    await new Promise<void>((r) => { const t = setTimeout(r, warteMs); s.wartende.push(() => { clearTimeout(t); r(); }); });
  }
  const eingabe = s.eingabe.splice(0).map((b) => b.toString('base64'));
  const groesse = s.groesse;
  s.groesse = null;
  if (s.geschlossen) relais.delete(jobId);
  return { eingabe, groesse, schliessen: s.geschlossen };
}

/** Terminal auf einem Knoten starten: Auftrag anlegen, auf Uebernahme warten, Relais-Strom zurueck. */
export async function starteTerminalRelais(a: TerminalRelaisAuftrag): Promise<TerminalRelaisVerbindung> {
  if (!(await knotenAuftragSchalter('runtime_knoten'))) throw new RuntimeKnotenFehler('runtime_knoten_aus', 'Produkt-Schalter runtime_knoten AUS');
  await starteRuntimeKnotenVermittler();
  const w = await leseRuntimeUeberwachungWerte();
  const service = createWorkJobService();
  void raeumeNutzlastAuf();
  const ref = await speichereNutzlast({ typ: 'runtime_auftrag', nachricht: { op: 'terminal', runtime: a.runtime, name: a.name, cmd: a.cmd, env: a.env,
    workingDir: a.workingDir, cols: a.cols, rows: a.rows } }, { richtung: 'eingabe' });
  const job = await service.enqueue({
    kind: RUNTIME_KIND, capability: RUNTIME_CAPABILITY, project: RUNTIME_PROJEKT, scope: RUNTIME_SCOPE_PRAEFIX + a.nodeId, inputRef: ref,
    resourceNeed: { cpu: 1, ram: 64, vram: 0, gpu: false }, priority: 'interaktiv', idempotencyKey: 'runtime-terminal:' + randomUUID(),
    deadline: new Date(Date.now() + envZahl('SYNAPSE_RUNTIME_KNOTEN_TERMINAL_MAX_MS', 12 * 3_600_000)).toISOString(),
  });
  await verknuepfeNutzlast(ref, job.id);
  const verbindung = legeTerminalRelaisAn(job.id);
  zaehler.terminals = (zaehler.terminals ?? 0) + 1;
  const t0 = Date.now();
  for (;;) {
    await warte(envZahl('SYNAPSE_RUNTIME_KNOTEN_POLL_MS', 250));
    const j = await service.get(job.id, RUNTIME_PROJEKT);
    if (j && ['leased', 'staged', 'completed'].includes(j.state)) return verbindung;
    if (!j || ['failed', 'cancelled', 'expired'].includes(j.state) || Date.now() - t0 > w.knoten_claim_ms) {
      relais.delete(job.id);
      await getPool().query("UPDATE work_jobs SET state='cancelled',updated_at=clock_timestamp() WHERE id=$1 AND state='pending'", [job.id]).catch(() => undefined);
      zaehler.nicht_uebernommen++;
      throw new RuntimeKnotenFehler('runtime_knoten_nicht_erreichbar', `Knoten ${a.nodeId} hat das Terminal nicht innerhalb von ${w.knoten_claim_ms} ms uebernommen`);
    }
  }
}

export interface KnotenStand {
  frisch: boolean;
  faehig: boolean;
  container: Record<string, unknown> | null;
  max_mb?: number | null;
  max_cpu?: number | null;
}

/** Letzter Heartbeat-Stand eines Knotens (Faehigkeit agent_runtime). null = unbekannt oder vom User gesperrt. */
export async function knotenStand(nodeId: string): Promise<KnotenStand | null> {
  const r = await getPool().query<{ capabilities: unknown; frisch: boolean }>(
    `SELECT capabilities, (letzter_kontakt > now() - make_interval(secs => $2)) AS frisch FROM embedding_knoten WHERE node_id=$1 AND NOT gesperrt_vom_user`,
    [nodeId, envZahl('SYNAPSE_WORK_NODE_FRESHNESS_SECONDS', 120)]);
  const z = r.rows[0];
  if (!z) return null;
  const c = faehigkeit(z.capabilities);
  const p = c?.parameters ?? {};
  const container = p.container && typeof p.container === 'object' ? p.container as Record<string, unknown> : null;
  return { frisch: z.frisch === true, faehig: !!c, container, max_mb: typeof p.max_mb === 'number' ? p.max_mb : null, max_cpu: typeof p.max_cpu === 'number' ? p.max_cpu : null };
}
