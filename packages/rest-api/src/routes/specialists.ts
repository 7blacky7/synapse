/**
 * Synapse API - Specialists & Channels Routes
 */

import { createHash } from 'node:crypto';
import { FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import {
  listWrapperStatus, accountsErzwungen, BESTANDS_ACCOUNT_ID,
  waehleSpezialisten,
  kennzeichnung,
  fuehreAgentenStartAus, leseSpawnOptionen, leseDesktopStartOptionen, leseCliContainerAgy, ProfilVerwaltungFehler, leseDesktopKontext, setzeDesktopKontext, aktuellerAccountZugang,
  enqueueSpecialistJob,
  DaemonZielhostFehler,
  waitForSpecialistJob,
  postToInbox,
  getPool,
  listChannels,
  userChannelUngelesen, userChannelGelesen, leseUiProduktSchalter, getFileVersion, getBatchPlan, istMaskierteDatei,
  getChannelMessages,
  postChannelMessage,
  mitUserHerkunft,
  queryToolCalls,
  logToolCall,
} from '@synapse/core';

import { profilAkteur, RouteFehler } from './agent-profil.js';
import { accountPrincipal } from '../services/account-autorisation.js';
import { leseAgyModelleStand } from '../services/agent-runtime/cli-agy-modelle.js';
import { agentennetzwerkRoutes } from './agentennetzwerk.js';
import { leseNetzwerkKonfiguration, hauptagentIdentitaetsId } from '@synapse/core';
// P22-T330: gemeinsamer LISTEN-Client fuer /events (Schalter sse_gemeinsamer_listen).
import { abonniereSseKanaele, sseGemeinsamerListenSchalter, zaehleAltStream } from '../services/sse-listen-verteiler.js';
import { validateToken } from '../services/auth.js';
// P22-T170: Channel-Fenster als Herkunft des Lesefensters - Zitate/Pins gehen als Block im Channel-Post an den ganzen Channel.
import { pruefeChatZitateAnfrage, textMitZitaten } from '@synapse/core';
import { ladeAgentenTeam } from '../services/agenten-team.js';
// P22-T172: aktuelle Task je Agent (eine Stelle in core, Schalter agent_aktuelle_task).
import { ermittleAktuelleTasks } from '@synapse/core';
// P22-T178: Lauf-Herkunft je Agent (api/cli/codex + Modell, Schalter agent_lauf_herkunft).
import { ermittleLaufHerkunft } from '@synapse/core';

export async function specialistRoutes(fastify: FastifyInstance): Promise<void> {
  await agentennetzwerkRoutes(fastify);
  /**
   * GET /api/projects/:name/specialists
   * Alle Spezialisten eines Projekts auflisten (aus wrapper_status)
   */
  fastify.get<{
    Params: { name: string };
    Querystring: { ausblenden?: string };
  }>('/api/projects/:name/specialists', async (request, reply) => {
    const { name } = request.params;

    try {
      const alleRows = await listWrapperStatus(name);
      // Web-UI braucht die Leichen (Stop/Purge): Standard = alle mit Kennzeichnung (verwaist, inaktiv_seit);
      // ausblenden=true blendet Leichen aus (P7-T10).
      const auswahl = waehleSpezialisten(alleRows, { alle: request.query?.ausblenden !== 'true' });
      const rows = auswahl.sichtbar.map(z => z.row);
      const kennz = new Map(auswahl.sichtbar.map(z => [z.row.agentName, kennzeichnung(z)]));
      const specialists: Record<string, any> = {};

      for (const row of rows) {
        specialists[row.agentName] = {
          ...kennz.get(row.agentName),
          name: row.agentName,
          model: row.model ?? '',
          status: row.status,
          pid: row.innerPid ?? 0,
          wrapperPid: row.wrapperPid ?? 0,
          socket: row.socketPath ?? '',
          tokens: {
            input: row.contextCeiling === 0 ? null : row.tokensInput ?? 0,
            output: row.contextCeiling === 0 ? null : row.tokensOutput ?? 0,
            percent: row.contextCeiling === 0 ? null : row.tokensPercent ?? 0,
          },
          contextCeiling: row.contextCeiling || null,
          lastActivity: row.lastActivity.toISOString(),
          channels: row.channels ?? [],
          currentTask: row.currentTask ?? null,
          busy: row.busy ?? false,
          provider: row.provider ?? null,
          modelFullId: row.modelFullId ?? null,
        };
      }

      return {
        success: true,
        project: name,
        specialists,
        runningCount: rows.filter(r => r.status === 'running').length,
        ausgeblendet: auswahl.ausgeblendetAnzahl,
        lastUpdate: rows[0]?.lastActivity?.toISOString() ?? new Date().toISOString(),
      };
    } catch (error) {
      return reply.status(500).send({
        success: false,
        error: { message: String(error) },
      });
    }
  });

  /**
   * GET /api/projects/:name/agenten-team
   * P22-T89: Agententeam der Web-UI - aktive Identitaeten (Ausweis) des Projekts plus Wrapper-Spezialisten (services/agenten-team.ts)
   */
  fastify.get<{
    Params: { name: string };
  }>('/api/projects/:name/agenten-team', async (request, reply) => {
    try {
      return await ladeAgentenTeam(request.params.name);
    } catch (error) {
      return reply.status(500).send({
        success: false,
        error: { message: String(error) },
      });
    }
  });

  /**
   * GET /api/projects/:name/agenten-aktuelle-task
   * P22-T172: aktuelle Task je Agent des Projekts (core agent-aktuelle-task.ts) fuer die Web-UI ('claude-t50 · P22-T171').
   * Debug: schalter (Quelle), einstellungen (Quelle), reihenfolge, quelle/signale je Zeile, dauer_ms, cache; neu=1 umgeht den Puffer.
   * Schalter AUS -> aktiv false, leere Liste. Wirft nie (Lesefehler in letzter_fehler).
   */
  fastify.get<{
    Params: { name: string };
    Querystring: { neu?: string };
  }>('/api/projects/:name/agenten-aktuelle-task', async (request) => {
    return ermittleAktuelleTasks(request.params.name, { neu: request.query?.neu === '1' });
  });

  /**
   * GET /api/projects/:name/agenten-lauf-herkunft
   * P22-T178: Lauf-Herkunft je Agent (core agent-lauf-herkunft.ts) fuer die Web-UI ('api · haiku', 'cli · opus', 'codex · gpt-5').
   * Quelle: Wrapper-Status (provider, model). Debug: schalter.quelle, quelle je Zeile, je_art, dauer_ms. Schalter AUS -> aktiv false.
   */
  fastify.get<{
    Params: { name: string };
  }>('/api/projects/:name/agenten-lauf-herkunft', async (request) => {
    return ermittleLaufHerkunft(request.params.name);
  });

  // P29-T3 F1: derselbe Sitzung-/Ausweisweg wie beim Start, keine Detailauskunft vor der Rechteprüfung.
  fastify.get<{ Params: { name: string } }>('/api/projects/:name/specialists/spawn-optionen', async (request: FastifyRequest<{ Params: { name: string } }>, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const project = request.params.name;
      const wer = await profilAkteur(request, project);
      // Der vorhandene Messcache gehört zum gemeinsamen Bestandscontainer.
      const agyModelle = !accountsErzwungen() || accountPrincipal(request)?.account_id === BESTANDS_ACCOUNT_ID
        ? leseAgyModelleStand().modelle : [];
      const lesen = () => leseSpawnOptionen(project, wer.akteur, agyModelle);
      return wer.user ? await mitUserHerkunft('web-ui-chat', lesen) : await lesen();
    } catch (e) {
      if (e instanceof RouteFehler) return reply.code(e.status).send({ success: false, error: e.code });
      if (e instanceof ProfilVerwaltungFehler) return reply.code(403).send({ success: false, error: 'recht_fehlt' });
      return reply.code(503).send({ success: false, error: 'spawn_optionen_nicht_verfuegbar' });
    }
  });

  fastify.get<{ Params: { name: string } }>('/api/projects/:name/desktop-agenten/start-optionen', async (request: FastifyRequest<{ Params: { name: string } }>, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const project = request.params.name;
      const wer = await profilAkteur(request,project);
      const lesen = () => leseDesktopStartOptionen(project,wer.akteur);
      return wer.user ? await mitUserHerkunft('web-ui-chat',lesen) : await lesen();
    } catch (e) {
      if (e instanceof RouteFehler) return reply.code(e.status).send({ success:false, error:e.code });
      if (e instanceof ProfilVerwaltungFehler) {
        const code = (e as ProfilVerwaltungFehler).code;
        const status = ['projekt_virtuell','projekt_nicht_aktiv'].includes(code) ? 409 : 403;
        return reply.code(status).send({ success:false, error:status === 403 ? 'recht_fehlt' : code });
      }
      return reply.code(503).send({ success:false, error:'desktop_start_optionen_nicht_verfuegbar' });
    }
  });

  // P29-T12: gemeinsamer CLI-Container (synapse-runtime-cli), NUR lesend. Rechte, Fehlerbild und agy-Quelle wie spawn-optionen;
  // keine Rechte-Gruende nach aussen (403 = recht_fehlt), kein Pull, kein Build.
  fastify.get<{ Params: { name: string }; Querystring: { neu?: string } }>('/api/projects/:name/cli-container-zustand', async (request: FastifyRequest<{ Params: { name: string }; Querystring: { neu?: string } }>, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const project = request.params.name;
      const wer = await profilAkteur(request, project);
      const lesen = async () => {
        const basis = await leseCliContainerAgy(project, wer.akteur);
        const { ermittleCliContainerZustand } = await import('../services/agent-runtime/cli-container-zustand.js');
        // neu=1 ('Erneut pruefen'): Anmeldestatus von Antigravity live lesen, sonst zwischengespeichert (Zeitstempel in der Antwort).
        return ermittleCliContainerZustand(basis, { neu: request.query?.neu === '1', project });
      };
      return wer.user ? await mitUserHerkunft('web-ui-chat', lesen) : await lesen();
    } catch (e) {
      if (e instanceof RouteFehler) return reply.code(e.status).send({ success: false, error: e.code });
      if (e instanceof ProfilVerwaltungFehler) return reply.code(403).send({ success: false, error: 'recht_fehlt' });
      return reply.code(503).send({ success: false, error: 'cli_container_zustand_nicht_verfuegbar' });
    }
  });

  /**
   * POST /api/projects/:name/specialists/spawn
   * Einen neuen Spezialisten spawnen
   */
  const startPfade = [
    { url:'/api/projects/:name/specialists/spawn', nurDesktop:false },
    { url:'/api/projects/:name/desktop-agenten/start', nurDesktop:true },
  ];
  for (const { url, nurDesktop } of startPfade) fastify.post<{ Params: { name: string }; Body: Record<string, unknown> }>(
    url, async (request: FastifyRequest<{ Params: { name: string }; Body: Record<string, unknown> }>, reply: FastifyReply) => {
      const project = request.params.name;
      const body = request.body ?? {};
      if (body.action !== undefined && body.action !== 'spawn' && body.action !== 'bestaetigen') {
        return reply.code(400).send({ success:false, error:'aktion_ungueltig' });
      }
      try {
        const wer = await profilAkteur(request, project);
        const authorization = request.headers.authorization;
        const userSitzung = wer.user && authorization ? createHash('sha256').update(authorization).digest('hex') : undefined;
        const start = { ...body, project, action:body.action ?? 'spawn' };
        const eingabe = nurDesktop && start.action === 'spawn' && body.startart === undefined && body.agents === undefined
          ? { ...start, startart:'desktop_cli' } : start;
        if (nurDesktop) reply.header('Cache-Control','no-store');
        const lauf = () => fuehreAgentenStartAus(eingabe, { akteur:wer.akteur, userSitzung, nurDesktop });
        return wer.user ? await mitUserHerkunft('web-ui-chat', lauf) : await lauf();
      } catch (error) {
        if (error instanceof RouteFehler) return reply.code(error.status).send({ success:false, error:error.code });
        return reply.code(500).send({ success:false, error:'agent_start_fehler' });
      }
    },
  );

  fastify.post<{ Params: { name: string }; Body: Record<string, unknown> }>(
    '/api/projects/:name/desktop-agenten/debug', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      try {
        const project = request.params.name;
        const wer = await profilAkteur(request, project);
        const { fuehreDesktopDebugAus } = await import('@synapse/core');
        const result = await fuehreDesktopDebugAus({ ...request.body, project }, wer.akteur);
        if (result.success) return result;
        const status = result.error === 'recht_fehlt' ? 403
          : typeof result.error === 'string' && result.error.endsWith('_ungueltig') ? 400 : 409;
        return reply.code(status).send(result);
      } catch (e) {
        if (e instanceof RouteFehler) return reply.code(e.status).send({ success: false, error: e.code });
        return reply.code(503).send({ success: false, error: 'desktop_debug_nicht_verfuegbar' });
      }
    },
  );

  const desktopKontextPfad = '/api/projects/:name/specialists/:identityId/desktop-kontext';
  type DesktopKontextRoute = { Params: { name:string; identityId:string }; Body: { aktiv?: unknown } };
  const kontextAkteur = async (request: FastifyRequest<DesktopKontextRoute>) => {
    const { name, identityId } = request.params;
    const wer = await profilAkteur(request,name);
    if (!wer.user) throw new RouteFehler('desktop_entscheidung_user',403);
    const konto = aktuellerAccountZugang()?.accountId ?? null;
    const r = await getPool().query("SELECT 1 FROM agent_identitaeten WHERE project=$1 AND id=$2 AND status='aktiv' AND ($3::uuid IS NULL OR account_id=$3)",
      [name,identityId,konto]);
    if (!r.rows[0]) throw new RouteFehler('identitaet_unbekannt',404);
    return wer.akteur;
  };
  fastify.get<DesktopKontextRoute>(desktopKontextPfad, async (request: FastifyRequest<DesktopKontextRoute>, reply: FastifyReply) => {
    try {
      await kontextAkteur(request);
      reply.header('Cache-Control','no-store');
      return { success:true, ...await leseDesktopKontext(request.params.identityId) };
    } catch (e) {
      return reply.code(e instanceof RouteFehler ? e.status : 500).send({ success:false,error:e instanceof RouteFehler ? e.code : 'desktop_kontext_fehler' });
    }
  });
  fastify.post<DesktopKontextRoute>(desktopKontextPfad, async (request: FastifyRequest<DesktopKontextRoute>, reply: FastifyReply) => {
    try {
      const akteur = await kontextAkteur(request);
      const aktiv = request.body?.aktiv;
      if (typeof aktiv !== 'boolean') return reply.code(400).send({ success:false,error:'desktop_kontext_ungueltig' });
      if (aktiv) return reply.code(403).send({ success:false,error:'desktop_nur_im_tray_einrichten' });
      await setzeDesktopKontext(request.params.name,request.params.identityId,false,akteur);
      return { success:true, ...await leseDesktopKontext(request.params.identityId) };
    } catch (e) {
      return reply.code(e instanceof RouteFehler ? e.status : 500).send({ success:false,error:e instanceof RouteFehler ? e.code : 'desktop_kontext_fehler' });
    }
  });

  /**
   * POST /api/projects/:name/specialists/:specName/stop
   * Spezialisten stoppen
   */
  fastify.post<{
    Params: { name: string; specName: string };
    Body: { hostname?: string };
  }>('/api/projects/:name/specialists/:specName/stop', async (request, reply) => {
    const project = request.params.name;
    const specName = request.params.specName;

    try {
      const { id, hostname } = await enqueueSpecialistJob({
        project,
        hostname: request.body?.hostname,
        action: 'stop',
        args: { name: specName },
      });

      const result = await waitForSpecialistJob(id, 135_000);
      // Audit: dieser Weg lief bisher an tool_calls VORBEI. GEMESSEN 02.08.2026 —
      // references(logToolCall) hatte genau zwei Aufrufer (stdio + MCP-ueber-REST),
      // diese Route keinen. Jeder Klick im Dashboard war damit unsichtbar, und die
      // Frage "purge ohne vorangehendes stop" systematisch zu niedrig beantwortet,
      // weil ein ganzer Aufrufweg fehlte.
      void logToolCall({
        project,
        agentId: null,
        source: 'web-ui',
        tool: 'specialist',
        action: 'stop',
        argsPreview: JSON.stringify({ name: specName }),
        ok: result.status === 'done',
        error: result.error ?? null,
      });
      if (result.status === 'done') {
        return { ...(result.result ?? { success: true, message: `Spezialist "${specName}" gestoppt` }), ...(hostname ? { hostname } : {}) };
      }

      return reply.status(400).send({
        success: false,
        status: result.status,
        error: result.error,
        ...(hostname ? { hostname } : {}),
        message: result.message ?? `Stoppen von Spezialist "${specName}" fehlgeschlagen.`,
      });
    } catch (error) {
      if (error instanceof DaemonZielhostFehler) {
        return reply.status(error.statusCode).send({ success: false, error: error.code, message: error.message });
      }
      return reply.status(500).send({
        success: false,
        error: { message: String(error) },
      });
    }
  });

  /**
   * POST /api/projects/:name/specialists/:specName/purge
   * Spezialisten bereinigen/entfernen
   */
  fastify.post<{
    Params: { name: string; specName: string };
    Body: Record<string, unknown>;
  }>('/api/projects/:name/specialists/:specName/purge', async (request, reply) => {
    const project = request.params.name;
    const specName = request.params.specName;

    try {
      const body = request.body ?? {};
      if (body.action !== undefined && body.action !== 'purge' && body.action !== 'bestaetigen') {
        return reply.code(400).send({ success:false, error:'aktion_ungueltig' });
      }
      const wer = await profilAkteur(request, project);
      const authorization = request.headers.authorization;
      const userSitzung = wer.user && authorization ? createHash('sha256').update(authorization).digest('hex') : undefined;
      const args = body.action === 'bestaetigen'
        ? { ...body, project } : { action:'purge', project, name:specName, hostname:body.hostname };
      const lauf = () => fuehreAgentenStartAus(args, { akteur:wer.akteur, userSitzung, purgeName:specName });
      const result = wer.user ? await mitUserHerkunft('web-ui-chat', lauf) : await lauf();
      if (result.success || result.stufe === 'rueckfrage') return result;
      return reply.code(result.error === 'recht_fehlt' ? 403 : 409).send(result);
    } catch (error) {
      if (error instanceof RouteFehler) return reply.code(error.status).send({ success:false, error:error.code });
      return reply.code(500).send({ success:false, error:'purge_fehlgeschlagen' });
    }
  });

  /**
   * POST /api/projects/:name/specialists/:specName/wake
   * Spezialisten wecken
   */
  fastify.post<{
    Params: { name: string; specName: string };
    Body: { message: string };
  }>('/api/projects/:name/specialists/:specName/wake', async (request, reply) => {
    const project = request.params.name;
    const specName = request.params.specName;
    const { message } = request.body ?? {};

    if (!message) {
      return reply.status(400).send({
        success: false,
        error: { message: 'message ist erforderlich fuer wake' },
      });
    }

    try {
      const { fuehreSpecialistIdentitaetsAktion } = await import('@synapse/core');
      const identityResult = await fuehreSpecialistIdentitaetsAktion({ action:'wake',project,name:specName,message });
      if (identityResult) return identityResult;
      const topic = `synapse_specialist_wake_${specName}`;
      // P22-T119: echter Absender (Ausweis-Principal) statt fest 'rest-api' (Schalter wake_echter_absender, Std AUS).
      const { wakeAbsenderFuer } = await import('@synapse/core');
      const wa = await wakeAbsenderFuer(project, null);
      const payload = JSON.stringify({ message, from: wa.absender, project, timestamp: Date.now() });
      let notifyOk = false;
      let inboxId: number | undefined;
      const wakeErrors: string[] = [];

      // P22-T120 R2: Rueckadresse VORAB, atomar im INSERT der wake-Zeile; mit Rueckadresse erst INSERT, dann Notify (sonst Bestand).
      const { wakeRueckadresseVorab, wakeReihenfolge } = await import('@synapse/core');
      const vorab = await wakeRueckadresseVorab(project, wa.absender);
      const notify = async (): Promise<boolean> => {
        try {
          await getPool().query('SELECT pg_notify($1, $2)', [topic, payload]);
          return true;
        } catch (e) {
          wakeErrors.push(`notify: ${(e as Error).message}`);
          return false;
        }
      };
      const inbox = async (): Promise<number | undefined> => {
        try {
          return (await postToInbox(wa.absender, specName, message, project, vorab.identity_id ? { fromIdentityId: vorab.identity_id } : undefined)).id;
        } catch (e) {
          wakeErrors.push(`inbox: ${(e as Error).message}`);
          return undefined;
        }
      };
      // Mit Rueckadresse: Notify NUR nach erfolgreichem INSERT, sonst success=false (500) mit Debug. Ohne: Bestand.
      const ablauf = await wakeReihenfolge(!!vorab.identity_id, inbox, notify);
      notifyOk = ablauf.notifyOk; inboxId = ablauf.inboxId;
      if (ablauf.rueckadresse_fehler) wakeErrors.push(ablauf.rueckadresse_fehler);
      const rueckadresse = { ...vorab, gesetzt: !!vorab.identity_id && inboxId != null, fehler: ablauf.rueckadresse_fehler };

      const ok = ablauf.ok;
      if (ok) {
        return {
          success: true,
          name: specName,
          notified: notifyOk,
          inboxId,
          debug: { absender: wa.absender, absender_quelle: wa.quelle, schalter: 'wake_echter_absender', rueckadresse },
          message: `Wake gesendet an "${specName}" (notify=${notifyOk}, inbox=${inboxId != null})`,
        };
      }

      return reply.status(500).send({
        success: false,
        errors: wakeErrors,
        debug: { absender: wa.absender, absender_quelle: wa.quelle, schalter: 'wake_echter_absender', rueckadresse },
        message: `Wake-Fehler fuer "${specName}": ${wakeErrors.join(', ')}`,
      });
    } catch (error) {
      return reply.status(500).send({
        success: false,
        error: { message: String(error) },
      });
    }
  });

  /**
   * GET /api/projects/:name/channels
   * Alle Gruppenkanäle auflisten
   */
  fastify.get<{
    Params: { name: string };
  }>('/api/projects/:name/channels', async (request, reply) => {
    const { name } = request.params;
    try {
      const channels = await listChannels(name);
      return {
        success: true,
        project: name,
        channels,
      };
    } catch (error) {
      return reply.status(500).send({
        success: false,
        error: { message: String(error) },
      });
    }
  });

  // P22-T254: ausschließlich angemeldete Web-User; nie eine Agentenidentität als User ausgeben.
  async function channelUser(request: import('fastify').FastifyRequest): Promise<boolean> {
    const token = /^Bearer\s+(.+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const p = token ? await validateToken(token) : null;
    return p?.kind === 'session' && p.scope === null;
  }
  fastify.get<{Params:{name:string;art:string;id:string}}>('/api/projects/:name/netzwerk-original/:art/:id', async (request, reply) => {
    if (!(await channelUser(request))) return reply.code(403).send({success:false,error:'user_erforderlich'});
    const s = await leseUiProduktSchalter('web_ui_netzwerk_details', request.params.name);
    if (!s.aktiv) return reply.code(403).send({success:false,error:'funktion_aus',debug:s});
    const {name,art,id} = request.params;
    if (!/^\d+$/.test(id)) return reply.code(400).send({success:false,error:'id_ungueltig'});
    if (art === 'version') { const v = await getFileVersion(id, false); return v && v.project === name ? {success:true,quelle:'Dateiversion',wert:v.content} : reply.code(404).send({success:false,error:'nicht_gefunden'}); }
    if (art === 'plan') {
      const p = await getBatchPlan(id);
      if (!p || p.project !== name) return reply.code(404).send({success:false,error:'nicht_gefunden'});
      const ops = p.ops.map(op => istMaskierteDatei(op.file_path) ? {action:op.action,file_path:op.file_path,inhalt:'[sensibler Inhalt maskiert]'} : op);
      return {success:true,quelle:'Dateiplan',wert:{id:p.id,status:p.status,ops}};
    }
    return reply.code(400).send({success:false,error:'art_ungueltig'});
  });
  fastify.get<{Params:{name:string}}>('/api/projects/:name/channels-user-ungelesen', async (request, reply) => {
    if (!(await channelUser(request))) return reply.code(403).send({success:false,error:'user_erforderlich'});
    const s = await leseUiProduktSchalter('web_ui_channel_suche', request.params.name);
    if (!s.aktiv) return reply.code(403).send({success:false,error:'funktion_aus',debug:s});
    return {success:true, channels:await userChannelUngelesen(request.params.name), debug:s};
  });
  fastify.post<{Params:{name:string;channel:string};Body:{bis_id?:number}}>('/api/projects/:name/channels/:channel/user-gelesen', async (request, reply) => {
    if (!(await channelUser(request))) return reply.code(403).send({success:false,error:'user_erforderlich'});
    const s = await leseUiProduktSchalter('web_ui_channel_suche', request.params.name);
    const netz = await leseUiProduktSchalter('web_ui_netzwerk_details', request.params.name);
    if (!s.aktiv && !netz.aktiv) return reply.code(403).send({success:false,error:'funktion_aus',debug:{suche:s,netz}});
    const id = request.body?.bis_id;
    if (!Number.isSafeInteger(id) || Number(id) < 1) return reply.code(400).send({success:false,error:'bis_id_ungueltig'});
    const ok = await userChannelGelesen(request.params.name, request.params.channel, Number(id));
    return ok ? {success:true} : reply.code(404).send({success:false,error:'nachricht_nicht_gefunden'});
  });

  /**
   * GET /api/projects/:name/channels/:channel/feed
   * Kanal-Historie abrufen
   */
  fastify.get<{
    Params: { name: string; channel: string };
    Querystring: { limit?: string; before_id?: string };
  }>('/api/projects/:name/channels/:channel/feed', async (request, reply) => {
    const { name, channel } = request.params;
    const limit = request.query.limit ? Number(request.query.limit) : 50;

    try {
      const beforeId = request.query.before_id ? Number(request.query.before_id) : undefined;
      if (beforeId !== undefined && (!Number.isSafeInteger(beforeId) || beforeId < 1)) return reply.code(400).send({success:false,error:'before_id_ungueltig'});
      const messages = await getChannelMessages(name, channel, { limit: Math.max(1, Math.min(200, limit || 50)), beforeId });
      return {
        success: true,
        project: name,
        channel,
        messages,
      };
    } catch (error) {
      return reply.status(500).send({
        success: false,
        error: { message: String(error) },
      });
    }
  });

  // P10-T41: Herkunft aus bestehender Web-UI-Sitzung bzw. Tray-/Daemon-Verbindung.
  // Tray und Daemon teilen bewusst den Service-Token; nur der Tray ruft user-post auf.
  // P22-T170 (additiv): zitate wie agent-chat (Schalter chat_zitate im Projekt des Channels, AUS -> 409); content = Text + Block.
  // Ohne zitate unveraendert; nur Zitate ohne Text ist erlaubt. Debug: zitate {anzahl, block_zeichen, schalter_quelle, channel}.
  fastify.post<{ Params: { name: string; channel: string }; Body: { content?: string; zitate?: unknown } }>(
    '/api/projects/:name/channels/:channel/user-post', async (request, reply) => {
      const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.authorization ?? '')?.[1];
      const principal = bearer ? await validateToken(bearer) : null;
      const kanal = principal?.kind === 'session' && principal.scope === null
        ? 'web-ui-chat'
        : principal?.kind === 'service' && (principal.scope === 'daemon' || principal.scope?.startsWith('daemon:'))
          ? 'tray' : null;
      if (!kanal) return reply.code(403).send({ success: false, error: { message: 'User-Nachrichten benötigen den angemeldeten Tray- oder Web-UI-Zugang; sender/agent_id ersetzen ihn nicht.' } });
      const text = typeof request.body?.content === 'string' ? request.body.content.trim() : '';
      const z = await pruefeChatZitateAnfrage(request.body?.zitate, request.params.name);
      if (!z.ok) return reply.code(z.status).send({ success: false, error: { code: z.code, message: z.message, ...(z.details ? { details: z.details } : {}) } });
      const content = textMitZitaten(text, z.zitate);
      if (!content) return reply.code(400).send({ success: false, error: { message: 'content ist erforderlich' } });
      if (z.zitate.length && content.length > 20_000) return reply.code(400).send({ success: false, error: { code: 'text_zu_lang', message: 'Nachricht mit Zitaten laenger als 20000 Zeichen' } });
      const result = await mitUserHerkunft(kanal, () => postChannelMessage(request.params.name, request.params.channel, 'user', content));
      if (!result) return reply.code(404).send({ success: false, error: { message: 'Kanal nicht gefunden' } });
      return { success: true, messageId: result.id, createdAt: result.createdAt,
        ...(z.debug ? { zitate: { ...z.debug, block_zeichen: content.length - text.length, channel: request.params.channel } } : {}) };
    },
  );

  /**
   * POST /api/projects/:name/channels/:channel/post
   * Nachricht in Gruppenkanal posten
   */
  fastify.post<{
    Params: { name: string; channel: string };
    Body: { sender?: string; content: string };
  }>('/api/projects/:name/channels/:channel/post', async (request, reply) => {
    const { name, channel } = request.params;
    const sender = (request.body?.sender ?? 'user').trim();
    const content = (request.body?.content ?? '').trim();

    if (!content) {
      return reply.status(400).send({
        success: false,
        error: { message: 'content ist erforderlich' },
      });
    }

    try {
      const res = await postChannelMessage(name, channel, sender, content);
      if (!res) {
        return reply.status(404).send({
          success: false,
          error: { message: `Kanal "${channel}" nicht gefunden` },
        });
      }

      return {
        success: true,
        messageId: res.id,
        createdAt: res.createdAt,
      };
    } catch (error) {
      return reply.status(500).send({
        success: false,
        error: { message: String(error) },
      });
    }
  });

  /**
   * GET /api/projects/:name/events
   * SSE Live-Stream für Statusänderungen und Kanäle (PG LISTEN)
   */
  fastify.get<{
    Params: { name: string };
    Querystring: { netzwerk?: string; umfang?: string };
  }>('/api/projects/:name/events', async (request, reply) => {
    const { name: project } = request.params;
    const netzwerkStand = request.query.netzwerk === '1' ? await leseNetzwerkKonfiguration(request.query.umfang === 'global' ? '' : project) : null;
    const netzwerk = netzwerkStand?.schalter.aktiv === true || netzwerkStand?.daten_schalter.aktiv === true;
    const mainId = netzwerk ? await hauptagentIdentitaetsId() : null;
    // P22-T330: Schalter EIN = gemeinsamer LISTEN-Client ausserhalb des Hauptpools; AUS (Standard) = Bestand je Stream.
    const gemeinsam = await sseGemeinsamerListenSchalter();

    // Set correct headers for SSE
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    reply.sent = true;

    // Write initial retry & connection confirmation
    reply.raw.write('retry: 5000\n\n');
    reply.raw.write(`data: ${JSON.stringify({ type: 'connected', project })}\n\n`);

    let client: any = null;
    let isClosed = false;
    let netzwerkTimer: ReturnType<typeof setTimeout> | null = null;
    let benachrichtigung: ((msg: { channel: string; payload?: string }) => void) | null = null;
    let abmelden: (() => void) | null = null;
    let altGezaehlt = false;

    // Periodic heartbeat to keep connection alive
    const heartbeatInterval = setInterval(() => {
      // P22-T330: Antwort zerstoert/beendet ohne close-Ereignis -> aufraeumen statt die Verbindung weiter zu halten.
      if (reply.raw.destroyed || reply.raw.writableEnded) { void cleanup(); return; }
      if (!isClosed) {
        reply.raw.write(`data: ${JSON.stringify({ type: 'heartbeat' })}\n\n`);
      }
    }, 15000);

    const cleanup = async () => {
      if (isClosed) return;
      isClosed = true;
      clearInterval(heartbeatInterval);
      if (netzwerkTimer) clearTimeout(netzwerkTimer);
      if (abmelden) { abmelden(); abmelden = null; }
      if (altGezaehlt) { altGezaehlt = false; zaehleAltStream(-1); }

      if (client) {
        if (benachrichtigung) client.removeListener('notification', benachrichtigung);
        try {
          await client.query('UNLISTEN synapse_specialist_status_change');
          await client.query('UNLISTEN synapse_channel');
          if (netzwerk) await client.query('UNLISTEN synapse_tool_activity');
        } catch (e) {
          // ignore
        } finally {
          client.release();
        }
      }
    };

    reply.raw.on('close', () => {
      cleanup();
    });
    // P22-T330: auch Fehler der Antwort bzw. Abbruch der Anfrage raeumen auf (cleanup ist idempotent).
    reply.raw.on('error', () => { void cleanup(); });
    request.raw.on('aborted', () => { void cleanup(); });

    try {
      benachrichtigung = (msg: { channel: string; payload?: string }) => {
        if (isClosed) return;

        try {
          const payload = JSON.parse(msg.payload || '{}');
          // Only send if it matches the current project
          if (payload.project === project || (netzwerk && msg.channel === 'synapse_tool_activity' && (netzwerkStand?.daten_schalter.aktiv || (mainId && payload.identity_id === mainId)))) {
            if (netzwerk) {
              // Ein Hinweis pro Buendel, kein Inhalt und kein wachsender Schreibpuffer bei Last.
              if (!netzwerkTimer) netzwerkTimer = setTimeout(() => {
                netzwerkTimer = null;
                if (!isClosed) reply.raw.write('data: ' + JSON.stringify({channel:'synapse_tool_activity',payload:{project}}) + '\n\n');
              }, netzwerkStand!.werte.buendel_ms);
            } else {
              reply.raw.write(`data: ${JSON.stringify({channel: msg.channel, payload})}\n\n`);
            }
          }
        } catch (err) {
          reply.raw.write(`data: ${JSON.stringify({
            channel: msg.channel,
            ...(netzwerk ? {} : { raw: msg.payload })
          })}\n\n`);
        }
      };
      // P22-T330: Schalter EIN -> gemeinsamer LISTEN-Client (sse-listen-verteiler.ts), kein Platz im Hauptpool je Stream.
      if (gemeinsam.aktiv) {
        const kanaele = ['synapse_specialist_status_change', 'synapse_channel', ...(netzwerk ? ['synapse_tool_activity'] : [])];
        const netzwerkBereit = () => { if (netzwerk && !isClosed) reply.raw.write('data: ' + JSON.stringify({type:'netzwerk_bereit',project}) + '\n\n'); };
        abmelden = await abonniereSseKanaele({ project, netzwerk, kanaele }, benachrichtigung, netzwerkBereit);
        if (isClosed) { abmelden(); abmelden = null; return; }
        netzwerkBereit();
        return;
      }
      client = await getPool().connect();
      if (isClosed) { client.release(); return; }
      altGezaehlt = true;
      zaehleAltStream(1);
      client.on('notification', benachrichtigung);

      await client.query('LISTEN synapse_specialist_status_change');
      await client.query('LISTEN synapse_channel');
      if (netzwerk) {
        await client.query('LISTEN synapse_tool_activity');
        if (!isClosed) reply.raw.write('data: ' + JSON.stringify({type:'netzwerk_bereit',project}) + '\n\n');
      }
    } catch (error) {
      clearInterval(heartbeatInterval);
      if (abmelden) { abmelden(); abmelden = null; }
      if (altGezaehlt) { altGezaehlt = false; zaehleAltStream(-1); }
      if (client) {
        client.release();
      }
      if (!reply.raw.headersSent) {
        reply.status(500).send({
          success: false,
          error: { message: `SSE-Initialisierung fehlgeschlagen: ${String(error)}` }
        });
      } else {
        reply.raw.write(`data: ${JSON.stringify({ type: 'error', message: String(error) })}\n\n`);
        reply.raw.end();
      }
    }
  });

  /**
   * GET /api/projects/:name/watcher-events
   * Letzte Watcher-Events abrufen
   */
  fastify.get<{
    Params: { name: string };
    Querystring: { limit?: string };
  }>('/api/projects/:name/watcher-events', async (request, reply) => {
    const { name } = request.params;
    const limit = request.query.limit ? Number(request.query.limit) : 50;

    try {
      const { rows } = await getPool().query(
        `SELECT id::text AS id, project, event_type, file_path, details, created_at::text AS created_at
         FROM watcher_events
         WHERE project = $1
         ORDER BY created_at DESC, id DESC
         LIMIT $2`,
        [name, limit]
      );

      return {
        success: true,
        project: name,
        events: rows,
      };
    } catch (error) {
      return reply.status(500).send({
        success: false,
        error: { message: String(error) },
      });
    }
  });

  /**
   * GET /api/projects/:name/file-versions
   * Letzte Datei-Versionen abrufen
   */
  fastify.get<{
    Params: { name: string };
    Querystring: { limit?: string };
  }>('/api/projects/:name/file-versions', async (request, reply) => {
    const { name } = request.params;
    const limit = request.query.limit ? Number(request.query.limit) : 50;

    try {
      const { rows } = await getPool().query(
        `SELECT id::text AS id, project, file_path, content_hash, edit_action, agent_id,
                batch_id::text AS batch_id, size_bytes, created_at::text AS created_at, reason,
                feature_tag, parent_version_id::text AS parent_version_id, git_commit_sha, agent_note
         FROM file_versions
         WHERE project = $1
         ORDER BY created_at DESC, id DESC
         LIMIT $2`,
        [name, limit]
      );

      return {
        success: true,
        project: name,
        versions: rows,
      };
    } catch (error) {
      return reply.status(500).send({
        success: false,
        error: { message: String(error) },
      });
    }
  });

  /**
   * GET /api/projects/:name/tool-calls
   * Letzte Eintraege aus dem zentralen Tool-Call-Audit-Log (ALLE MCP-Tool-
   * Aufrufe: code_intel, files, shell, etc. — siehe tool-call-log.ts).
   * detail='summary': args_preview + kurze Ergebnis-Vorschau, kein volles
   * Ergebnis — haelt die Liste leicht, auch bei 50+ Zeilen mit grossen Results.
   * Fuer den vollen Inhalt einer einzelnen Zeile: /tool-calls/:id.
   */
  fastify.get<{
    Params: { name: string };
    Querystring: { limit?: string };
  }>('/api/projects/:name/tool-calls', async (request, reply) => {
    const { name } = request.params;
    const limit = request.query.limit ? Number(request.query.limit) : 50;

    try {
      const calls = await queryToolCalls({ project: name, limit, detail: 'summary' });
      return { success: true, project: name, calls };
    } catch (error) {
      return reply.status(500).send({
        success: false,
        error: { message: String(error) },
      });
    }
  });

  /**
   * GET /api/projects/:name/tool-calls/:id
   * Ein einzelner Tool-Call MIT vollem Ergebnis (detail='full') — fuer das
   * Detail-Fenster, das beim Anklicken einer Zeile im Aktivitaet-Tab aufgeht.
   */
  fastify.get<{
    Params: { name: string; id: string };
  }>('/api/projects/:name/tool-calls/:id', async (request, reply) => {
    const { name, id } = request.params;

    try {
      const rows = await queryToolCalls({ project: name, id, detail: 'full', limit: 1 });
      if (!rows.length) {
        return reply.status(404).send({ success: false, error: { message: `Tool-Call ${id} nicht gefunden` } });
      }
      return { success: true, project: name, call: rows[0] };
    } catch (error) {
      return reply.status(500).send({
        success: false,
        error: { message: String(error) },
      });
    }
  });
}
