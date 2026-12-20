import type { FastifyRequest } from 'fastify';
import {
  accountsErzwungen, ausweisPasstZumAccount, mitAccountZugang, type AccountZugang, type Berechtigungsklasse,
  getPool, istRuntimeInstanzDaemonScope, loeseRuntimeDaemonZugang, pruefeRuntimeInstanz, type AccountRolle,
} from '@synapse/core';
import type { AuthTokenRow } from './auth.js';

const zugangJeAnfrage = new WeakMap<FastifyRequest, AuthTokenRow>();

export function accountZugang(row: AuthTokenRow | null | undefined): AccountZugang | null {
  if (!row?.account_id || !row.account_rolle) return null;
  return { accountId: row.account_id, rolle: row.account_rolle };
}

export function speichereAccountPrincipal(request: FastifyRequest, row: AuthTokenRow): void {
  zugangJeAnfrage.set(request, row);
}

export function accountPrincipal(request: FastifyRequest): AuthTokenRow | undefined {
  return zugangJeAnfrage.get(request);
}

export function istInteraktiveSitzung(row: AuthTokenRow): boolean {
  return row.kind === 'session' && row.scope === null && row.client_id === null;
}

export function istInteraktiverInstanzAdmin(row: AuthTokenRow): boolean {
  return row.account_rolle === 'instanz_admin' && istInteraktiveSitzung(row);
}

export const RUNTIME_INSTANZEN_PFAD = '/api/anbindungen/container-instanzen';

const RUNTIME_INSTANZ_DAEMON_ROUTEN = new Set([
  'GET /api/daemon/projekte', 'POST /api/daemon/heartbeat', 'GET /api/daemon/specialist/jobs',
  'POST /api/daemon/specialist/abschluss', 'POST /api/daemon/specialist/daten',
]);

export function runtimeInstanzDaemonRoutePasst(method:string,route:string): boolean {
  return RUNTIME_INSTANZ_DAEMON_ROUTEN.has(method+' '+route);
}

/** Der Wrapper verwendet den Host-Bearer plus den eigenen Agentenausweis.
 * Für eine geteilte Runtime wird dabei das Konto des belegten Laufs verwendet.
 */
export async function pruefeRuntimeInstanzBearer(request:FastifyRequest,row:AuthTokenRow): Promise<AuthTokenRow|null> {
  if (!istRuntimeInstanzDaemonScope(row.scope)) return row;
  if (row.kind!=='service') return null;
  if (runtimeInstanzDaemonRoutePasst(request.method,request.routeOptions.url ?? '')) return row;
  if (!/^\/api\/projects\/[^/]+\/specialists\/[^/]+\//.test(request.routeOptions.url ?? '')) return null;
  const {name,specName,agent}=(request.params ?? {}) as {name?:string;specName?:string;agent?:string};
  const kennung=request.headers['x-synapse-agent-token'];
  if (!name || !(specName ?? agent) || typeof kennung!=='string') return null;
  const gebunden=(await loeseRuntimeDaemonZugang(row.token_hash,row.scope))?.instanz;
  if (!gebunden) return null;
  const ziel=(await getPool().query<{account_id:string;account_rolle:AccountRolle;cli:string}>(
    `SELECT i.account_id,a.rolle AS account_rolle,z.cli
      FROM agent_identitaeten i JOIN auth_accounts a ON a.id=i.account_id AND NOT a.gesperrt
      JOIN agent_identitaet_tokens t ON t.identity_id=i.id AND t.token_offen=$3 AND t.widerrufen_am IS NULL
      JOIN LATERAL (SELECT j.id,j.status FROM specialist_jobs j
        WHERE j.target_identity_id=i.id AND j.project=i.project AND j.action='spawn' AND j.status IN ('running','done')
        ORDER BY j.created_at DESC,j.id DESC LIMIT 1) j ON true
      JOIN runtime_instanz_spezialistenjobs z ON z.job_id=j.id AND z.konto_id=i.account_id
      WHERE i.project=$1 AND i.agent_id=$2 AND i.status='aktiv' AND (t.gueltig_bis IS NULL OR t.gueltig_bis>NOW())
        AND z.instanz_id=$4 AND z.generation=$5 AND z.claim_token_hash=$6`,
    [name,specName ?? agent,kennung,gebunden.id,gebunden.generation,row.token_hash])).rows[0];
  if (!ziel || !await pruefeRuntimeInstanz(ziel.account_id,'nutzen',{...gebunden,cli:ziel.cli})) return null;
  return {...row,account_id:ziel.account_id,account_rolle:ziel.account_rolle};
}

export function kontoDarfKlasse(row: AuthTokenRow, klasse: Berechtigungsklasse | undefined): boolean {
  if (!accountZugang(row) || !klasse) return false;
  return klasse !== 'instanz' || istInteraktiverInstanzAdmin(row);
}

const BOOTSTRAP = new Set([
  'GET /health', 'GET /api', 'GET /api/embedding-nodes/reference',
  'GET /.well-known/oauth-authorization-server', 'GET /.well-known/oauth-protected-resource',
  'GET /authorize', 'POST /authorize', 'POST /token',
  'GET /api/auth/status', 'POST /api/auth/totp/setup', 'POST /api/auth/totp/confirm',
  'POST /api/auth/lan-beleg',
  'POST /api/auth/verify', 'POST /api/auth/service-token', 'POST /api/auth/logout',
]);

export function istAccountBootstrap(request: FastifyRequest, pathname: string): boolean {
  const { method, routeOptions } = request;
  if (BOOTSTRAP.has(method + ' ' + pathname)) return true;
  if (method !== 'GET' && method !== 'HEAD') return false;
  // Das Server-Plug-in bedient die öffentliche Web-UI über die registrierte Wildcard.
  return (routeOptions.url === '/' && pathname === '/') ||
    (routeOptions.url === '/*' && !pathname.startsWith('/api') &&
     !pathname.startsWith('/mcp') && !pathname.startsWith('/.well-known') && !pathname.startsWith('/authorize'));
}

// Nur bekannt kontogebundene Verträge freigeben. Die Fachprüfung je Objekt kommt
// an die Werkzeuge und Routen, bevor P31 weitere Funktionen für Konten öffnet.
const HTTP_KLASSEN = new Map<string, Berechtigungsklasse>([
  ['GET /api/auth/sessions', 'account'],
  [`GET ${RUNTIME_INSTANZEN_PFAD}`, 'account'],
  [`POST ${RUNTIME_INSTANZEN_PFAD}/knoten/:knoten`, 'account'],
  [`POST ${RUNTIME_INSTANZEN_PFAD}/knoten/:knoten/bereitstellen`, 'account'],
  [`POST ${RUNTIME_INSTANZEN_PFAD}/:id/aktionen`, 'account'],
  [`POST ${RUNTIME_INSTANZEN_PFAD}/:id/daemon/:runtime`, 'account'],
  [`POST ${RUNTIME_INSTANZEN_PFAD}/:id/start`, 'account'],
  [`POST ${RUNTIME_INSTANZEN_PFAD}/:id/share-uebergabe`, 'account'],
  [`GET ${RUNTIME_INSTANZEN_PFAD}/:id/freigaben`, 'account'],
  [`PUT ${RUNTIME_INSTANZEN_PFAD}/:id/freigaben/:konto`, 'account'],
  [`DELETE ${RUNTIME_INSTANZEN_PFAD}/:id/freigaben/:konto`, 'account'],
  ['GET /api/auth/lan-adressen', 'account'],
  ['DELETE /api/auth/sessions/:id', 'account'],
  ['GET /api/embedding-nodes/reference', 'gemeinsam'],
  ['POST /api/daemon/cli-sitzungen', 'account'],
  ['POST /api/daemon/cli-sitzungen/binden', 'account'],
  ['POST /api/daemon/cli-verlauf', 'account'],
  ['GET /api/daemon/desktop-cli/angebote', 'account'],
  ['POST /api/daemon/desktop-cli/entscheidung', 'account'],
  ['POST /', 'account'],
  ['POST /mcp', 'account'],
  ['POST /mcp/messages', 'account'],
  ['GET /mcp/sse', 'account'],
]);

export function accountRouteErlaubt(request: FastifyRequest, row: AuthTokenRow): boolean {
  if (!accountsErzwungen()) return true;
  if (istRuntimeInstanzDaemonScope(row.scope) && (
    runtimeInstanzDaemonRoutePasst(request.method,request.routeOptions.url ?? '') ||
    /^\/api\/projects\/[^/]+\/specialists\/[^/]+\//.test(request.routeOptions.url ?? '')
  )) return kontoDarfKlasse(row,'account');
  return kontoDarfKlasse(row, HTTP_KLASSEN.get(request.method + ' ' + request.routeOptions.url));
}

const MCP_KLASSEN = new Map<string, Berechtigungsklasse>([
  ['chat:anmelden', 'account'],
  ['chat:identitaet', 'account'],
  ['admin:codex_desktop_modell_aktivieren', 'account'],
]);

export async function accountMcpErlaubt(request: FastifyRequest, method: unknown, params: unknown): Promise<boolean> {
  if (!accountsErzwungen()) return true;
  const row = accountPrincipal(request);
  const zugang = accountZugang(row);
  if (!row || !zugang) return false;
  if (method === 'initialize' || method === 'notifications/initialized' || method === 'tools/list' || method === 'ping') return true;
  if (method !== 'tools/call' || !params || typeof params !== 'object') return false;
  const { name, arguments: args } = params as { name?: unknown; arguments?: { action?: unknown; agent_kennung?: unknown; token?: unknown } };
  if (typeof name !== 'string' || typeof args?.action !== 'string' ||
      !kontoDarfKlasse(row, MCP_KLASSEN.get(name + ':' + args.action))) return false;
  const header = request.headers['x-synapse-agent-token'];
  const ausweis = args.agent_kennung ?? args.token ?? header;
  if (typeof ausweis !== 'string' || !ausweis ||
      (Object.hasOwn(args, 'agent_kennung') && args.agent_kennung !== ausweis) ||
      (Object.hasOwn(args, 'token') && args.token !== ausweis) ||
      (header !== undefined && header !== ausweis)) return false;
  return mitAccountZugang(zugang, () => ausweisPasstZumAccount(ausweis));
}
