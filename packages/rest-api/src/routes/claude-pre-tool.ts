import type { FastifyInstance } from 'fastify';
import {
  agentPrincipalAusAnmeldung, baueWerkzeugMarken, holeWerkzeugRegeln, leseAgentBezugModus, leseAusweisKern, leseProfilProduktSchalter,
  haengeAusloeserHinweiseAn, lokalerProjektpfadFuerHost, mitAgentAufrufKontext, ProjectRestoreService,
  pruefeAgentToken, pruefeShellBuildSperre, pruefeZwangsPin, ZWANGS_PIN_HINWEIS_QUELLE,
} from '@synapse/core';
import { validateToken } from '../services/auth.js';
import { AGENT_IDENTITAET_SCOPE, CLAUDE_PRE_TOOL_PFAD, HAUPTAGENT_IDENTITAET_SCOPE } from '../services/agent-runtime/main-tool-profile.js';

interface Aufruf {
  project?: string;
  werkzeug?: string;
  pfade?: string[];
  schreibt?: boolean;
}

export function registriereClaudePreToolRoute(fastify: FastifyInstance): void {
  fastify.post<{ Body: Aufruf }>(CLAUDE_PRE_TOOL_PFAD, {
    schema: { body: { type: 'object', additionalProperties: false, required: ['project', 'werkzeug', 'pfade'],
      properties: { project: { type: 'string', minLength: 1, maxLength: 200 },
        werkzeug: { type: 'string', enum: ['Bash', 'Read', 'Write', 'Edit'] },
        pfade: { type: 'array', maxItems: 40, items: { type: 'string', maxLength: 4096 } },
        schreibt: { type: 'boolean' } } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const bearer = /^Bearer\s+([^\s]+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const ausweis = request.headers['x-synapse-agent-token'];
    const auth = bearer ? await validateToken(bearer) : null;
    if (!auth || !['access', 'session', 'service'].includes(auth.kind) || typeof ausweis !== 'string') return reply.code(401).send({ success: false, error: 'unauthorized' });
    const scope = auth.scope;
    const identitaetScope = [HAUPTAGENT_IDENTITAET_SCOPE, AGENT_IDENTITAET_SCOPE].find(prefix => scope?.startsWith(prefix));
    const lokalerDaemon = auth.kind === 'service' && (scope === 'daemon' || scope?.startsWith('daemon:'));
    if (scope !== null && scope !== 'mcp:tools' && !identitaetScope && !lokalerDaemon) {
      return reply.code(403).send({ success: false, error: 'zugang_scope_ungeeignet' });
    }

    const { project, werkzeug, pfade: rohPfade, schreibt } = request.body;
    if (!project || !werkzeug || !Array.isArray(rohPfade)) return reply.code(400).send({ success: false, error: 'aufruf_ungueltig' });
    const pfade = rohPfade.filter(p => p && !p.startsWith('/') && !p.includes('\\') &&
      !p.split('/').includes('..') && !/[\x00-\x1f]/.test(p));
    if (lokalerDaemon) {
      const host = await new ProjectRestoreService().daemonHost(auth.token_hash);
      if (!host || !await lokalerProjektpfadFuerHost(project, host)) {
        return reply.code(403).send({ success: false, error: 'projekt_nicht_am_daemon' });
      }
    }
    const bezug = await leseAgentBezugModus();
    const anmeldung = await pruefeAgentToken(ausweis, project, bezug).catch(() => null);
    if (!anmeldung || anmeldung.project !== project ||
      (identitaetScope && scope?.slice(identitaetScope.length) !== anmeldung.identitaet.id)) {
      return reply.code(403).send({ success: false, error: 'ausweis_ungueltig' });
    }

    const principal = agentPrincipalAusAnmeldung(anmeldung);
    const schalter = await leseProfilProduktSchalter('claude_tool_regeln', project);
    const debug = { aktiv: schalter.aktiv && !schalter.letzter_fehler, quelle: schalter.quelle, lauf_id: principal.lauf_id };
    if (!(await leseAusweisKern(project)).aktiv || !principal.lauf_id) return { success: true, debug };
    const build = werkzeug === 'Bash' ? await pruefeShellBuildSperre(principal) : null;
    const bashPolicy = build ? { shell_build_sperre: build.debug, ...(build.lokal ? { shell_build_lokal: build.lokal } : {}) } : {};
    if (!debug.aktiv) return { success: true, debug, ...bashPolicy };

    return mitAgentAufrufKontext({ principal, bezug }, async () => {
      const schreiben = werkzeug === 'Write' || werkzeug === 'Edit' || (werkzeug === 'Bash' && schreibt === true);
      const pinAktion = schreiben ? 'update' : 'read';
      const argumente = { files: pfade };
      const pin = pfade.length ? await pruefeZwangsPin({ tool: 'files', action: pinAktion, args: argumente, project,
        aufrufer: principal, herkunft: 'CLI (Claude Code)' }) : null;
      const hinweisAntwort = pfade.length && !pin?.sperre ? await haengeAusloeserHinweiseAn(
        { success: true }, 'files', { ...argumente, project, action: pinAktion }, principal.agent_id,
        { nurQuellen: [ZWANGS_PIN_HINWEIS_QUELLE], zeitbudgetMs: 300 },
      ) as { ausloeser_hinweise?: string[] } : null;
      const tool = werkzeug === 'Bash' ? 'shell' : 'files';
      const aktion = werkzeug === 'Bash' ? 'exec' : werkzeug === 'Write' ? 'create' : pinAktion;
      const aliasMarken = [...baueWerkzeugMarken(werkzeug, aktion),
        ...(werkzeug === 'Write' || werkzeug === 'Bash' ? baueWerkzeugMarken('files', pinAktion) : [])];
      const regeln = await holeWerkzeugRegeln(project, tool, aktion, principal.agent_id, { pfade, aliasMarken });
      return { success: true, debug, ...bashPolicy, werkzeug_regeln: regeln,
        hinweise: hinweisAntwort?.ausloeser_hinweise ?? [], sperre: pin?.sperre ?? null };
    });
  });
}
