/** P20-T14: additive Work-Job-Familie im vorhandenen embedding-nodes-Vertrag. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  API_CONTRACT_HEADER, apiCapabilitiesForClient, computeResourceBinding,
  createWorkJobService, WorkJobError, validateWorkReference, validateWorkResources,
  knotenAuftragSchalter, embeddingAuftragWerte, leseNutzlast, speichereNutzlast, nutzlastLeaseGueltig, nutzlastMaxBytes, NutzlastFehler,
  RUNTIME_INSTANZ_JOB_KIND, RUNTIME_INSTANZ_PROVISION_KIND, runtimeInstanzenAktiv, runtimeInstanzWorkJobErlaubt, runtimeInstanzProvisionJobErlaubt,
  type WorkJobService, type WorkJobInput, type WorkIdentity,
} from '@synapse/core';
import { validateToken, type AuthTokenRow } from '../services/auth.js';
import { RUNTIME_KIND, holeRuntimeGeheimnis, terminalAusgabe, terminalEingabe } from '../services/runtime-knoten-vermittler.js';
import { istTrayEndpunktNutzlast, trayEndpunktLease, trayEndpunktStart, trayEndpunktAusgabe } from '../services/tray-endpunkt-vermittler.js';

export interface WorkJobRouteDependencies {
  validateToken?: (token: string) => Promise<AuthTokenRow | null>;
  service?: WorkJobService;
}
type LeaseBody = {
  bootGeneration?: string; claimToken?: string; limit?: number; leaseSeconds?: number;
  /** P22-T341: optional nur diese Auftragsarten claimen (Pruef- und Embedding-Schleife eines Knotens balgen sich sonst). */
  kinds?: unknown;
  /** P22-T341: optional nur diese Prioritaeten claimen (Knoten mit nur noch Such-Reserve frei: ['interaktiv']). */
  priorities?: unknown;
  inputRef?: unknown; outputRef?: unknown;
};
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export async function registerWorkJobRoutes(
  fastify: FastifyInstance, overrides: WorkJobRouteDependencies = {},
): Promise<void> {
  const authenticate = overrides.validateToken ?? validateToken;
  // Default-off darf weder neue Konfiguration noch eine neue DB-Abhängigkeit initialisieren.
  let current = overrides.service;
  const service = (): WorkJobService => current ??= createWorkJobService({
    // P24-T17: ohne Betreiberbindung bekommen Knoten die Domain 'pruefknoten:<id>' (gleich der Grant-Domain des
    // Pruefknoten-Vermittlers); sonst blieb claim() fuer Pruefknoten immer leer. Andere Capabilities pruefen ihre Domain selbst.
    resourceDomain: nodeId => computeResourceBinding(nodeId)?.hostResourceDomain ?? `pruefknoten:${nodeId}`,
  });
  async function principal(request: FastifyRequest): Promise<AuthTokenRow | null> {
    const token = /^Bearer\s+(.+)$/i.exec(String(request.headers.authorization ?? '').trim())?.[1];
    return token ? authenticate(token) : null;
  }
  // P24-T17: Gate = Env SYNAPSE_WORK_JOBS_ENABLED=1 ODER Produkt-Schalter pruefknoten (PG); das Vertrags-Feature bleibt Pflicht.
  async function enabled(request: FastifyRequest,reply: FastifyReply): Promise<boolean> {
    const negotiated = apiCapabilitiesForClient(request.headers[API_CONTRACT_HEADER]);
    // Mit Schalter pruefknoten reicht der Schalter allein (Koordinator 26.11.2026); sonst wie bisher Env + Vertrags-Feature.
    // P24-T23: ebenso mit Schalter runtime_knoten (Agenten-Runtimes auf Tray-Knoten).
    const schalter = await knotenAuftragSchalter('pruefknoten') || await knotenAuftragSchalter('runtime_knoten') || await knotenAuftragSchalter('tray_endpunkt_auftrag');
    const an = schalter || (process.env.SYNAPSE_WORK_JOBS_ENABLED === '1' && !!negotiated?.features.includes('compute_resources'));
    if (!an) {
      reply.code(503).send({success:false,error:'work_jobs_disabled'});
      return false;
    }
    return true;
  }
  async function admin(request: FastifyRequest,reply: FastifyReply): Promise<boolean> {
    const auth = await principal(request);
    if (!auth || !['access','session'].includes(auth.kind)) {
      reply.code(403).send({success:false,error:'admin_token_required'});
      return false;
    }
    return enabled(request,reply);
  }
  async function identity(request: FastifyRequest<{Params:{nodeId:string};Body:LeaseBody}>,
    reply: FastifyReply): Promise<WorkIdentity | null> {
    const auth = await principal(request);
    const nodeId = request.params.nodeId;
    if (auth?.kind !== 'service' || auth.scope !== 'compute-node:'+nodeId) {
      reply.code(403).send({success:false,error:'node_token_mismatch'});
      return null;
    }
    if (!await enabled(request,reply)) return null;
    if (!UUID.test(request.body?.bootGeneration ?? '')) {
      reply.code(400).send({success:false,error:'invalid_work_identity'});
      return null;
    }
    // Ausschließlich validierter API-Ausweis; ein authHash im Clientbody wird ignoriert.
    return {nodeId,bootGeneration:request.body.bootGeneration!,authHash:auth.token_hash};
  }
  function runtimeLeaseAktuell(lease:{kind:string;scope:string},id:string,nodeId:string): Promise<boolean> | boolean {
    if (lease.kind === RUNTIME_INSTANZ_JOB_KIND) return runtimeInstanzWorkJobErlaubt(id,nodeId,lease.scope);
    if (lease.kind === RUNTIME_INSTANZ_PROVISION_KIND) return runtimeInstanzProvisionJobErlaubt(id,nodeId,lease.scope);
    return true;
  }
  function error(reply: FastifyReply,exception: unknown) {
    if (exception instanceof WorkJobError)
      return reply.code(exception.code === 'idempotency_conflict' ? 409 : 400)
        .send({success:false,error:exception.code});
    throw exception;
  }
  fastify.post<{Body:WorkJobInput}>('/api/embedding-nodes/work/jobs',async(request,reply)=>{
    if (!await admin(request,reply)) return;
    try {
      if (request.body?.kind === RUNTIME_INSTANZ_JOB_KIND || request.body?.kind === RUNTIME_INSTANZ_PROVISION_KIND ||
          (request.body?.kind === RUNTIME_KIND && await runtimeInstanzenAktiv()))
        return reply.code(403).send({success:false,error:'runtime_interner_auftrag_erforderlich'});
      validateWorkReference(request.body?.inputRef);
      validateWorkResources(request.body?.resourceNeed);
      return reply.code(201).send({success:true,job:await service().enqueue(request.body)});
    } catch(exception) {return error(reply,exception);}
  });
  fastify.get<{Params:{jobId:string};Querystring:{project?:string}}>(
    '/api/embedding-nodes/work/jobs/:jobId',async(request,reply)=>{
      if (!await admin(request,reply)) return;
      if (!request.query.project) return reply.code(400).send({success:false,error:'project_required'});
      const found=await service().get(request.params.jobId,request.query.project);
      if (!found) return reply.code(404).send({success:false,error:'work_job_not_found'});
      const {claimToken:_private,...visible}=found;
      return reply.send({success:true,job:visible});
    });
  fastify.post<{Params:{nodeId:string};Body:LeaseBody}>(
    '/api/embedding-nodes/:nodeId/work/claims',async(request,reply)=>{
      const who=await identity(request,reply);
      if (!who) return;
      try {return reply.send({success:true,claims:await service().claim(who,{
        limit:request.body.limit,leaseSeconds:request.body.leaseSeconds,
        kinds:Array.isArray(request.body.kinds)?request.body.kinds.filter((k):k is string=>typeof k==='string').slice(0,8):undefined,
        priorities:Array.isArray(request.body.priorities)?request.body.priorities.filter((p):p is string=>typeof p==='string').slice(0,4):undefined}),policyReady:service().ready(),
        // P22-T341: Schalterstand und PG-Einstellwerte (parallel, Such-Reserve, Takt) fuer die Embedding-Schleife des Knotens.
        ...(Array.isArray(request.body.kinds)&&request.body.kinds.includes('embedding')
          ?await (async()=>{const w=await embeddingAuftragWerte();return {embeddingAuftrag:await knotenAuftragSchalter('embedding_knoten_auftrag'),
            parallel:w.knoten_parallel,sucheReserve:w.suche_reserve,taktMs:w.takt_an_ms};})():{})});}
      catch(exception) {return error(reply,exception);}
    });
  // P24-T17: Nutzlast lesen/ablegen - nur der Besitzer mit gueltigem Lease (claimToken). Allgemein fuer alle Auftragsarten.
  fastify.post<{Params:{nodeId:string;jobId:string};Body:LeaseBody}>(
    '/api/embedding-nodes/:nodeId/work/jobs/:jobId/nutzlast/lesen',async(request,reply)=>{
      const who=await identity(request,reply);
      if (!who) return;
      const token=request.body?.claimToken??'';
      if (!UUID.test(token) || !UUID.test(request.params.jobId)) return reply.code(400).send({success:false,error:'invalid_work_lease'});
      const lease=await nutzlastLeaseGueltig({jobId:request.params.jobId,nodeId:who.nodeId,bootGeneration:who.bootGeneration,authHash:who.authHash,claimToken:token});
      if (!lease || !await runtimeLeaseAktuell(lease,request.params.jobId,who.nodeId))
        return reply.code(409).send({success:false,error:'lease_ungueltig'});
      if (istTrayEndpunktNutzlast(lease.input_ref)) {
        const a = await trayEndpunktLease(who, request.params.jobId, token);
        if (!a) return reply.code(409).send({success:false,error:'endpunkt_lease_ungueltig'});
        return reply.send({success:true,inputRef:lease.input_ref,daten:a.eingabe});
      }
      try { return reply.send({success:true,inputRef:lease.input_ref,daten:await leseNutzlast(lease.input_ref)}); }
      catch (e: unknown) { if (e instanceof NutzlastFehler) { const f = e as NutzlastFehler; return reply.code(404).send({success:false,error:f.code}); } throw e; }
    });
  fastify.post<{Params:{nodeId:string;jobId:string};Body:LeaseBody&{daten?:unknown}}>(
    '/api/embedding-nodes/:nodeId/work/jobs/:jobId/nutzlast',{bodyLimit:nutzlastMaxBytes()+1024*1024},async(request,reply)=>{
      const who=await identity(request as unknown as FastifyRequest<{Params:{nodeId:string};Body:LeaseBody}>,reply);
      if (!who) return;
      const token=request.body?.claimToken??'';
      if (!UUID.test(token) || !UUID.test(request.params.jobId)) return reply.code(400).send({success:false,error:'invalid_work_lease'});
      const lease=await nutzlastLeaseGueltig({jobId:request.params.jobId,nodeId:who.nodeId,bootGeneration:who.bootGeneration,authHash:who.authHash,claimToken:token});
      if (!lease || !await runtimeLeaseAktuell(lease,request.params.jobId,who.nodeId))
        return reply.code(409).send({success:false,error:'lease_ungueltig'});
      if (istTrayEndpunktNutzlast(lease.input_ref)) {
        const a = await trayEndpunktLease(who, request.params.jobId, token);
        if (!a) return reply.code(409).send({success:false,error:'endpunkt_lease_ungueltig'});
        const outputRef = trayEndpunktAusgabe(a, request.body?.daten);
        return outputRef ? reply.send({success:true,outputRef}) : reply.code(400).send({success:false,error:'endpunkt_ausgabe_ungueltig'});
      }
      try { return reply.send({success:true,outputRef:await speichereNutzlast(request.body?.daten,{richtung:'ausgabe',jobId:request.params.jobId})}); }
      catch (e: unknown) { if (e instanceof NutzlastFehler) { const f = e as NutzlastFehler; return reply.code(413).send({success:false,error:f.code,message:f.message}); } throw e; }
    });
  for (const phase of ['start', 'aktiv'] as const) {
    fastify.post<{Params:{nodeId:string;jobId:string};Body:LeaseBody}>(
      '/api/embedding-nodes/:nodeId/work/jobs/:jobId/endpunkt-' + phase, async (request: FastifyRequest<{Params:{nodeId:string;jobId:string};Body:LeaseBody}>, reply: FastifyReply) => {
        const who = await identity(request, reply);
        if (!who) return;
        const token = request.body?.claimToken ?? '';
        if (!UUID.test(token) || !UUID.test(request.params.jobId)) return reply.code(400).send({success:false,error:'invalid_work_lease'});
        const a = await trayEndpunktLease(who, request.params.jobId, token);
        if (!a) return reply.code(409).send({success:false,error:'endpunkt_lease_ungueltig'});
        if (phase === 'aktiv') return a.gestartet ? reply.send({success:true})
          : reply.code(409).send({success:false,error:'endpunkt_nicht_gestartet'});
        const start = trayEndpunktStart(a);
        if (!start) return reply.code(409).send({success:false,error:'endpunkt_start_nicht_verfuegbar'});
        return reply.header('Cache-Control', 'no-store').send({success:true,...start});
      });
  }
  // P24-T23: stdin-Inhalt (Daemon-Zugang, CA-Bundle) eines runtime_auftrag einmalig an den Besitzer des Leases (nur Prozessspeicher, nie PG).
  fastify.post<{Params:{nodeId:string;jobId:string};Body:LeaseBody}>(
    '/api/embedding-nodes/:nodeId/work/jobs/:jobId/geheimnis',async(request,reply)=>{
      const who=await identity(request,reply);
      if (!who) return;
      const token=request.body?.claimToken??'';
      if (!UUID.test(token) || !UUID.test(request.params.jobId)) return reply.code(400).send({success:false,error:'invalid_work_lease'});
      const lease=await nutzlastLeaseGueltig({jobId:request.params.jobId,nodeId:who.nodeId,bootGeneration:who.bootGeneration,authHash:who.authHash,claimToken:token});
      if (!lease) return reply.code(409).send({success:false,error:'lease_ungueltig'});
      if (lease.kind === RUNTIME_INSTANZ_JOB_KIND && !await runtimeInstanzWorkJobErlaubt(request.params.jobId, who.nodeId, lease.scope))
        return reply.code(409).send({success:false,error:'lease_ungueltig'});
      const inhalt=holeRuntimeGeheimnis(request.params.jobId);
      if (!inhalt) return reply.code(404).send({success:false,error:'geheimnis_fehlt'});
      return reply.send({success:true,inhalt_b64:inhalt.toString('base64')});
    });
  // P24-T23: Terminal-Relais einer Knoten-Runtime (Long-Poll ueber die bestehende Knoten-Verbindung; nur Besitzer des Leases).
  async function terminalLease(request: FastifyRequest<{Params:{nodeId:string;jobId:string};Body:LeaseBody}>, reply: FastifyReply): Promise<boolean> {
    const who=await identity(request as unknown as FastifyRequest<{Params:{nodeId:string};Body:LeaseBody}>,reply);
    if (!who) return false;
    const token=request.body?.claimToken??'';
    if (!UUID.test(token) || !UUID.test(request.params.jobId)) { reply.code(400).send({success:false,error:'invalid_work_lease'}); return false; }
    const lease=await nutzlastLeaseGueltig({jobId:request.params.jobId,nodeId:who.nodeId,bootGeneration:who.bootGeneration,authHash:who.authHash,claimToken:token});
    if (!lease || lease.kind === RUNTIME_INSTANZ_JOB_KIND || lease.kind === RUNTIME_INSTANZ_PROVISION_KIND) { reply.code(409).send({success:false,error:'lease_ungueltig'}); return false; }
    return true;
  }
  fastify.post<{Params:{nodeId:string;jobId:string};Body:LeaseBody&{daten_b64?:unknown;ende?:unknown}}>(
    '/api/embedding-nodes/:nodeId/runtime-terminal/:jobId/ausgabe',{bodyLimit:4*1024*1024},async(request,reply)=>{
      if (!await terminalLease(request,reply)) return;
      const daten=typeof request.body?.daten_b64==='string'?Buffer.from(request.body.daten_b64,'base64'):null;
      const e=request.body?.ende as {exitCode?:unknown}|undefined;
      const ok=terminalAusgabe(request.params.jobId,daten,e&&typeof e==='object'?{exitCode:typeof e.exitCode==='number'?e.exitCode:null}:null);
      if (!ok) return reply.code(404).send({success:false,error:'terminal_unbekannt'});
      return reply.send({success:true});
    });
  fastify.post<{Params:{nodeId:string;jobId:string};Body:LeaseBody&{warte_ms?:unknown}}>(
    '/api/embedding-nodes/:nodeId/runtime-terminal/:jobId/eingabe',async(request,reply)=>{
      if (!await terminalLease(request,reply)) return;
      const warteMs=Math.max(0,Math.min(25_000,Number(request.body?.warte_ms)||25_000));
      const r=await terminalEingabe(request.params.jobId,warteMs);
      if (!r) return reply.code(404).send({success:false,error:'terminal_unbekannt'});
      return reply.send({success:true,...r});
    });
  for (const action of ['renew','stage','complete','release'] as const) {
    fastify.post<{Params:{nodeId:string;jobId:string};Body:LeaseBody}>(
      '/api/embedding-nodes/:nodeId/work/jobs/:jobId/'+action,async(request,reply)=>{
        const who=await identity(request,reply);
        if (!who) return;
        const body=request.body;
        if (!UUID.test(body.claimToken??'') || !UUID.test(request.params.jobId))
          return reply.code(400).send({success:false,error:'invalid_work_lease'});
        try {
          const jobId=request.params.jobId;
          const token=body.claimToken!;
          if (action==='complete') return reply.send({success:true,
            ...await service().complete(who,jobId,token,validateWorkReference(body.inputRef))});
          const accepted=action==='renew' ? await service().renew(who,jobId,token,body.leaseSeconds)
            : action==='stage' ? await service().stage(who,jobId,token,validateWorkReference(body.outputRef))
            : await service().release(who,jobId,token);
          return reply.send({success:true,accepted});
        } catch(exception) {return error(reply,exception);}
      });
  }
}
