/**
 * Synapse API - Web-UI-Auth-Routen (AUTH-5, PLAN-002)
 *
 * Endpunkte fuer den eigenen Web-UI-Login-Flow (kein OAuth — das ist routes/oauth.ts
 * fuer claude.ai/ChatGPT). Alle Routen liegen unter /api/auth/* und sind im
 * globalen Auth-Hook (middleware/auth-hook.ts) allowlisted (Bootstrap).
 * Session-Liste und Widerruf prüfen den User-Bearer deshalb am jeweiligen Endpunkt.
 *
 * ENDPUNKTE:
 *   GET    /api/auth/status            -> { totpConfigured, authenticated }
 *   POST   /api/auth/totp/setup        -> { otpauthUri, qrDataUrl }  (nur vor Bestätigung)
 *   POST   /api/auth/totp/confirm      { code } -> 200/400
 *   POST   /api/auth/verify            { code } = verify_2fa_session -> { token, expiresAt } + Set-Cookie
 *   POST   /api/auth/logout            -> revoke aktuellen Token + Cookie loeschen
 *   GET    /api/auth/sessions          -> listTokens() (nur Metadaten, KEIN token_hash-Klartext-Abgleich)
 *   DELETE /api/auth/sessions/:id      -> revoke per opaquer id (= token_hash)
 *
 * SESSION-COOKIE (fuer SSE, siehe AUTH-4):
 *   verify_2fa_session setzt den Session-Token ZUSAETZLICH als httpOnly-Cookie
 *   'synapse_session' (SameSite=Lax, Path=/, Max-Age=86400, Secure wenn https),
 *   damit der Browser-EventSource (Dashboard) den SSE-Stream same-origin ohne
 *   ?sse_token erreicht. logout loescht das Cookie (Max-Age=0).
 */

import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getPool, istGueltigerHost, BESTANDS_ACCOUNT_ID, accountsErzwungen } from '@synapse/core';
import { validateNodeId } from '../services/embedding-nodes.js';
import { registriereTrayLanRouten } from '../services/tray-lan-routes.js';
import {
  isTotpConfirmed,
  buildOtpauthUri,
  generateQrDataUrl,
  confirmTotp,
  verifyTotp,
  findeTotpAccount,
  issueSessionToken,
  issueServiceToken,
  validateToken,
  revokeToken,
  listTokens,
  getTokenRow,
  SESSION_TTL_MS,
  SERVICE_TOKEN_TTL_MS,
  type AuthTokenRow,
} from '../services/auth.js';
import { daemonHostFuerToken, istPcDaemonScope } from '../services/daemon-host-auth.js';
import { merkeAuthAusgabe, merkeAuthScope } from '../middleware/auth-scope-beobachtung.js';

const SESSION_COOKIE = 'synapse_session';
const sitzungsAccounts = new WeakMap<FastifyRequest, string>();

/** Liest den Bearer-Token aus dem Authorization-Header (oder null). */
function extractBearer(request: FastifyRequest): string | null {
  const auth = request.headers['authorization'];
  if (!auth || typeof auth !== 'string') return null;
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return m ? m[1].trim() : null;
}

/** Simpler Cookie-Parser (identisch zur Logik im Auth-Hook). */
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

/** Aktueller Token aus Bearer-Header ODER Session-Cookie (Bearer hat Vorrang). */
function currentToken(request: FastifyRequest): string | null {
  return extractBearer(request) || getCookie(request, SESSION_COOKIE);
}

/** Laeuft der Request ueber eine sichere (https) Verbindung? -> Secure-Cookie-Flag. */
function isSecureRequest(request: FastifyRequest): boolean {
  const fwd = request.headers['x-forwarded-proto'];
  const proto = Array.isArray(fwd) ? fwd[0] : fwd;
  if (proto) return proto.split(',')[0].trim().toLowerCase() === 'https';
  return request.protocol === 'https';
}

/** Setzt das httpOnly-Session-Cookie (Max-Age in Sekunden). */
function setSessionCookie(reply: FastifyReply, request: FastifyRequest, token: string, maxAgeSec: number): void {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isSecureRequest(request)) parts.push('Secure');
  reply.header('Set-Cookie', parts.join('; '));
}

/** Loescht das Session-Cookie (Max-Age=0). */
function clearSessionCookie(reply: FastifyReply, request: FastifyRequest): void {
  const parts = [
    `${SESSION_COOKIE}=`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0',
  ];
  if (isSecureRequest(request)) parts.push('Secure');
  reply.header('Set-Cookie', parts.join('; '));
}

/** Eine auth_tokens-Zeile auf ein nach aussen sicheres Metadaten-Objekt mappen. */
function toSessionMeta(row: AuthTokenRow): Record<string, unknown> {
  return {
    // Opaque, stabile id fuer DELETE /sessions/:id — der token_hash ist der
    // Primaerschluessel in auth_tokens und gibt KEIN Klartext-Token preis.
    id: row.token_hash,
    kind: row.kind,
    label: row.label,
    clientId: row.client_id,
    scope: row.scope,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
  };
}

/** Session-Verwaltung ist dem TOTP-Login der Web-UI vorbehalten. */
async function requireUserSession(request: FastifyRequest, reply: FastifyReply) {
  const bearer = extractBearer(request);
  const session = bearer ? await validateToken(bearer) : null;
  if (!session) {
    return reply.header('WWW-Authenticate', 'Bearer').code(401).send({
      success: false,
      error: { code: 'unauthorized', message: 'Gültige User-Session als Bearer-Token erforderlich.' },
    });
  }
  merkeAuthScope(request, session);
  if (accountsErzwungen() && !session.account_id) {
    return reply.code(403).send({ success: false, error: { code: 'account_fehlt', message: 'Account-Bindung erforderlich.' } });
  }
  if (session.kind !== 'session' || session.scope !== null || session.client_id !== null) {
    return reply.code(403).send({
      success: false,
      error: { code: 'forbidden', message: 'Session-Verwaltung ist nur für User-Sessions erlaubt.' },
    });
  }
  sitzungsAccounts.set(request, session.account_id ?? BESTANDS_ACCOUNT_ID);
}

export async function authRoutes(fastify: FastifyInstance): Promise<void> {
  registriereTrayLanRouten(fastify, extractBearer);
  /**
   * GET /api/auth/status
   * Liefert ob TOTP konfiguriert (confirmed) ist und ob der aktuelle Request
   * (Bearer ODER Session-Cookie) ein gueltiges Token traegt.
   */
  fastify.get('/api/auth/status', async (request, reply) => {
    const totpConfigured = await isTotpConfirmed();

    let authenticated = false;
    const token = currentToken(request);
    if (token) {
      const row = await validateToken(token);
      if (row) {
        merkeAuthScope(request, row);
        authenticated = (row.kind === 'access' || row.kind === 'session' || row.kind === 'service')
          && (!istPcDaemonScope(row.scope) || !!(await daemonHostFuerToken(row.token_hash)));
      }
    }

    return reply.send({ success: true, totpConfigured, authenticated });
  });

  /**
   * POST /api/auth/totp/setup
   * Liefert otpauth-URI + QR-Data-URL fuer die Authenticator-App.
   * Nur vor der Bestätigung erreichbar. Danach bleibt das Secret geschützt.
   */
  fastify.post('/api/auth/totp/setup', async (request, reply) => {
    const confirmed = await isTotpConfirmed();
    if (confirmed) {
      return reply.code(403).send({
        success: false,
        error: { code: 'forbidden', message: 'TOTP ist bereits eingerichtet.' },
      });
    }

    const otpauthUri = await buildOtpauthUri('Synapse', 'Synapse');
    const qrDataUrl = await generateQrDataUrl(otpauthUri);
    return reply.send({ success: true, otpauthUri, qrDataUrl });
  });

  /**
   * POST /api/auth/totp/confirm { code }
   * Bestaetigt das TOTP-Setup mit dem ersten gueltigen Code (setzt confirmed_at).
   */
  fastify.post<{ Body: { code?: string } }>('/api/auth/totp/confirm', async (request, reply) => {
    const code = (request.body?.code ?? '').toString().trim();
    if (!code) {
      return reply.code(400).send({
        success: false,
        error: { code: 'invalid_request', message: 'code fehlt' },
      });
    }
    const ok = await confirmTotp(code, request.socket.remoteAddress ?? 'unbekannt');
    if (!ok) {
      return reply.code(400).send({
        success: false,
        error: { code: 'invalid_code', message: 'TOTP-Code ungueltig' },
      });
    }
    return reply.send({ success: true, confirmed: true });
  });

  /**
   * POST /api/auth/verify { code }   (= verify_2fa_session)
   * Verifiziert den TOTP-Code und stellt bei Erfolg ein 24h-Session-Token aus.
   * Rueckgabe: { token, expiresAt }. ZUSAETZLICH wird der Token als httpOnly-
   * Cookie 'synapse_session' gesetzt, damit der Browser-EventSource den SSE-
   * Stream same-origin (ohne ?sse_token) erreicht (siehe AUTH-4).
   */
  fastify.post<{ Body: { code?: string; konto?: string } }>('/api/auth/verify', async (request, reply) => {
    const code = (request.body?.code ?? '').toString().trim();
    if (!code) {
      return reply.code(400).send({
        success: false,
        error: { code: 'invalid_request', message: 'code fehlt' },
      });
    }

    const accountId = await findeTotpAccount(request.body?.konto);
    if (!accountId || !(await verifyTotp(code, request.socket.remoteAddress ?? 'unbekannt', 'session', accountId))) {
      return reply.code(401).send({
        success: false,
        error: { code: 'invalid_code', message: 'TOTP-Code ungueltig' },
      });
    }

    const issued = await issueSessionToken(null, SESSION_TTL_MS, accountId);
    setSessionCookie(reply, request, issued.token, Math.floor(SESSION_TTL_MS / 1000));

    return reply.send({
      success: true,
      token: issued.token,
      expiresAt: issued.expiresAt,
    });
  });

  /**
   * POST /api/auth/service-token  (TRAY-3)
   *
   * Stellt ein LANGLEBIGES Token (6 Monate) fuer einen dauerhaft laufenden
   * Prozess aus — FileWatcher-Daemon, Tray. Gate ist derselbe TOTP-Code wie bei
   * /api/auth/verify: einmal am Handy abgelesen, danach laeuft der Dienst durch.
   *
   * UNTERSCHIEDE zu /api/auth/verify:
   *   - 6 Monate statt 24h (SERVICE_TOKEN_TTL_MS)
   *   - KEIN Session-Cookie — ein Daemon ist kein Browser
   *   - scope 'daemon' bzw. 'daemon:<label>' zur Kennzeichnung
   *
   * Neue Daemon-Zugänge werden mit TOTP ausgestellt. Mit hostname wird
   * der Rechner bei der Ausstellung gebunden. Ein gebundener Daemon kann
   * weiterhin Zugänge für GPU-Knoten und Wrapper ausstellen.
   */
  fastify.post<{ Body: { code?: string; konto?: string; label?: string; node_id?: string; wrapper_agent?: string; hostname?: string } }>(
    '/api/auth/service-token',
    async (request, reply) => {
      const code = (request.body?.code ?? '').toString().trim();

      // Bestehende GPU- und Wrapper-Ausstellung bleibt für gebundene Daemons erreichbar.
      let ausweisScope: string | null = null;
      let accountId: string | undefined;
      if (!code) {
        const bearer = extractBearer(request);
        const row = bearer ? await validateToken(bearer) : null;
        if (row) {
          merkeAuthScope(request, row);
          accountId = row.account_id ?? undefined;
        }
        if (row && istPcDaemonScope(row.scope)) {
          if (row.kind !== 'service' || !(await daemonHostFuerToken(row.token_hash))) {
            return reply.code(403).send({ success: false, error: {
              code: 'daemon_host_nicht_gebunden', message: 'Der Daemon-Zugang braucht zuerst eine TOTP-Hostbindung.',
            } });
          }
          ausweisScope = row.scope;
        } else if (row?.kind === 'service' && row.scope?.startsWith('wrapper:')) {
          ausweisScope = row.scope;
        }
        if (!ausweisScope) {
          return reply.code(400).send({
            success: false,
            error: {
              code: 'invalid_request',
              message:
                'Weder ein TOTP-Code noch ein gueltiges Daemon-Token vorhanden. ' +
                'Entweder code mitschicken oder mit dem bestehenden Service-Token als Bearer aufrufen.',
            },
          });
        }
      }

      if (code) {
        const loginAccount = await findeTotpAccount(request.body?.konto);
        // Bestehende Host-Schlüssel dürfen noch nicht für fremde Accounts ausgestellt werden.
        if (loginAccount !== BESTANDS_ACCOUNT_ID ||
            !(await verifyTotp(code, request.socket.remoteAddress ?? 'unbekannt', 'service_token', loginAccount))) {
          return reply.code(401).send({
            success: false,
            error: { code: 'invalid_code', message: 'TOTP-Code ungueltig' },
          });
        }
      }

      // Label nur als Erkennungshilfe — auf harmlose Zeichen begrenzen, damit
      // die Session-Liste lesbar bleibt.
      const rawLabel = (request.body?.label ?? '').toString().trim();
      const label = rawLabel.replace(/[^\w.-]/g, '').slice(0, 40);
      const rawNodeId = (request.body?.node_id ?? '').toString().trim();
      if (rawNodeId && !validateNodeId(rawNodeId)) {
        return reply.code(400).send({
          success: false,
          error: { code: 'invalid_node_id', message: 'node_id ist ungueltig' },
        });
      }
      // Eigener Service-Scope für Wrapper und Compute-Knoten.
      const rawWrapper = (request.body?.wrapper_agent ?? '').toString().trim();
      const wrapperAgent = rawWrapper.replace(/[^\w.-]/g, '').slice(0, 60);
      if (rawWrapper && !wrapperAgent) {
        return reply.code(400).send({
          success: false,
          error: {
            code: 'invalid_wrapper_agent',
            message: 'wrapper_agent enthaelt keine verwertbaren Zeichen',
          },
        });
      }

      const scope = wrapperAgent
        ? `wrapper:${wrapperAgent}`
        : rawNodeId
          ? `compute-node:${rawNodeId}`
          : (label ? `daemon:${label}` : 'daemon');

      // GRENZE, bewusst gezogen (analog zur compute-node-Regel oben): ein
      // Wrapper-Token erneuert sich selbst und sonst nichts. Duerfte es beliebige
      // Scopes ausstellen, waere jedes Wrapper-Token ein Generalschluessel fuer
      // fremde Identitaeten — und der eigene Scope waere seinen Zweck los.
      if (ausweisScope && ausweisScope.startsWith('wrapper:') && scope !== ausweisScope) {
        return reply.code(403).send({
          success: false,
          error: {
            code: 'scope_forbidden',
            message: `Ein Token mit Scope "${ausweisScope}" darf nur denselben Scope erneuern, nicht "${scope}" ausstellen. Mit TOTP-Code aufrufen.`,
          },
        });
      }

      const hostname = request.body?.hostname;
      if (!code && istPcDaemonScope(scope)) {
        return reply.code(403).send({ success: false, error: { code: 'totp_erforderlich', message: 'Neue Daemon-Zugänge erfordern TOTP.' } });
      }
      if (hostname !== undefined && (!code || !istPcDaemonScope(scope) || !istGueltigerHost(hostname))) {
        return reply.code(400).send({ success: false, error: { code: 'host_ungueltig', message: 'Ein gültiger hostname ist nur bei TOTP-Ausstellung eines Daemon-Zugangs erlaubt.' } });
      }
      const issued = await issueServiceToken(scope, label || rawNodeId || null, SERVICE_TOKEN_TTL_MS, hostname,
        code ? BESTANDS_ACCOUNT_ID : accountId);
      merkeAuthAusgabe(request, scope);

      return reply.send({
        success: true,
        token: issued.token,
        expiresAt: issued.expiresAt,
        scope,
        hint:
          'Als synapse_api_token in ~/.synapse/file-watcher/config.json eintragen ' +
          '(oder als SYNAPSE_API_TOKEN in die Umgebung). Widerruf: ' +
          'Mit einer User-Session über die Session-Verwaltung widerrufen oder den eigenen Bearer per POST /api/auth/logout widerrufen.',
      });
    }
  );

  /**
   * POST /api/auth/logout
   * Revoked das aktuelle Token (aus Bearer ODER Session-Cookie) und loescht
   * das Session-Cookie. Idempotent — auch ohne gueltiges Token 200.
   */
  fastify.post('/api/auth/logout', async (request, reply) => {
    const token = currentToken(request);
    if (token) {
      const row = await getTokenRow(token);
      if (row) merkeAuthScope(request, row);
      await revokeToken(token);
    }
    clearSessionCookie(reply, request);
    return reply.send({ success: true });
  });

  /**
   * GET /api/auth/sessions
   * Listet aktive Tokens als Metadaten (KEIN Klartext-Token, token_hash nur als
   * opaque id). Fuer die Session-/Geraete-Verwaltung im Web-UI.
   */
  fastify.get('/api/auth/sessions', { onRequest: requireUserSession }, async (request, reply) => {
    const accountId = sitzungsAccounts.get(request);
    if (!accountId) return reply.code(403).send({ success: false, error: { code: 'account_fehlt' } });
    const rows = await listTokens({ accountId });
    return reply.send({
      success: true,
      sessions: rows.map(toSessionMeta),
    });
  });

  /**
   * DELETE /api/auth/sessions/:id
   * Revoked ein Token per opaquer id (= token_hash). Da revokeToken() das
   * Klartext-Token braucht (das hier nicht vorliegt), wird direkt per token_hash
   * in auth_tokens geloescht. Falls die widerrufene Session die aktuelle ist,
   * wird zusaetzlich das Cookie geloescht.
   */
  fastify.delete<{ Params: { id: string } }>('/api/auth/sessions/:id', { onRequest: requireUserSession }, async (request, reply) => {
    const id = (request.params?.id ?? '').trim();
    if (!id) {
      return reply.code(400).send({
        success: false,
        error: { code: 'invalid_request', message: 'id fehlt' },
      });
    }

    const accountId = sitzungsAccounts.get(request);
    if (!accountId) return reply.code(403).send({ success: false, error: { code: 'account_fehlt' } });
    const pool = getPool();
    const result = await pool.query('DELETE FROM auth_tokens WHERE token_hash = $1 AND account_id = $2', [id, accountId]);
    const removed = result.rowCount ?? 0;

    if (removed === 0) {
      return reply.code(404).send({
        success: false,
        error: { code: 'not_found', message: 'Session nicht gefunden' },
      });
    }

    // Wenn die aktuelle Session widerrufen wurde -> Cookie loeschen.
    const token = currentToken(request);
    if (token) {
      const row = await getTokenRow(token);
      if (!row) clearSessionCookie(reply, request);
    }

    return reply.send({ success: true, revoked: removed });
  });
}
