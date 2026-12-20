/**
 * Synapse API - Globaler Auth-Hook (AUTH-4, PLAN-002)
 *
 * Ein einziger Fastify onRequest-Hook gated /api/* UND /mcp/* gegen einen
 * gueltigen Bearer-Access-Token (validateToken aus services/auth.ts, prueft PG).
 *
 * WICHTIG (Selbst-Aussperr-Schutz):
 *  - SYNAPSE_AUTH_DISABLED=1 -> Hook komplett aus (Generalschluessel/Bootstrap).
 *  - Allowlist laesst Bootstrap-Wege offen: OAuth-Flow (/.well-known, /authorize,
 *    /token, /register), Web-UI-Auth (/api/auth/*), /health, /api-Info, statische
 *    Web-UI-Assets + SPA-Fallback. So bleibt der Weg zum ERSTEN Token immer offen.
 *
 * SSE-Sonderbehandlung:
 *  - GET /api/projects/:name/events ist ein EventSource-Stream. Browser-EventSource
 *    KANN KEINEN Authorization-Header setzen. Diese Route wird daher NICHT ueber den
 *    Bearer-Zwang gegated, sondern via kurzlebigem ?sse_token=<token> ODER
 *    httpOnly-Session-Cookie (synapse_session) authentifiziert. Ungueltig -> 401.
 *
 * MCP-Spec: 401 auf /mcp/* MUSS den Header
 *   WWW-Authenticate: Bearer resource_metadata="<baseUrl>/.well-known/oauth-protected-resource"
 * setzen, sonst findet claude.ai den AuthServer nicht.
 */

import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { validateToken, type AuthTokenRow } from '../services/auth.js';
import { merkeTrayLanAnfrage } from '../services/tray-lan-routes.js';
import { accountPrincipal, accountRouteErlaubt, accountZugang, istAccountBootstrap, speichereAccountPrincipal, pruefeRuntimeInstanzBearer } from '../services/account-autorisation.js';
import { DAEMON_HOSTBINDUNG_PFAD, daemonHostFuerToken, istPcDaemonScope } from '../services/daemon-host-auth.js';
import { merkeAuthScope, registriereAuthScopeBeobachtung } from './auth-scope-beobachtung.js';
import { mainScopePasst, agentScopeAusweisPasst, merkeMcpUserAnfrage, loggeMcpHttpFehler } from '../services/agent-runtime/main-tool-profile.js';
import { accountsErzwungen, ausweisPasstZumAccount, istOeffentlicherAnsichtPfad, logToolCall, mitAccountZugang } from '@synapse/core';

/**
 * Ermittelt die externe Basis-URL (HTTPS hinter Reverse-Proxy beachten) —
 * identisch zur Logik in routes/oauth.ts / routes/mcp.ts, damit resource_metadata
 * exakt zur Discovery-URL passt.
 */
function getBaseUrl(request: FastifyRequest): string {
  const forwardedProto = request.headers['x-forwarded-proto'];
  if (forwardedProto) {
    const protocol = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
    return `${protocol}://${request.hostname}`;
  }
  // Fallback: HTTPS annehmen wenn ein bekannter externer Host, sonst request-Protokoll.
  const proto = request.protocol || 'https';
  return `${proto}://${request.hostname}`;
}

/** Liest den Bearer-Token aus dem Authorization-Header (oder null). */
function extractBearer(request: FastifyRequest): string | null {
  const auth = request.headers['authorization'];
  if (!auth || typeof auth !== 'string') return null;
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return m ? m[1].trim() : null;
}

/** Sehr simpler Cookie-Parser (nur fuer synapse_session noetig). */
function getCookie(request: FastifyRequest, key: string): string | null {
  const raw = request.headers['cookie'];
  if (!raw || typeof raw !== 'string') return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === key) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

/**
 * Pfad ist Teil der Allowlist (KEIN Auth noetig)?
 * Bekommt den reinen Pfad (ohne Query-String).
 */
function isAllowlisted(method: string, pathname: string): boolean {
  // Health-Check
  if (pathname === '/health') return true;

  // API-Info (exakt /api) — die Unterrouten /api/* sind gegated.
  if (pathname === '/api') return true;

  // Web-UI-Auth-Endpunkte (AUTH-5) — MUESSEN offen sein (Weg zum ersten Token).
  if (pathname === '/api/auth' || pathname.startsWith('/api/auth/')) return true;

  // GPU-3 Bootstrap: Modellvertrag und offizielle Downloadlinks sind oeffentliche
  // Metadaten. Der Tray muss sie vor dem ersten lokalen GPU-/Token-Setup anzeigen.
  if (method === 'GET' && pathname === '/api/embedding-nodes/reference') return true;

  // P13-T33/A15: EINZIGE Capability-Ausnahme fuer Ansicht-Links. Exakt GET
  // /api/assets/ansicht/<43 Zeichen base64url>; der Token selbst ist die Berechtigung
  // (PG-Digest, Timer, Widerruf). Kein HEAD, keine weiteren Segmente, alles andere
  // unter /api/assets/* bleibt Bearer-pflichtig.
  if (istOeffentlicherAnsichtPfad(method, pathname)) return true;

  // OAuth-Flow (AUTH-3) — Discovery + Authorize + Token + Dynamic Client Registration.
  if (pathname.startsWith('/.well-known/')) return true;
  if (pathname === '/authorize' || pathname.startsWith('/authorize')) return true;
  if (pathname === '/token') return true;
  if (pathname === '/register') return true;

  // Statische Web-UI-Assets + SPA-Fallback:
  // jede GET-Route die NICHT /api, /mcp oder /.well-known ist -> Web-UI.
  if (
    method === 'GET' &&
    !pathname.startsWith('/api') &&
    !pathname.startsWith('/mcp') &&
    !pathname.startsWith('/.well-known')
  ) {
    return true;
  }

  return false;
}

/** Ist das die SSE-EventSource-Route (Cookie/Query statt Bearer)? */
function isSseRoute(method: string, pathname: string): boolean {
  if (method !== 'GET') return false;
  // Projekt-Events sowie interaktive Runtime-Terminals nutzen EventSource. Beide
  // werden ueber das httpOnly-Session-Cookie oder einen kurzlebigen SSE-Token
  // authentifiziert; Chat-POST-Streams tragen normal den Bearer-Header.
  return /^\/api\/projects\/[^/]+\/events\/?$/.test(pathname)
    || /^\/api\/main-agent\/editor\/ereignisse\/?$/.test(pathname)
    || /^\/api\/agent-runtimes\/[^/]+\/terminal\/sessions\/[^/]+\/events\/?$/.test(pathname);
}

/** Pfad faellt unter den Bearer-Zwang (/api/* , /mcp/* oder MCP-Root POST /)? */
function requiresBearer(method: string, pathname: string): boolean {
  if (pathname.startsWith('/api') || pathname.startsWith('/mcp')) return true;
  // MCP "Streamable HTTP"-Transport laeuft auf POST / (Root). GET / (Web-UI) und
  // OPTIONS / (CORS-Preflight) bleiben offen; alle Mutationen auf / werden gegated.
  if (pathname === '/' && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') return true;
  return false;
}

// P22-T16: oeffentlicher Auth-Pfad: feste kleine Zaehler statt INSERT je Anfrage.
// Hoechstens ein laufender INSERT und eine Aggregatzeile je Minute/Prozess.
// Pfade/Gruende werden auf endliche Kategorien reduziert; keine IPs/Headers/Token.
const AUTH_AUDIT_INTERVALL_MS = 60_000;
const authAblehnungen = new Map<string, { path: string; grund: string; count: number }>();
let authErsteZeit: string | null = null, authLetzteZeit: string | null = null;
let authAuditTimer: ReturnType<typeof setTimeout> | undefined;
let authAuditLauf: Promise<void> | undefined;
let authAuditZuletzt = 0, authHookInstanzen = 0;
function planeAuthAudit(): void {
  if (authAuditTimer || authAuditLauf || !authAblehnungen.size) return;
  authAuditTimer = setTimeout(() => {
    authAuditTimer = undefined;
    void schreibeAuthAudit();
  }, Math.max(AUTH_AUDIT_INTERVALL_MS, authAuditZuletzt + AUTH_AUDIT_INTERVALL_MS - Date.now()));
  authAuditTimer.unref();
}
function merkeAuthAblehnung(pathname: string, message: string): string {
  const path = pathname === '/' ? '/' : pathname === '/mcp/messages' ? '/mcp/messages' : '/mcp/*';
  const grund = message === 'Bearer-Token fehlt' ? 'bearer_fehlt'
    : message === 'Token ungueltig oder abgelaufen' ? 'bearer_ungueltig'
    : message === 'Token-Typ nicht fuer API/MCP zugelassen' ? 'bearer_typ'
    : message === 'Hauptagenten-Ausweis passt nicht zu MCP-Session und Werkzeugprofil' ? 'bearer_scope'
    : message === 'Agenten-Bearer passt nicht zum Ausweis' ? 'ausweis_passt_nicht'
    : 'unauthorized';
  const key = path + ':' + grund;
  const gruppe = authAblehnungen.get(key) ?? { path, grund, count: 0 };
  gruppe.count = Math.min(Number.MAX_SAFE_INTEGER, gruppe.count + 1);
  authAblehnungen.set(key, gruppe);
  authLetzteZeit = new Date().toISOString();
  authErsteZeit ??= authLetzteZeit;
  planeAuthAudit();
  return grund;
}
async function schreibeAuthAudit(): Promise<void> {
  if (authAuditLauf) return authAuditLauf;
  if (!authAblehnungen.size) return;
  if (authAuditZuletzt && Date.now() - authAuditZuletzt < AUTH_AUDIT_INTERVALL_MS) {
    planeAuthAudit(); return;
  }
  const gruppen = [...authAblehnungen.values()];
  const result = JSON.stringify({ success: false, error: 'unauthorized',
    count: gruppen.reduce((n, g) => n + g.count, 0), gruppen,
    first_at: authErsteZeit, last_at: authLetzteZeit, intervall_ms: AUTH_AUDIT_INTERVALL_MS });
  authAblehnungen.clear(); authErsteZeit = null; authLetzteZeit = null;
  authAuditZuletzt = Date.now();
  authAuditLauf = logToolCall({ source: 'cloud', tool: 'mcp', action: 'auth',
    ok: false, error: 'unauthorized', result });
  try { await authAuditLauf; }
  finally { authAuditLauf = undefined; planeAuthAudit(); }
}

function send401(
  reply: FastifyReply,
  request: FastifyRequest,
  pathname: string,
  message: string,
): FastifyReply {
  // MCP-Spec-PFLICHT: /mcp/* braucht WWW-Authenticate mit resource_metadata,
  // sonst findet claude.ai den AuthServer nicht.
  if (pathname.startsWith('/mcp') || pathname === '/') {
    const grund = merkeAuthAblehnung(pathname, message);
    loggeMcpHttpFehler(request, 401, grund, 'unauthorized');
    const baseUrl = getBaseUrl(request);
    reply.header(
      'WWW-Authenticate',
      `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource", scope="mcp:tools"`,
    );
  } else {
    reply.header('WWW-Authenticate', 'Bearer');
  }
  return reply.code(401).send({
    success: false,
    error: { code: 'unauthorized', message },
  });
}

function sendDaemonHost403(reply: FastifyReply) {
  return reply.code(403).send({ success: false, error: {
    code: 'daemon_host_nicht_gebunden', message: 'Der Daemon-Zugang muss zuerst mit TOTP an einen Rechner gebunden werden.',
  } });
}

/**
 * Registriert den globalen Bearer-Auth-Hook. MUSS frueh in createServer
 * registriert werden (vor den Routen-Handlern wirkt onRequest ohnehin global).
 */
async function bindeAccount(request: FastifyRequest, row: AuthTokenRow): Promise<boolean> {
  if (!accountsErzwungen()) return true;
  const zugang = accountZugang(row);
  if (!zugang || !accountRouteErlaubt(request, row)) return false;
  const ausweis = request.headers['x-synapse-agent-token'];
  if (ausweis !== undefined && (typeof ausweis !== 'string' || !ausweis ||
      !(await mitAccountZugang(zugang, () => ausweisPasstZumAccount(ausweis))))) return false;
  speichereAccountPrincipal(request, row);
  return true;
}

function accountAblehnung(reply: FastifyReply) {
  return reply.code(403).send({ success: false, error: {
    code: 'account_zugriff_verboten', message: 'Der Account ist für diesen Zugriff nicht berechtigt.',
  } });
}

export function registerAuthHook(fastify: FastifyInstance): void {
  if (accountsErzwungen() && process.env.SYNAPSE_AUTH_DISABLED === '1') {
    throw new Error('Der Kontobetrieb erfordert aktive Authentifizierung.');
  }
  registriereAuthScopeBeobachtung(fastify);
  authHookInstanzen++;
  fastify.addHook('onClose', async () => {
    if (--authHookInstanzen !== 0) return;
    if (authAuditTimer) { clearTimeout(authAuditTimer); authAuditTimer = undefined; }
    if (authAuditLauf) await authAuditLauf;
    await schreibeAuthAudit();
  });
  fastify.addHook('onRequest', async (request, reply) => {
    // ENV-Notausgang / Bootstrap-Generalschluessel.
    if (!accountsErzwungen() && process.env.SYNAPSE_AUTH_DISABLED === '1') return;

    const method = request.method.toUpperCase();
    // request.url enthaelt evtl. Query-String -> Pfad isolieren.
    const pathname = request.url.split('?')[0];

    // 1) Allowlist (kein Auth) -> durchlassen.
    if (accountsErzwungen() ? istAccountBootstrap(request, pathname) : isAllowlisted(method, pathname)) return;
    // P33: Durchleitung zu eigenen Endpunkten prueft ihr eigenes kurzlebiges Token (sep_…, routes/endpunkt-durchleitung.ts).
    // Nur exakt diese registrierte Route; jeder andere Pfad unter /api/endpunkte bleibt geschuetzt.
    if (request.routeOptions.url === '/api/endpunkte/:name/v1/*' && pathname.startsWith('/api/endpunkte/')) return;

    // 2) SSE-Sonderbehandlung: EventSource kann keinen Bearer setzen.
    //    -> ?sse_token= ODER httpOnly-Cookie synapse_session. Validiert via PG.
    if (isSseRoute(method, pathname)) {
      const q = request.query as Record<string, unknown> | undefined;
      const sseToken =
        (q && typeof q.sse_token === 'string' ? q.sse_token : null) ||
        getCookie(request, 'synapse_session');
      if (!sseToken) {
        return send401(reply, request, pathname, 'SSE: sse_token oder Session-Cookie erforderlich');
      }
      const geprueft = await validateToken(sseToken);
      const row = geprueft ? await pruefeRuntimeInstanzBearer(request,geprueft) : null;
      if (row) {
        merkeAuthScope(request, row);
        if (istPcDaemonScope(row.scope) && !(await daemonHostFuerToken(row.token_hash))) return sendDaemonHost403(reply);
      }
      if (row && !mainScopePasst(row.scope, method, pathname, request.headers as Record<string, unknown>)) {
        return send401(reply, request, pathname, 'Hauptagenten-Ausweis ist kein User-SSE-Zugang');
      }
      if (!row || (row.kind !== 'access' && row.kind !== 'session' && row.kind !== 'service')) {
        return send401(reply, request, pathname, 'SSE: ungueltiges/abgelaufenes Token');
      }
      if (!(await bindeAccount(request, row))) return accountAblehnung(reply);
      return; // SSE authentifiziert -> Handler laeuft (setzt selbst SSE-Header).
    }

    // 3) Bearer-Zwang nur fuer /api/* + /mcp/*. Alles andere ist via Allowlist
    //    schon raus; defensiv hier durchlassen wenn es kein gated-Prefix ist.
    if (!accountsErzwungen() && !requiresBearer(method, pathname)) return;

    const token = extractBearer(request);
    if (!token) {
      return send401(reply, request, pathname, 'Bearer-Token fehlt');
    }
    const geprueft = await validateToken(token);
    const row = geprueft ? await pruefeRuntimeInstanzBearer(request,geprueft) : null;
    if (!row) {
      return send401(reply, request, pathname, 'Token ungueltig oder abgelaufen');
    }
    merkeAuthScope(request, row);
    const hostbindungsBootstrap = pathname === DAEMON_HOSTBINDUNG_PFAD && (method === 'GET' || method === 'POST');
    if (istPcDaemonScope(row.scope) && !hostbindungsBootstrap && !(await daemonHostFuerToken(row.token_hash))) {
      return sendDaemonHost403(reply);
    }
    if (!mainScopePasst(row.scope, method, pathname, request.headers as Record<string, unknown>)) {
      // P22-T232: gueltiger Identitaets-Bearer, aber keine REST-Netzwerkberechtigung.
      if(method === 'GET' && /^\/api\/projects\/[^/]+\/agentennetzwerk\/?$/.test(pathname))
        return reply.code(403).send({success:false,error:{code:'forbidden',message:'Identitaets-Bearer ist fuer diese REST-Route nicht freigegeben'}});
      return send401(reply, request, pathname, 'Hauptagenten-Ausweis passt nicht zu MCP-Session und Werkzeugprofil');
    }
    // P22-T82: Bearer eines Container-Spezialisten gilt nur mit dem Ausweis genau seiner Identitaet.
    if (!(await agentScopeAusweisPasst(row.scope, request.headers as Record<string, unknown>))) {
      return send401(reply, request, pathname, 'Agenten-Bearer passt nicht zum Ausweis');
    }
    // Nur echte Zugriffstoken duerfen API/MCP nutzen — NICHT authcode/refresh.
    // /mcp/* (claude.ai/ChatGPT-Connector): strikt nur access|service.
    // /api/*  (auch Web-UI): zusaetzlich 'session' (Token aus verify_2fa_session,
    //         AUTH-5), damit das Web-UI-Dashboard nach Login /api/*-Daten laden kann
    //         (Review 865580af). authcode/refresh bleiben ueberall ausgeschlossen.
    const isApi = pathname.startsWith('/api');
    const allowedKinds = isApi
      ? row.kind === 'access' || row.kind === 'service' || row.kind === 'session'
      : row.kind === 'access' || row.kind === 'service';
    if (!allowedKinds) {
      return send401(reply, request, pathname, 'Token-Typ nicht fuer API/MCP zugelassen');
    }
    if (!(await bindeAccount(request, row))) return accountAblehnung(reply);
    merkeMcpUserAnfrage(request, row);
    if (row.kind === 'service' && istPcDaemonScope(row.scope) && !hostbindungsBootstrap) {
      merkeTrayLanAnfrage(request);
    }
  });
  fastify.addHook('onRequest', (request: FastifyRequest, _reply: FastifyReply, done: () => void) => {
    const zugang = accountZugang(accountPrincipal(request));
    if (zugang) mitAccountZugang(zugang, done);
    else done();
  });
}
