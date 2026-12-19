/**
 * P22-T2 / W0b: Variante A. Kein Supervisor und keine neue Agentenverwaltung.
 * Produktionsbasis: SYNAPSE_MAIN_SYNAPSE=1, sonst artefakt-only.
 * Testoverride: intern/main_synapse (freigegeben), frisch gelesen; Fehler -> Basis.
 * Der Scope ist nur die minimale W2-Sessionbindung; W1 ersetzt ihn durch Run-Principals.
 */
import { env } from 'node:process';
import type { FastifyRequest } from 'fastify';
import { alleSchalter, getPool, entscheideToolListe, entscheideToolAufruf, gateToolListe, type InternSchalterStand } from '@synapse/core';
import { leseHauptagentSchalter, HAUPTAGENT_PROJEKT, HAUPTAGENT_AGENT_ID, HAUPTAGENT_ROLLE } from '@synapse/core';
import { getTokenRow, type AuthTokenRow } from '../auth.js';

export type MainToolProfile = 'artefakt-only' | 'main-synapse';
export const MAIN_SYNAPSE_SCOPE = 'hauptagent:main-synapse:';
export const MAIN_PROFILE_HEADER = 'x-synapse-werkzeugprofil';
/**
 * P22-T36 (W2-P1): Identitaetsweg bei Schalter hauptagent EIN. Der Bearer ist an die Main-IDENTITAET gebunden (nicht an
 * die Chat-Session); der Agenten-Ausweis kommt per Header x-synapse-agent-token. Schalter AUS = Session-Weg unveraendert.
 */
export const HAUPTAGENT_IDENTITAET_SCOPE = 'hauptagent:identitaet:';

/**
 * P22-T82: Bearer der inneren CLI eines Spezialisten im Runtime-Container (daemon-jobs 'hauptagent_mcp' fuer Nicht-Main-
 * Identitaeten). Gilt nur fuer den MCP-Weg und nur zusammen mit dem Ausweis GENAU dieser Identitaet (agentScopeAusweisPasst).
 */
export const AGENT_IDENTITAET_SCOPE = 'agent:identitaet:';
const DESKTOP_MCP_IDENTITAET_SCOPE = 'agent:desktop-mcp:';
const mcpUserAnfragen = new WeakSet<FastifyRequest>();

/** Der Auth-Hook übergibt den bereits geprüften OAuth-Access-Token des Instanz-Admins. */
export function merkeMcpUserAnfrage(request: FastifyRequest, row: AuthTokenRow): void {
  if (row.kind === 'access' && row.client_id && row.account_rolle === 'instanz_admin' &&
      row.scope?.split(/\s+/).includes('mcp:tools')) mcpUserAnfragen.add(request);
}

export function istMcpUserAnfrage(request: FastifyRequest): boolean {
  return mcpUserAnfragen.has(request);
}

export function agentIdentitaetScope(identityId: string): string {
  if (!/^[a-zA-Z0-9-]{1,128}$/.test(identityId)) throw new Error('Ungueltige Agenten-Identitaet');
  return AGENT_IDENTITAET_SCOPE + identityId;
}

export function desktopMcpIdentitaetScope(identityId: string): string {
  return DESKTOP_MCP_IDENTITAET_SCOPE + agentIdentitaetScope(identityId).slice(AGENT_IDENTITAET_SCOPE.length);
}

/** Der Ausweis-Header gehört zur aktiven Identität aus dem Scope. Andere Scopes bleiben unverändert. */
export async function agentScopeAusweisPasst(scope: string | null, headers: Record<string, unknown>): Promise<boolean> {
  const prefix = scope?.startsWith(DESKTOP_MCP_IDENTITAET_SCOPE) ? DESKTOP_MCP_IDENTITAET_SCOPE : AGENT_IDENTITAET_SCOPE;
  if (!scope?.startsWith(prefix)) return true;
  const ausweis = typeof headers['x-synapse-agent-token'] === 'string' ? (headers['x-synapse-agent-token'] as string).trim() : '';
  if (!ausweis) return false;
  try {
    const r = await getPool().query(
      `SELECT 1 FROM agent_identitaeten i JOIN agent_identitaet_tokens t ON t.identity_id = i.id
        WHERE i.id = $1 AND i.status = 'aktiv' AND t.token_offen = $2 AND t.widerrufen_am IS NULL
          AND (t.gueltig_bis IS NULL OR t.gueltig_bis > NOW()) LIMIT 1`,
      [scope.slice(prefix.length), ausweis]);
    return r.rows.length === 1;
  } catch {
    return false;
  }
}

export function hauptagentIdentitaetScope(identityId: string): string {
  if (!/^[a-zA-Z0-9-]{1,128}$/.test(identityId)) throw new Error('Ungueltige Hauptagenten-Identitaet');
  return HAUPTAGENT_IDENTITAET_SCOPE + identityId;
}

export interface MainProfileStand {
  profile: MainToolProfile;
  quelle: 'standard' | 'intern';
  bis: string | null;
  revision: string | null;
  letzterFehler: string | null;
}

export function entscheideMainProfil(
  env: NodeJS.ProcessEnv,
  override?: InternSchalterStand,
  jetzt = Date.now(),
): MainProfileStand {
  const basis: MainProfileStand = {
    profile: env.SYNAPSE_MAIN_SYNAPSE === '1' ? 'main-synapse' : 'artefakt-only',
    quelle: 'standard', bis: null, revision: null, letzterFehler: null,
  };
  if (env.SYNAPSE_INTERN_TOOL !== '1' || !override || override.name !== 'main_synapse'
    || override.modus !== 'freigegeben' || !override.gesetzt_am
    || (override.bis === null ? !override.dauerhaft
      : !Number.isFinite(Date.parse(override.bis)) || Date.parse(override.bis) <= jetzt)) return basis;
  return {
    profile: override.gesetzt ? 'main-synapse' : 'artefakt-only',
    quelle: 'intern', bis: override.bis, revision: override.gesetzt_am, letzterFehler: null,
  };
}

export async function leseMainProfil(): Promise<MainProfileStand> {
  if (process.env.SYNAPSE_INTERN_TOOL !== '1') return entscheideMainProfil(process.env);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Kein leseSchalter-Cache: dessen Fehlerfall behaelt absichtlich den alten Stand.
    const staende = await Promise.race([
      alleSchalter(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Intern-Lesezeitlimit')), 2000);
        timer.unref?.();
      }),
    ]);
    return entscheideMainProfil(process.env, staende.find(s => s.name === 'main_synapse'));
  } catch {
    return { ...entscheideMainProfil(process.env), letzterFehler: 'Intern-Schalter nicht lesbar; Produktionsbasis gilt.' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function mainProfileScope(sessionId: string): string {
  if (!/^[a-zA-Z0-9-]{1,128}$/.test(sessionId)) throw new Error('Ungueltige Hauptagenten-Session');
  return MAIN_SYNAPSE_SCOPE + sessionId;
}

export const CLAUDE_PRE_TOOL_PFAD = '/api/claude/pre-tool-use';
export const MCP_STREAMABLE_HTTP_PFADE = ['/', '/mcp'] as const;

/** Nur feste Gründe und Fehlercodes, keine Header, Request-Bodies oder Query-Parameter. */
export function loggeMcpHttpFehler(request: FastifyRequest, status: 200 | 400 | 401, grund: string, code: string | number, rpcMethode?: unknown): void {
  if (env.SYNAPSE_MCP_HTTP_FEHLER_LOG === '0') return;
  const pfad = request.url.split('?')[0];
  if (!['/', '/mcp', '/mcp/messages', '/mcp/sse'].includes(pfad)) return;
  const rpc_methode = rpcMethode === undefined ? undefined
    : typeof rpcMethode === 'string' && /^[a-zA-Z/_]{1,60}$/.test(rpcMethode) ? rpcMethode : 'unzulaessig';
  request.log.warn({ statusCode:status, methode:request.method, pfad, grund, code, rpc_methode }, 'MCP HTTP Anfrage abgelehnt');
}

function istMcpPostPfad(method: string, pathname: string): boolean {
  return method === 'POST' && (MCP_STREAMABLE_HTTP_PFADE.some(pfad => pfad === pathname) || pathname === '/mcp/messages');
}

/** Selbst ein entfernter Profil-/Sessionheader darf den Ausweis nicht zum Legacy-Token machen. */
export function mainScopePasst(
  scope: string | null,
  method: string,
  pathname: string,
  headers: Record<string, unknown>,
): boolean {
  if (method === 'POST' && pathname === CLAUDE_PRE_TOOL_PFAD &&
    (scope?.startsWith(HAUPTAGENT_IDENTITAET_SCOPE) || scope?.startsWith(AGENT_IDENTITAET_SCOPE))) {
    // Der PreToolUse-Handler bindet den Ausweis an dieselbe Identität und führt kein Werkzeug aus.
    return typeof headers['x-synapse-agent-token'] === 'string';
  }
  // P22-T36: der Identitaets-Bearer gilt nur fuer den MCP-Weg mit Werkzeugprofil und Ausweis.
  if (scope?.startsWith(HAUPTAGENT_IDENTITAET_SCOPE)) {
    // P22-T8: derselbe Bearer darf den API-Transport des Hauptagenten nutzen (Ausweis Pflicht; Identitaet prueft die Route).
    if (((method === 'POST' && pathname === '/api/agent-api/messages') || (method === 'GET' && pathname === '/api/agent-api/rahmen'))
      && typeof headers['x-synapse-agent-token'] === 'string') return true;
    return istMcpPostPfad(method, pathname)
      && headers[MAIN_PROFILE_HEADER] === 'main-synapse'
      && typeof headers['x-synapse-agent-token'] === 'string';
  }
  // Der native Desktop-Bearer hat ausschließlich Zugriff auf die HTTP-MCP-Endpunkte.
  if (scope?.startsWith(DESKTOP_MCP_IDENTITAET_SCOPE)) {
    const stateless = pathname === '/mcp' && (method === 'GET' || method === 'DELETE');
    return (istMcpPostPfad(method, pathname) || stateless) &&
      typeof headers['x-synapse-agent-token'] === 'string';
  }
  // P22-T82: Spezialisten-Bearer im Container nur fuer den MCP-Weg mit Ausweis (Identitaet prueft agentScopeAusweisPasst).
  if (scope?.startsWith(AGENT_IDENTITAET_SCOPE)) {
    // P22-T179: derselbe Bearer darf den API-Transport nutzen (Ausweis Pflicht; Freigabe und Identitaet prueft die Route).
    if (((method === 'POST' && pathname === '/api/agent-api/messages') || (method === 'GET' && pathname === '/api/agent-api/rahmen'))
      && typeof headers['x-synapse-agent-token'] === 'string') return true;
    return istMcpPostPfad(method, pathname) && typeof headers['x-synapse-agent-token'] === 'string';
  }
  if (!scope?.startsWith(MAIN_SYNAPSE_SCOPE)) return true;
  return istMcpPostPfad(method, pathname)
    && headers[MAIN_PROFILE_HEADER] === 'main-synapse'
    && headers['x-synapse-hauptagent-session'] === scope.slice(MAIN_SYNAPSE_SCOPE.length);
}

export interface MainToolAccess {
  profile: MainToolProfile;
  sessionId: string | null;
  agentId: string | null;
  stand?: MainProfileStand;
  error?: string;
  /** P22-T36: gesetzt nur auf dem Identitaetsweg (Schalter hauptagent EIN). */
  identityId?: string | null;
}

interface ProfileDeps {
  stand(): Promise<MainProfileStand>;
  token(value: string): Promise<AuthTokenRow | null>;
  session(id: string): Promise<boolean>;
  /** P22-T36: optional (Bestandstests liefern sie nicht) - ohne beide gilt nur der Session-Weg. */
  hauptagent?(): Promise<{ aktiv: boolean }>;
  identitaet?(identityId: string, sessionId: string | null, ausweis: string): Promise<boolean>;
}
const deps: ProfileDeps = {
  stand: leseMainProfil,
  token: getTokenRow,
  session: async id => (await getPool().query(
    'SELECT id FROM agent_runtime_sessions WHERE id = $1 AND runtime = $2', [id, 'claude'],
  )).rows.length === 1,
  hauptagent: leseHauptagentSchalter,
  // Ausweis gehoert zur aktiven Main-Identitaet (Rolle main im reservierten Bereich) und ist gueltig; Session (falls genannt) gehoert ihr.
  identitaet: async (identityId, sessionId, ausweis) => {
    const r = await getPool().query(
      `SELECT 1 FROM agent_identitaeten i JOIN agent_identitaet_tokens t ON t.identity_id = i.id
        WHERE i.id = $1 AND i.project = $2 AND i.rolle = $3 AND i.status = 'aktiv' AND t.token_offen = $4
          AND t.widerrufen_am IS NULL AND (t.gueltig_bis IS NULL OR t.gueltig_bis > NOW()) LIMIT 1`,
      [identityId, HAUPTAGENT_PROJEKT, HAUPTAGENT_ROLLE, ausweis]);
    if (r.rows.length !== 1) return false;
    if (!sessionId) return true;
    return (await getPool().query('SELECT 1 FROM agent_runtime_sessions WHERE id::text = $1 AND identity_id = $2', [sessionId, identityId])).rows.length === 1;
  },
};

/** Ein Header waehlt nur einen Kandidaten; Freigabe und Ausweis bestaetigt der Server. */
export async function mainToolAccess(
  headers: Record<string, unknown>,
  d: ProfileDeps = deps,
): Promise<MainToolAccess> {
  const sessionId = typeof headers['x-synapse-hauptagent-session'] === 'string'
    ? (headers['x-synapse-hauptagent-session'] as string).trim() || null : null;
  const legacy: MainToolAccess = { profile: 'artefakt-only', sessionId, agentId: null };
  if (headers[MAIN_PROFILE_HEADER] !== 'main-synapse') return legacy;
  const denied = (error: string): MainToolAccess => ({ ...legacy, error });
  // P22-T36: Identitaetsweg nur mit Ausweis-Header UND Identitaets-Bearer; alles andere bleibt der Session-Weg.
  const ausweis = typeof headers['x-synapse-agent-token'] === 'string' ? (headers['x-synapse-agent-token'] as string).trim() : '';
  if (ausweis && d.hauptagent && d.identitaet) {
    const bearerI = typeof headers.authorization === 'string'
      ? /^Bearer\s+(.+)$/i.exec(headers.authorization)?.[1]?.trim() : null;
    let rowI: AuthTokenRow | null = null;
    try { rowI = bearerI ? await d.token(bearerI) : null; } catch { return denied('main_profil_nicht_pruefbar'); }
    if (rowI?.scope?.startsWith(HAUPTAGENT_IDENTITAET_SCOPE)) {
      const identityId = rowI.scope.slice(HAUPTAGENT_IDENTITAET_SCOPE.length);
      if (sessionId && !/^[a-zA-Z0-9-]{1,128}$/.test(sessionId)) return denied('main_session_fehlt');
      try {
        if (!(await d.hauptagent()).aktiv) return denied('hauptagent_aus');
        if (rowI.kind !== 'service' || (rowI.expires_at && rowI.expires_at.getTime() <= Date.now())
          || !await d.identitaet(identityId, sessionId, ausweis)) return denied('main_identitaet_nicht_autorisiert');
        return { profile: 'main-synapse', sessionId: sessionId ?? 'identitaet-' + identityId, agentId: HAUPTAGENT_AGENT_ID, identityId };
      } catch {
        return denied('main_profil_nicht_pruefbar');
      }
    }
  }
  if (!sessionId || !/^[a-zA-Z0-9-]{1,128}$/.test(sessionId)) return denied('main_session_fehlt');
  try {
    const stand = await d.stand();
    if (stand.profile !== 'main-synapse') return { ...denied('main_synapse_aus'), stand };
    const bearer = typeof headers.authorization === 'string'
      ? /^Bearer\s+(.+)$/i.exec(headers.authorization)?.[1]?.trim() : null;
    const row = bearer ? await d.token(bearer) : null;
    if (!row || row.kind !== 'service' || row.scope !== mainProfileScope(sessionId)
      || (row.expires_at && row.expires_at.getTime() <= Date.now())
      || !await d.session(sessionId)) return denied('main_session_nicht_autorisiert');
    return { profile: 'main-synapse', sessionId, agentId: 'main-' + sessionId, stand };
  } catch {
    return denied('main_profil_nicht_pruefbar');
  }
}

/** Reguläres Inventar kommt unverändert aus dem bestehenden MCP-Dispatcher.
 * P22-T13 K16.2: REST-Adapter des EINEN Gate-Kerns (core tool-gate.ts); Semantik unveraendert. */
export function mainToolListe<T extends { name: string }>(tools: T[], access: MainToolAccess): T[] {
  return entscheideToolListe(tools, { transport: access });
}

/** tools/list mit Profilteil (nur bei W1b-Durchsetzung und identitaetsgebundenem Transporttoken). */
export async function mainToolListeMitProfil<T extends { name: string; inputSchema?: { properties?: Record<string, unknown> } }>(
  tools: T[], access: MainToolAccess, transportToken?: string, internMcpUser = false,
): Promise<T[]> {
  return gateToolListe(tools, { transport: access, transportToken, internMcpUser });
}

/** tokenAufruf (nur unter W1b-Durchsetzung): Akteur kommt aus dem Token, keine synthetische Main-ID vergleichen (K16.1). */
export function mainToolAblehnung(
  name: string, args: Record<string, unknown>, access: MainToolAccess, tools: { name: string }[],
  optionen: { tokenAufruf?: boolean } = {},
): string | null {
  return entscheideToolAufruf(name, args, { transport: access, tokenAufruf: optionen.tokenAufruf === true }, tools)?.code ?? null;
}
