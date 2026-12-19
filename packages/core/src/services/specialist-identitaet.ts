/** P22-T15: Explizites Ziel name="identity:<UUID>" (kein Namensfallback). */
import { getPool } from '../db/client.js';
import { mitAgentAufrufKontext, aktuellerAgentAufruf, leseAgentBezugModus, loeseAgentZiel, type AgentZiel } from './agent-bezug.js';
import { enqueueSpecialistJob, waitForSpecialistJob, type SpecialistAction } from './specialist-queue.js';
import { getWrapperStatus, listWrapperStatus, steuereHeartbeat } from './wrapper-status.js';
import { inboxEmpfaengerSchluessel, leseInboxRueckstaende, postToInbox } from './inbox.js';
import { geordneterWakeWeg } from './agent-startort-zustellung.js';

async function fuehreSpecialistHeartbeat(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const project = typeof args.project === 'string' ? args.project.trim() : '';
  if (!project) return { success: false, error: 'project_fehlt' };
  const id = args.identity_id;
  const name = args.name;
  if (id !== undefined && (typeof id !== 'string' || !id.trim() || Array.isArray(name))) {
    return { success: false, error: 'specialist_heartbeat_ziel_ungueltig' };
  }
  const namen = name === undefined ? [] : Array.isArray(name) ? name : [name];
  if (name !== undefined && (!namen.length || namen.some(n => typeof n !== 'string' || !n.trim()))) {
    return { success: false, error: 'specialist_heartbeat_ziel_ungueltig' };
  }
  const enabled = args.heartbeat_enabled;
  const intervalMs = args.heartbeat_interval_ms;
  if ((enabled !== undefined && typeof enabled !== 'boolean') ||
      (intervalMs !== undefined && intervalMs !== null && (typeof intervalMs !== 'number' || !Number.isInteger(intervalMs)))) {
    return { success: false, error: 'specialist_heartbeat_wert_ungueltig' };
  }
  const konfiguration = {
    ...(typeof enabled === 'boolean' ? { enabled } : {}),
    ...(intervalMs === null || typeof intervalMs === 'number' ? { intervalMs } : {}),
  };

  try {
    let ziele: AgentZiel[] | null = null;
    if (typeof id === 'string' || namen.length) {
      const modus = (aktuellerAgentAufruf()?.bezug ?? await leseAgentBezugModus()).modus;
      const zeilen = await listWrapperStatus(project);
      ziele = [];
      for (const n of typeof id === 'string' ? [name ?? 'identity:' + id] : namen) {
        const zielId = typeof id === 'string' ? id : n.startsWith('identity:') ? n.slice(9) : null;
        if (zielId !== null) {
          if (!zielId || (n.startsWith('identity:') && n !== 'identity:' + zielId)) {
            return { success: false, error: 'specialist_heartbeat_ziel_ungueltig' };
          }
          if (modus === 'alt') return { success: false, error: 'specialist_identity_im_altmodus' };
          if (!zeilen.some(z => z.identityId === zielId)) return { success: false, error: 'specialist_heartbeat_ziel_fehlt' };
          ziele.push(await loeseAgentZiel(project, { identity_id: zielId, ...(n.startsWith('identity:') ? {} : { agent_id: n }) }));
          continue;
        }
        const treffer = zeilen.filter(z => z.agentName === n);
        if (!treffer.length) return { success: false, error: 'specialist_heartbeat_ziel_fehlt', name: n };
        if (treffer.length > 1) return { success: false, error: 'specialist_heartbeat_ziel_mehrdeutig', name: n };
        const z = treffer[0];
        ziele.push(z.identityId
          ? { art: 'identity', project, agent_id: z.agentName, identity_id: z.identityId }
          : { art: 'legacy', project, agent_id: z.agentName });
      }
    }
    const uebersicht = await steuereHeartbeat(project, ziele, konfiguration);
    if (ziele && !uebersicht.agenten.length) return { success: false, error: 'specialist_heartbeat_ziel_fehlt', ...uebersicht };
    return { success: true, ...uebersicht };
  } catch (error) {
    return { success: false, error: 'heartbeat_failure', message: (error as Error).message };
  }
}

/** null = unveränderter Legacy-Handler. Gleiches Routing für REST und stdio. */
export async function fuehreSpecialistIdentitaetsAktion(
  args: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  if (args.action === 'heartbeat') return fuehreSpecialistHeartbeat(args);
  if (args.action === 'wake' && typeof args.project === 'string' && typeof args.name === 'string' && !args.name.startsWith('identity:')) {
    const project = args.project;
    const bezug = aktuellerAgentAufruf()?.bezug ?? await leseAgentBezugModus();
    const ziel = bezug.modus !== 'alt' ? await loeseAgentZiel(project, { agent_id: args.name }).catch(() => null) : null;
    if (ziel?.art === 'identity' && await geordneterWakeWeg(project, ziel.identity_id)) {
      if (typeof args.message !== 'string' || !args.message) throw new Error('specialist_wake_nachricht_fehlt');
      const inbox = await mitAgentAufrufKontext({ principal: aktuellerAgentAufruf()?.principal ?? null, bezug }, () =>
        postToInbox(aktuellerAgentAufruf()?.principal?.agent_id ?? 'specialist-wake', ziel, String(args.message), project));
      return { success: true, queued: true, name: ziel.agent_id, inboxId: inbox.id, notified: false };
    }
  }
  const specs = args.action === 'spawn_batch' && Array.isArray(args.specialists) ? args.specialists : null;
  const namen = Array.isArray(args.name) ? args.name : null;
  const hatId = typeof args.name === 'string' && args.name.startsWith('identity:')
    || namen?.some(n => typeof n === 'string' && n.startsWith('identity:'))
    || specs?.some(s => s && typeof s === 'object' && typeof s.name === 'string' && s.name.startsWith('identity:'));
  if (!hatId) return null;
  if (!aktuellerAgentAufruf()) return mitAgentAufrufKontext(
    {principal:null,bezug:await leseAgentBezugModus()},()=>fuehreSpecialistIdentitaetsAktion(args));
  if (aktuellerAgentAufruf()?.bezug.modus === 'alt') return {success:false,error:'specialist_identity_im_altmodus'};
  if (namen || specs) {
    const items = specs ?? namen!.map(name => ({name}));
    const results: Record<string,unknown>[] = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') throw new Error('specialist_batch_ziel_ungueltig');
      const teil = { ...args,...item,action:specs ? 'spawn' : args.action };
      const identityResult = await fuehreSpecialistIdentitaetsAktion(teil);
      if (identityResult) results.push(identityResult);
      else {
        const action = String(teil.action ?? '');
        if (['spawn','stop','purge','update_skill'].includes(action)) {
          const j=await enqueueSpecialistJob({project:String(teil.project),action:action as SpecialistAction,args:teil});
          const r=await waitForSpecialistJob(j.id,60_000);
          results.push(r.status==='done' ? r.result ?? {success:true} : {success:false,status:r.status,error:r.error});
        } else results.push({success:false,error:'specialist_batch_aktion_unbekannt'});
      }
    }
    return {success:results.every(r=>r.success!==false),count:results.length,results};
  }
  if (typeof args.name !== 'string' || !args.name.startsWith('identity:')) return null;
  const project = typeof args.project === 'string' ? args.project : '';
  const bezug = aktuellerAgentAufruf()?.bezug ?? await leseAgentBezugModus();
  if (bezug.modus === 'alt') return { success: false, error: 'specialist_identity_im_altmodus' };
  const ziel = await loeseAgentZiel(project, { identity_id: args.name.slice(9) });
  if (ziel.art !== 'identity') throw new Error('specialist_ziel_ungueltig');
  const action = String(args.action ?? '');
  if (action === 'status') {
    const status = await getWrapperStatus(ziel, project, args.alle === true || args.alle === 'true');
    const inbox = status ? (await leseInboxRueckstaende([status])).get(inboxEmpfaengerSchluessel(status)) : undefined;
    return { success: !!status, specialist: status ? { ...status, inbox } : status, identity_id: ziel.identity_id };
  }
  if (action === 'wake') {
    if (typeof args.message !== 'string' || !args.message) throw new Error('specialist_wake_nachricht_fehlt');
    // Durable Inbox ist Grundlage, NOTIFY nur Beschleuniger. Keine Namenszustellung.
    const inbox = await postToInbox(aktuellerAgentAufruf()?.principal?.agent_id ?? 'specialist-wake',ziel,args.message,project);
    if (await geordneterWakeWeg(project, ziel.identity_id)) {
      return { success: true, queued: true, name: ziel.agent_id, identity_id: ziel.identity_id, inboxId: inbox.id, notified: false };
    }
    let notified = false;
    try {
      await getPool().query('SELECT pg_notify($1,$2)',[
        'synapse_identity_wake_' + ziel.identity_id.replace(/-/g,'_'),
        JSON.stringify({ project,identity_id:ziel.identity_id,message:args.message })]);
      notified = true;
    } catch { /* Inbox bleibt erhalten. */ }
    return { success: true, name: ziel.agent_id, identity_id: ziel.identity_id, inboxId:inbox.id,notified };
  }
  const queue: SpecialistAction[] = ['spawn','stop','purge','update_skill','rotate'];
  if (!queue.includes(action as SpecialistAction)) return { success:false,error:'specialist_identity_aktion_unbekannt' };
  const job = await enqueueSpecialistJob({ project,action:action as SpecialistAction,
    args:{ ...args,name:ziel.agent_id,identity_id:ziel.identity_id } });
  const result = await waitForSpecialistJob(job.id,60_000);
  return result.status === 'done' ? result.result ?? { success:true } :
    { success:false,status:result.status,error:result.error,message:result.message };
}
