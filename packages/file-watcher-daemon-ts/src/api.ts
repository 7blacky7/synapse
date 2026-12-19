/**
 * MODUL: api.ts
 * ZWECK: Fastify-HTTP-API fuer den FileWatcher-Daemon, kompatibel zur
 *        moo-daemon API (Port 7878), damit moo-Tray + py-Tray unveraendert
 *        weiter funktionieren.
 *
 * ENDPUNKTE:
 *   GET    /health
 *   GET    /projects                      { projekte:[{name,pfad,enabled,running,...}], port, synapse_api_url }
 *   GET    /projects/:name/status         { name, pfad, enabled, watcher_running, running }
 *   GET    /host/status                   { online, hostname, time_ms }
 *   POST   /projects                      { "name": str, "pfad": str }
 *   POST   /projects/:name/enable
 *   POST   /projects/:name/disable
 *   POST   /projects/:name/asset-sync     { "aktiv": bool } Asset-Sync je Projekt (nur lokal, P13-T45)
 *   POST   /projects/:name/reindex        Parse-Stand verwerfen, Backlog parst neu
 *   POST   /projects/:name/open-file      Datei im Standard-Editor oeffnen (Body: Pfad)
 *   DELETE /projects/:name
 *   POST   /skills/:aktion                Skill-DB ueber den Daemon-Token (skills-proxy.ts)
 *   GET    /reverse/status                Reverse-Bibliothek (P18-T16, nur lokal): aktiv, pfad, modus, auftraege, ...
 *   POST   /reverse/konfig                { aktiv?, pfad?, geloeschte_ausblenden? } (P18-T16, nur lokal)
 */

import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { loeseAgentZiel, type AgentZiel, getPool, listChannels, getChannelMessages, postChannelMessage, listActiveAgents, listWrapperStatus, getWrapperStatus, removeWrapperStatus, resetProjectParse, reparseProject } from '@synapse/core';
import type { WrapperStatusRow } from '@synapse/core';
import { readStatus, removeSpecialist } from '@synapse/agents';
import type { WatcherManager } from './manager.js';
import { registriereSkillsProxy,istLoopback } from './skills-proxy.js';
import {TeilprojektConfigFehler, teilprojektProjektPfade} from './config.js';
import {meldeTeilprojektDienst, verbraucheTeilprojektBeleg} from './teilprojekt-abruf.js';
import {pruefeTeilprojektWurzel, teilprojektWurzel} from './teilprojekt-inventar.js';
import { registriereModInbox } from './mod-inbox.js';
import type { ApiWeiterleitung } from './api-weiterleitung.js';
// P9-T27 letzter Schritt: im API-Weg (Daemon ohne DATABASE_URL) holen die Tray-Endpunkte alles ueber die API.
import { daemonJobsWeg } from './daemon-jobs-api.js';
import { trayApi } from './daemon-sync-api.js';

/** P9-T27: wrapper_status-Zeile aus JSON (lastActivity als Text) wieder mit Date wie aus PG. */
function alsWrapperZeile(r: WrapperStatusRow): WrapperStatusRow {
  return { ...r, lastActivity: new Date(r.lastActivity as unknown as string) };
}

const STARTED_AT = Date.now();

export interface BuildApiOptions {
  manager: WatcherManager;
  /** P9-T28: lokale API-Weiterleitung (fuer die Statusanzeige im Tray). */
  weiterleitung?: ApiWeiterleitung | null;
}

const STALE_MS = 3 * 60_000;

/** Konvertiert eine PG-WrapperStatusRow in das SpecialistStatus-kompatible Format.
 *  Rows ohne Heartbeat-Update seit > 3min werden als 'stale' markiert (konsistent zu REST). */
function pgRowToSpecialist(row: WrapperStatusRow): Record<string, unknown> {
  const ageMs = Date.now() - row.lastActivity.getTime();
  const isStale = (row.status === 'running' || row.status === 'idle') && ageMs > STALE_MS;
  return {
    name: row.agentName,
    ...(row.identityId ? {identity_id:row.identityId,agent_key:'identity:'+row.identityId} : {}),
    model: row.model ?? '',
    status: isStale ? 'stale' : row.status,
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
    channels: row.channels,
    currentTask: row.currentTask,
    ...(row.provider != null && { provider: row.provider }),
    ...(row.modelFullId != null && { modelFullId: row.modelFullId }),
  };
}

/** Fuehrt einen throw-basierten Manager-Call aus und mappt Fehler auf HTTP-Codes. */
async function safeCall(
  reply: FastifyReply,
  fn: () => Promise<void> | void,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await fn();
    return { ok: true };
  } catch (err) {
    const msg = (err as Error).message || 'internal error';
    if (/nicht gefunden/i.test(msg)) reply.code(404);
    else reply.code(400);
    return { ok: false, error: msg };
  }
}

export function buildApi(opts: BuildApiOptions): FastifyInstance {
  const { manager } = opts;
  /** P9-T27: true = keine eigene PG-Verbindung, Tray-Daten ueber POST /api/daemon/tray. */
  const apiWeg = daemonJobsWeg() === 'api';

  const app = Fastify({
    logger: false,
    disableRequestLogging: true,
    // W1 (ahorn 06b79956): Der Tray haelt dauerhaft GET /events (SSE) offen. Ohne diese Einstellung schliesst app.close() nur ruhende Verbindungen und wartet auf den Tray, bis die Notbremse
    // (DaemonKern hardExitMs) nach 5 s mit Exit 1 greift und alle weiteren Stopp-Schritte (Worker, Manager, Puffer, PID-Dateien) nie laufen. Alle Verbindungen beim Schliessen kappen.
    forceCloseConnections: true,
  });

  // Fastify kennt ab Werk nur application/json. Der Tray schickt den Dateipfad
  // an /projects/:name/open-file aber als text/plain — ohne diesen Parser
  // antwortet die Route mit 415 statt zu oeffnen (TRAY-5).
  app.addContentTypeParser(
    'text/plain',
    { parseAs: 'string' },
    (_req, body, done) => done(null, body),
  );

  // ---- GET /health --------------------------------------------------------
  app.get('/health', async () => ({
    status: 'ok',
    uptime_ms: Date.now() - STARTED_AT,
  }));

  // ---- GET /host/status ---------------------------------------------------
  app.get('/host/status', async () => ({
    online: true,
    hostname: process.env.HOSTNAME || os.hostname() || 'unknown',
    time_ms: Date.now(),
  }));

  // ---- GET /projects ------------------------------------------------------
  // Tray-Kontrakt: { projekte: [{ name, enabled, ... }], port }
  app.get('/projects', async () => {
    const agg = manager.statusAll();
    return {
      projekte: agg.projekte,
      port: agg.port,
      synapse_api_url: agg.synapse_api_url,
    };
  });

  // Die tatsächliche Listener-Adresse stammt vom eigenen Server, nicht aus einer Portdatei.
  let abmelden: (()=>void) | undefined;
  app.addHook('onListen', async () => {
    const a = app.server.address();
    if (apiWeg && a && typeof a !== 'string') {
      abmelden = meldeTeilprojektDienst(a.port,()=>[
        ...teilprojektProjektPfade(), ...manager.statusAll().projekte.map(p=>p.pfad),
      ]);
    }
  });
  app.addHook('onClose',async()=>{ abmelden?.(); });
  app.post<{Body:{id?:string;daemonId?:string;beleg?:string}}>('/teilprojekt/holen', async (req,reply)=>{
    if (!istLoopback(req.ip) || req.headers.origin !== undefined ||
        !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
      return reply.code(403).send({success:false});
    }
    try {
      if (await verbraucheTeilprojektBeleg(req.body)) return {success:true};
      return reply.code(403).send({success:false});
    } catch { return reply.code(409).send({success:false}); }
  });

  // Das Entfernen prüft nur die Wurzel und braucht keine Serverfreigabe.
  app.post<{Body: {wurzel?: unknown}}>('/teilprojekt/wurzel-pruefen', async (req, reply) => {
    if (!istLoopback(req.ip) || req.headers.origin !== undefined) {
      return reply.code(403).send({success: false, error: 'nur_lokal'});
    }
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
      return reply.code(415).send({success: false, error: 'nur_json'});
    }
    const wurzel = teilprojektWurzel();
    if (req.body?.wurzel !== wurzel) return reply.code(403).send({success: false, error: 'teilprojekt_wurzel_ungueltig'});
    try {
      const projektPfade = teilprojektProjektPfade();
      const aktivePfade = manager.statusAll().projekte.map(p => p.pfad);
      await pruefeTeilprojektWurzel(wurzel, [...projektPfade, ...aktivePfade]);
      return {success: true};
    } catch (error) {
      if (error instanceof TeilprojektConfigFehler) {
        return reply.code(409).send({success: false, error: 'teilprojekt_wurzel_nicht_pruefbar', grund: error.grund});
      }
      if ((error as Error).message === 'teilprojekt_wurzel_ueberwacht') {
        return reply.code(409).send({success: false, error: 'teilprojekt_wurzel_ueberwacht'});
      }
      const meldung = (error as Error).message;
      return reply.code(409).send({success: false, error: meldung.startsWith('teilprojekt_wurzel_nicht_pruefbar: ')
        ? meldung : 'teilprojekt_wurzel_nicht_pruefbar'});
    }
  });

  // P9-T28: welcher Weg (LAN/Tunnel) ist fuer die lokale API-Weiterleitung aktiv? Nur Metadaten.
  app.get('/api-weiterleitung/status', async (req, reply) => {
    if (!istLoopback(req.ip) || req.headers.origin !== undefined) return reply.code(403).send({ success: false, error: 'nur_lokal' });
    const w = opts.weiterleitung;
    if (!w) return { success: true, lauscht: false, aktiv: null, hinweis: 'Weiterleitung aus (Port 0) oder nicht gestartet.' };
    return w.status();
  });

  // A8 additive metadata-only status for Tray; no credentials or binary payloads.
  app.get<{Params:{name:string}}>('/projects/:name/assets/status',async(req,reply)=>{
    if(!istLoopback(req.ip)||req.headers.origin!==undefined)return reply.code(403).send({success:false,error:'nur_lokal'});
    if(!manager.get(req.params.name))return reply.code(404).send({success:false,error:'projekt_unbekannt'});
    const state=await manager.assetSync.status(req.params.name);
    return {success:true,...(state??{modus:'aus'})};
  });

  // P22-T240 (d): Aufraeumwerkzeug des Asset-Sync-Zustandsordners (pc-before-install-Duplikate, verwaiste Temp-Dateien).
  // Nur lokal. Standard Vorschau; Loeschen nur mit {ausfuehren:true, bestaetigt:true} (USER-FREIGABE). limit = max. Dateien je Lauf.
  app.post<{Params:{name:string};Body:{ausfuehren?:unknown;bestaetigt?:unknown;limit?:unknown}}>('/projects/:name/asset-sync/aufraeumen',async(req,reply)=>{
    if(!istLoopback(req.ip)||req.headers.origin!==undefined)return reply.code(403).send({success:false,error:'nur_lokal'});
    if(!manager.get(req.params.name))return reply.code(404).send({success:false,error:'projekt_unbekannt'});
    const b=req.body??{},limit=typeof b.limit==='number'&&Number.isSafeInteger(b.limit)&&b.limit>0?b.limit:undefined;
    if(b.ausfuehren===true&&b.bestaetigt!==true)return reply.code(400).send({success:false,error:'bestaetigung_fehlt',hinweis:'Ausfuehren braucht bestaetigt:true (User-Freigabe).'});
    const r=await manager.assetSync.aufraeumen(req.params.name,{ausfuehren:b.ausfuehren===true,bestaetigt:b.bestaetigt===true,limit});
    if(!r)return reply.code(409).send({success:false,error:'asset_sync_nicht_verwaltet'});
    return {success:true,...r};
  });

  // ---- GET /reverse/status -----------------------------------------------
  // P18-T16/RV6: Vertrag fuer den Tray (RV7). Nur Loopback ohne Origin; nur Metadaten, keine Zugangsdaten.
  // { aktiv, pfad, modus:'aus'|'offen'|'api'|'fehler', fehler?, policy?, auftraege:[{pfad,art,bytes_erledigt,groesse,fehler}], erkannt, wartend_stabil }
  app.get('/reverse/status', async (req, reply) => {
    if (!istLoopback(req.ip) || req.headers.origin !== undefined) return reply.code(403).send({ success: false, error: 'nur_lokal' });
    return { success: true, ...(await manager.reverse.status()) };
  });

  // ---- POST /reverse/konfig ----------------------------------------------
  // P18-T16/RV6: { aktiv?:bool, pfad?:string(absolut), geloeschte_ausblenden?:bool } -> config.json atomar
  // (Fremdfelder bleiben), bei aktiv/pfad startet nur die Reverse-Bindung neu.
  app.post('/reverse/konfig', async (req, reply) => {
    if (!istLoopback(req.ip) || req.headers.origin !== undefined) return reply.code(403).send({ ok: false, error: 'nur_lokal' });
    const body = req.body as Record<string, unknown> | null | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply.code(400).send({ ok: false, error: 'JSON-Objekt erforderlich' });
    const e: { aktiv?: boolean; pfad?: string; geloeschte_ausblenden?: boolean } = {};
    if (body.aktiv !== undefined) { if (typeof body.aktiv !== 'boolean') return reply.code(400).send({ ok: false, error: 'aktiv (boolean) erwartet' }); e.aktiv = body.aktiv; }
    if (body.pfad !== undefined) { if (typeof body.pfad !== 'string') return reply.code(400).send({ ok: false, error: 'pfad (string) erwartet' }); e.pfad = body.pfad; }
    if (body.geloeschte_ausblenden !== undefined) { if (typeof body.geloeschte_ausblenden !== 'boolean') return reply.code(400).send({ ok: false, error: 'geloeschte_ausblenden (boolean) erwartet' }); e.geloeschte_ausblenden = body.geloeschte_ausblenden; }
    if (!Object.keys(e).length) return reply.code(400).send({ ok: false, error: 'aktiv, pfad oder geloeschte_ausblenden erforderlich' });
    try {
      const r = await manager.setzeReverseKonfig(e);
      return { ok: true, ...r, status: await manager.reverse.status() };
    } catch (err) {
      return reply.code(err instanceof TypeError ? 400 : 500).send({ ok: false, error: (err as Error).message });
    }
  });

  // ---- POST /projects -----------------------------------------------------
  app.post('/projects', async (req, reply) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      reply.code(400);
      return { error: 'expected JSON object body' };
    }
    const { name, pfad } = body as { name?: unknown; pfad?: unknown };
    if (typeof name !== 'string' || name.length === 0) {
      reply.code(400);
      return { error: 'missing field: name' };
    }
    if (typeof pfad !== 'string' || pfad.length === 0) {
      reply.code(400);
      return { error: 'missing field: pfad' };
    }
    // Doppelt-Add → 409 (kompatibel zu moo)
    if (manager.status(name)) {
      reply.code(409);
      return { error: 'project exists' };
    }
    try {
      const stat = fs.statSync(pfad);
      if (!stat.isDirectory()) {
        reply.code(400);
        return { error: 'path is not a directory' };
      }
    } catch {
      reply.code(400);
      return { error: 'path is not a directory' };
    }

    try {
      const projekt = await manager.register(name, pfad);
      return { ok: true, projekt };
    } catch (err) {
      reply.code(500);
      return { ok: false, error: (err as Error).message };
    }
  });

  // ---- GET /projects/:name/status ----------------------------------------
  app.get<{ Params: { name: string } }>('/projects/:name/status', async (req, reply) => {
    const { name } = req.params;
    const s = manager.status(name);
    if (!s) {
      reply.code(404);
      return { error: 'unknown project' };
    }
    // watcher_running (moo-Kontrakt) + running (neu) beide liefern — Tray-Kompat
    return {
      name: s.name,
      pfad: s.pfad,
      enabled: s.enabled,
      watcher_running: s.running,
      running: s.running,
    };
  });

  // ---- POST /projects/:name/enable ---------------------------------------
  app.post<{ Params: { name: string } }>('/projects/:name/enable', async (req, reply) => {
    return safeCall(reply, () => manager.enable(req.params.name));
  });

  // ---- POST /projects/:name/disable --------------------------------------
  app.post<{ Params: { name: string } }>('/projects/:name/disable', async (req, reply) => {
    return safeCall(reply, () => manager.disable(req.params.name));
  });

  // ---- POST /projects/:name/asset-sync -----------------------------------
  // P13-T45: Tray-Schalter. Setzt asset_sync.aktiv im Daemon (Speicher + config.json) und
  // startet nur die Asset-Bindung dieses Projekts neu. Nur Loopback ohne Origin (kein Browser).
  app.post<{ Params: { name: string } }>('/projects/:name/asset-sync', async (req, reply) => {
    if (!istLoopback(req.ip) || req.headers.origin !== undefined) return reply.code(403).send({ ok: false, error: 'nur_lokal' });
    const body = req.body as { aktiv?: unknown } | null | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.aktiv !== 'boolean') {
      return reply.code(400).send({ ok: false, error: 'aktiv (boolean) erforderlich' });
    }
    if (!manager.get(req.params.name)) return reply.code(404).send({ ok: false, error: `Projekt "${req.params.name}" nicht gefunden` });
    try {
      const r = await manager.setzeAssetSyncAktiv(req.params.name, body.aktiv);
      return { ok: true, name: req.params.name, ...r };
    } catch (err) {
      return reply.code(500).send({ ok: false, error: (err as Error).message });
    }
  });

  // ---- DELETE /projects/:name --------------------------------------------
  app.delete<{ Params: { name: string } }>('/projects/:name', async (req, reply) => {
    return safeCall(reply, () => manager.unregister(req.params.name));
  });

  // ---- POST /projects/:name/reindex --------------------------------------
  // TRAY-5: Der Tray-Button "Neu indexieren" rief diese Route schon immer auf,
  // es gab sie nur nie — der Fehler wurde im Tray verschluckt und als Erfolg
  // gemeldet. Setzt parsed_at/indexed_at zurueck; das eigentliche Parsen macht
  // der ParserWorker der REST-API ueber seinen Backlog, nicht dieser Daemon.
  app.post<{ Params: { name: string } }>(
    '/projects/:name/reindex',
    async (req, reply) => {
      const { name } = req.params;
      if (!manager.status(name)) {
        reply.code(404);
        return { error: 'unknown project' };
      }
      try {
        const result = apiWeg
          ? ((await trayApi<{ ergebnis?: Record<string, unknown> }>('reindex', name)).ergebnis ?? {})
          : await resetProjectParse(name);
        return { ok: true, ...result };
      } catch (err) {
        reply.code(500);
        return { ok: false, error: (err as Error).message };
      }
    },
  );

  // ---- POST /projects/:name/reparse --------------------------------------
  // REPARSE-2: Symbole neu erzeugen, Embeddings NICHT anfassen.
  //
  // Unterschied zu /reindex, der wichtig ist: reindex verwirft Parse UND
  // Embeddings — jede Datei wird neu eingelesen und neu embedded, das kostet
  // Rechenzeit und Geld. reparse erzeugt nur Symbole, Statements und
  // Call-Kanten neu und laesst die Vektoren in Ruhe. Nach einer
  // Parser-Verbesserung ist genau das gewollt: der Dateiinhalt hat sich nicht
  // geaendert, die Chunks sind unveraendert gueltig.
  //
  // ANTWORTET SOFORT: ein Reparse ueber tausende Dateien laeuft laenger als
  // jedes HTTP-Timeout. Fortschritt steht im Daemon-Log.
  app.post<{
    Params: { name: string };
    Body?: { extensions?: string[]; nur_veraltete?: boolean };
  }>(
    '/projects/:name/reparse',
    async (req, reply) => {
      const { name } = req.params;
      if (!manager.status(name)) {
        reply.code(404);
        return { error: 'unknown project' };
      }
      const extensions = req.body?.extensions;
      const nurVeraltete = req.body?.nur_veraltete === true;

      // Bewusst NICHT awaited — der Aufrufer bekommt sofort Antwort.
      // P9-T27: im API-Weg startet die API den Reparse (Fortschritt dann im API-Log).
      void (apiWeg
        ? trayApi('reparse', name, { extensions, nur_veraltete: nurVeraltete })
        : reparseProject(name, { extensions, nurVeraltete })).catch((err) => {
        console.error(`[Synapse] Reparse "${name}" abgebrochen:`, err);
      });

      return {
        ok: true,
        project: name,
        message:
          'Reparse gestartet. Symbole werden neu erzeugt, die Embeddings bleiben unangetastet. ' +
          'Fortschritt im Daemon-Log.',
      };
    },
  );

  // ---- POST /projects/:name/open-file ------------------------------------
  // TRAY-5: Oeffnet eine Datei im Standard-Programm des Nutzers. Body ist der
  // Pfad als Klartext (so schickt ihn der Tray seit jeher).
  // Der Daemon lauscht zwar nur auf 127.0.0.1, der Pfad wird trotzdem gegen den
  // Projekt-Root geprueft: sonst waere das ein Hebel, ueber den Browser-Requests
  // beliebige Dateien auf dem Rechner oeffnen koennten.
  app.post<{ Params: { name: string } }>(
    '/projects/:name/open-file',
    async (req, reply) => {
      const { name } = req.params;
      const info = manager.status(name);
      if (!info) {
        reply.code(404);
        return { error: 'unknown project' };
      }

      const roh = typeof req.body === 'string' ? req.body.trim() : '';
      if (!roh) {
        reply.code(400);
        return { error: 'kein Pfad im Body' };
      }

      const root = path.resolve(info.pfad);
      const ziel = path.resolve(root, roh);
      if (ziel !== root && !ziel.startsWith(root + path.sep)) {
        reply.code(400);
        return { error: 'Pfad liegt ausserhalb des Projekts' };
      }
      if (!fs.existsSync(ziel)) {
        reply.code(404);
        return { error: 'Datei existiert nicht' };
      }

      const opener =
        process.platform === 'darwin' ? 'open'
        : process.platform === 'win32' ? 'explorer'
        : 'xdg-open';
      try {
        // Losgeloest starten: der Editor soll den Daemon ueberleben.
        const kind = spawn(opener, [ziel], { detached: true, stdio: 'ignore' });
        kind.unref();
        return { ok: true, opened: ziel };
      } catch (err) {
        reply.code(500);
        return { ok: false, error: (err as Error).message };
      }
    },
  );

  // ---- GET /projects/:name/history ---------------------------------------
  // Letzte N watcher_events (Default 50). Quelle: PostgreSQL watcher_events —
  // wird vom core-Watcher bei jedem chokidar-Event befuellt (siehe core/watcher/index.ts).
  // Wird vom Tray-Context-Menue "Details" genutzt.
  app.get<{ Params: { name: string }; Querystring: { limit?: string } }>(
    '/projects/:name/history',
    async (req, reply) => {
      const { name } = req.params;
      if (!manager.status(name)) {
        reply.code(404);
        return { error: 'unknown project' };
      }
      let limit = parseInt(req.query.limit ?? '50', 10);
      if (!Number.isFinite(limit) || limit <= 0) limit = 50;
      if (limit > 500) limit = 500;
      try {
        if (apiWeg) return { events: (await trayApi<{ events?: unknown[] }>('history', name, { limit })).events ?? [] };
        const pool = getPool();
        const { rows } = await pool.query(
          `SELECT event_type, file_path, created_at, details
             FROM watcher_events
            WHERE project = $1
            ORDER BY created_at DESC
            LIMIT $2`,
          [name, limit],
        );
        return { events: rows };
      } catch (err) {
        reply.code(500);
        return { error: (err as Error).message };
      }
    },
  );

  // ---- GET /projects/:name/file_versions ---------------------------------
  // Letzte N Eintraege aus file_versions-Tabelle (Synapse-eigene "Commits"
  // mit reason + feature_tag + agent_id + git_commit_sha + agent_note).
  // Wird vom Tray-Events-Tab genutzt — zeigt was Synapse-Tools gemacht
  // haben statt was chokidar an Roh-Events sah.
  app.get<{ Params: { name: string }; Querystring: { limit?: string } }>(
    '/projects/:name/file_versions',
    async (req, reply) => {
      const { name } = req.params;
      if (!manager.status(name)) {
        reply.code(404);
        return { error: 'unknown project' };
      }
      let limit = parseInt(req.query.limit ?? '100', 10);
      if (!Number.isFinite(limit) || limit <= 0) limit = 100;
      if (limit > 1000) limit = 1000;
      try {
        if (apiWeg) return { versions: (await trayApi<{ versions?: unknown[] }>('file_versions', name, { limit })).versions ?? [] };
        const pool = getPool();
        const { rows } = await pool.query(
          `SELECT id, file_path, edit_action, agent_id, reason, feature_tag,
                  git_commit_sha, agent_note, created_at
             FROM file_versions
            WHERE project = $1
            ORDER BY created_at DESC
            LIMIT $2`,
          [name, limit],
        );
        return { versions: rows };
      } catch (err) {
        reply.code(500);
        return { error: (err as Error).message };
      }
    },
  );

  // ---- GET /projects/:name/specialists -----------------------------------
  // Primary: PostgreSQL wrapper_status — gibt alle registrierten Spezialisten
  // mit Status/Modell/Tokens/wrapperPid zurueck.
  // Fallback auf .synapse/agents/status.json wenn PG-Tabelle leer ist.
  // Wird vom Tray-Context-Menue "Agenten" genutzt.
  app.get<{ Params: { name: string } }>(
    '/projects/:name/specialists',
    async (req, reply) => {
      const projectName = req.params.name;
      const info = manager.status(projectName);
      if (!info) {
        reply.code(404);
        return { error: 'unknown project' };
      }
      try {
        // Primary: PostgreSQL wrapper_status
        const pgRows = apiWeg
          ? ((await trayApi<{ zeilen?: WrapperStatusRow[] }>('specialists', projectName)).zeilen ?? []).map(alsWrapperZeile)
          : await listWrapperStatus(projectName);
        // Metadaten (maxSpecialists, lastUpdate-Fallback) aus status.json
        const statusFile = await readStatus(info.pfad);

        if (pgRows.length > 0) {
          const specialists: Record<string, unknown> = {};
          for (const row of pgRows) {
            specialists[row.identityId ? 'identity:'+row.identityId : row.agentName] = pgRowToSpecialist(row);
          }
          return {
            project: projectName,
            specialists,
            maxSpecialists: statusFile.maxSpecialists,
            lastUpdate: pgRows[0].lastActivity.toISOString(),
          };
        }

        // Fallback: status.json wenn PG-Tabelle leer
        return {
          project: projectName,
          specialists: statusFile.specialists,
          maxSpecialists: statusFile.maxSpecialists,
          lastUpdate: statusFile.lastUpdate,
        };
      } catch (err) {
        reply.code(500);
        return { error: (err as Error).message };
      }
    },
  );

  // ---- POST /projects/:name/specialists/:specName/stop -------------------
  // Sendet SIGTERM an die wrapperPid (PG primary, status.json fallback)
  // und bereinigt beide Stores (status.json + PG wrapper_status).
  // Bei bereits toten Prozessen: no-op mit ok.
  app.post<{ Params: { name: string; specName: string } }>(
    '/projects/:name/specialists/:specName/stop',
    async (req, reply) => {
      const { name, specName } = req.params;
      const identityId = specName.startsWith('identity:') ? specName.slice(9) : null;
      const agentName = specName.startsWith('legacy:') ? specName.slice(7) : specName;
      const info = manager.status(name);
      if (!info) {
        reply.code(404);
        return { error: 'unknown project' };
      }
      try {
        // PG primary: wrapperPid aus wrapper_status
        const pgRow = await (apiWeg
          ? trayApi<{ zeile?: WrapperStatusRow | null }>('specialist', name, identityId ? {identity_id:identityId} : {agent:agentName}).then((r) => r.zeile ?? null)
          : (identityId ? loeseAgentZiel(name,{identity_id:identityId}) : Promise.resolve(agentName)).then(z => getWrapperStatus(z,name))).catch(() => null);
        // Fallback: status.json (fuer Wrapper die noch keinen Heartbeat geschrieben haben)
        const statusFile = await readStatus(info.pfad).catch(() => null);
        const wrapperPid = pgRow?.wrapperPid ?? (!identityId ? statusFile?.specialists[agentName]?.wrapperPid : null);
        if (!wrapperPid) {
          reply.code(404);
          return { error: `unknown specialist: ${specName}` };
        }
        // SIGTERM — es ist ok wenn der Prozess schon tot ist
        try {
          process.kill(wrapperPid, 'SIGTERM');
        } catch (err: any) {
          if (err.code !== 'ESRCH') throw err; // ESRCH = no such process, harmlos
        }
        // Cleanup: status.json + PG (beide, non-fatal einzeln)
        if (!identityId) await removeSpecialist(info.pfad, agentName).catch(() => { /* non-fatal */ });
        await (apiWeg
          ? trayApi('specialist_entfernen', name, identityId ? {identity_id:identityId} : {agent:agentName})
          : (identityId ? loeseAgentZiel(name,{identity_id:identityId}) : Promise.resolve(agentName)).then(z => removeWrapperStatus(z,name))).catch(() => { /* non-fatal */ });
        return { ok: true, stopped: specName, wrapperPid };
      } catch (err) {
        reply.code(500);
        return { error: (err as Error).message };
      }
    },
  );

  // ---- GET /projects/:name/channels?archiv=1 ------------------------------
  // Liefert die Channels eines Projekts (fuer Tray-Submenu).
  // CH-5: OHNE Parameter nur die aktiven — archivierte sind bewusst draussen, sonst waere
  // das Aufraeumen wirkungslos. Mit archiv=1 kommen sie dazu (Name traegt dann ~archiv-<datum>).
  app.get<{ Params: { name: string }; Querystring: { archiv?: string } }>(
    '/projects/:name/channels',
    async (req, reply) => {
      try {
        const mitArchiv = req.query.archiv === '1' || req.query.archiv === 'true';
        const channels = apiWeg
          ? ((await trayApi<{ channels?: unknown[] }>('channels', req.params.name, { mit_archiv: mitArchiv })).channels ?? [])
          : await listChannels(req.params.name, { mitArchiv });
        return { project: req.params.name, mit_archiv: mitArchiv, channels };
      } catch (err) {
        reply.code(500);
        return { error: (err as Error).message };
      }
    },
  );

  // ---- GET /projects/:name/channels/:channel/feed?limit=50 ---------------
  // Letzte N Nachrichten eines Channels. Default 50.
  app.get<{
    Params: { name: string; channel: string };
    Querystring: { limit?: string; archiv?: string };
  }>(
    '/projects/:name/channels/:channel/feed',
    async (req, reply) => {
      const limit = req.query.limit ? Number(req.query.limit) : 50;
      // CH-8: archivierte Nachrichten bleiben per Vorgabe draussen (das erledigt
      // getChannelMessages selbst); ?archiv=1 holt sie dazu — gleicher Schalter wie ueberall.
      const mitArchiv = req.query.archiv === '1';
      try {
        const messages = apiWeg
          ? ((await trayApi<{ messages?: unknown[] }>('feed', req.params.name, { channel: req.params.channel, limit, mit_archiv: mitArchiv })).messages ?? [])
          : await getChannelMessages(req.params.name, req.params.channel, { limit, mitArchiv });
        return { project: req.params.name, channel: req.params.channel, messages };
      } catch (err) {
        reply.code(500);
        return { error: (err as Error).message };
      }
    },
  );

  // ---- POST /projects/:name/channels/:channel/post -----------------------
  // Body: { sender: string, content: string }
  app.post<{
    Params: { name: string; channel: string };
    Body: { sender?: string; content?: string };
  }>(
    '/projects/:name/channels/:channel/post',
    async (req, reply) => {
      const sender = (req.body?.sender ?? 'synapse-tray').trim();
      const content = (req.body?.content ?? '').trim();
      if (!content) {
        reply.code(400);
        return { error: 'content required' };
      }
      try {
        const res = apiWeg
          ? (await trayApi<{ nachricht?: { id: number; createdAt: string } | null }>('post', req.params.name, { channel: req.params.channel, sender, content })).nachricht ?? null
          : await postChannelMessage(req.params.name, req.params.channel, sender, content);
        if (!res) {
          reply.code(404);
          return { error: `channel "${req.params.channel}" not found` };
        }
        return { ok: true, messageId: res.id, createdAt: res.createdAt };
      } catch (err) {
        reply.code(500);
        return { error: (err as Error).message };
      }
    },
  );

  // ---- GET /projects/:name/agents ----------------------------------------
  // Aktive Chat-Agenten des Projekts (fuer Chat-Fenster Seitenleiste).
  app.get<{ Params: { name: string } }>(
    '/projects/:name/agents',
    async (req: FastifyRequest<{Params:{name:string}}>, reply: FastifyReply) => {
      try {
        const agents = apiWeg
          ? ((await trayApi<{ agents?: unknown[] }>('agents', req.params.name)).agents ?? [])
          : await listActiveAgents(req.params.name);
        return { project: req.params.name, agents };
      } catch (err) {
        reply.code(500);
        return { error: (err as Error).message };
      }
    },
  );

  // ---- GET /events (Server-Sent Events) ----------------------------------
  // Push-Stream fuer State-Changes. Tray verbindet einmal, hoert zu,
  // reagiert sofort auf register/enable/disable/unregister.
  app.get('/events', async (_req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    // Initial-Snapshot, damit der Client sofort den aktuellen State hat
    reply.raw.write(`event: state\ndata: ${JSON.stringify(manager.statusAll())}\n\n`);

    const onChange = (payload: unknown): void => {
      reply.raw.write(`event: state\ndata: ${JSON.stringify(payload)}\n\n`);
    };
    manager.events.on('state_change', onChange);

    // Heartbeat alle 25s damit Proxies/Clients den Stream nicht killen
    const heartbeat = setInterval(() => {
      reply.raw.write(`: keep-alive ${Date.now()}\n\n`);
    }, 25_000);

    _req.raw.on('close', () => {
      clearInterval(heartbeat);
      manager.events.off('state_change', onChange);
    });
    return reply;
  });

  // ---- POST /skills/:aktion ----------------------------------------------
  // Skill-DB fuer lokale Werkzeuge (skill-db.mjs, Hooks) mit dem Daemon-Token (P12-T19).
  registriereSkillsProxy(app);

  // ---- P22-T134: Mod-Inbox (nur lokal) ------------------------------------
  // Claude-Code-Mods interaktiver Sitzungen holen hier Nachrichten ab und quittieren den Turnstart (mod-inbox.ts).
  registriereModInbox(app);

  // ---- 404-Fallback -------------------------------------------------------
  app.setNotFoundHandler((_req: FastifyRequest, reply: FastifyReply) => {
    reply.code(404).send({ error: 'Not Found' });
  });

  return app;
}
