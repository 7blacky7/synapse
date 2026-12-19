/**
 * MODUL: Auth-Service (PLAN-002, AUTH-2)
 * ZWECK: Reiner, typisierter Baustein fuer 2FA/OAuth der Synapse-REST-API.
 *        Stellt TOTP-, PKCE- und Token-Primitiven bereit. KEINE Fastify-Routen
 *        und KEIN Auth-Hook hier (das sind AUTH-3/AUTH-4/AUTH-5).
 *
 * STORAGE: PostgreSQL via getPool() aus @synapse/core. Tabellen aus AUTH-1
 *          (schema.ts AUTH_SCHEMA_SQL): auth_totp, auth_oauth_clients, auth_tokens.
 *          Klartext-Token werden NIE gespeichert — nur deren SHA-256-Hash.
 *
 * TTLs (final, PLAN-002):
 *   - Access-Token:  24h
 *   - Refresh-Token: 120 Tage ABSOLUT ab TOTP-Login (NICHT sliding).
 *   - Auth-Code:     10 min.
 *
 * NEBENEFFEKTE: PostgreSQL read/write auf den drei auth_*-Tabellen.
 */

import { randomBytes, createHash } from 'node:crypto';
import { OTP } from 'otplib';
import * as QRCode from 'qrcode';
import {
  getPool, logToolCall, BESTANDS_ACCOUNT_ID, accountsErzwungen, aktuellerAccountZugang, type AccountRolle,
  imHintergrund, leseProfilProduktSchalter, leseRuntimeUeberwachungEinstellungen, registriereInternQuelle,
  dbPoolZustaende, leseHauptpoolLockWartende,
} from '@synapse/core';

/**
 * otplib v13 ist klassenbasiert (kein `authenticator`-Singleton mehr wie v12).
 * Eine TOTP-Instanz (RFC 6238: SHA-1, 6 Stellen, 30s-Step) reicht prozessweit.
 */
const totp = new OTP({ strategy: 'totp' });

/**
 * Toleranz fuer TOTP-Verifikation in SEKUNDEN (otplib v13: epochTolerance).
 * 30s == genau ein 30s-Zeitschritt vor/nach jetzt == das fruehere window:+/-1.
 */
const TOTP_TOLERANCE_SEC = 30;

// ---------------------------------------------------------------------------
// Konstanten
// ---------------------------------------------------------------------------

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Access-Token Lebensdauer: 24h. */
export const ACCESS_TTL_MS = 24 * HOUR;
/** Refresh-Token Lebensdauer: 120 Tage absolut. */
export const REFRESH_TTL_MS = 120 * DAY;
/** Auth-Code Lebensdauer: 10 Minuten. */
export const AUTHCODE_TTL_MS = 10 * MINUTE;
/** Web-UI Session-Token Lebensdauer: 24h. */
export const SESSION_TTL_MS = 24 * HOUR;
/**
 * Service-Token Lebensdauer: 6 Monate (180 Tage).
 * Fuer dauerhaft laufende Prozesse ohne Bedienung — Daemon, Tray. Ein 24h-Token
 * waere dort unbrauchbar, weil jeden Tag ein TOTP-Code eingetippt werden muesste.
 * Widerruf jederzeit ueber DELETE /api/auth/sessions/:id.
 */
export const SERVICE_TOKEN_TTL_MS = 180 * DAY;

/** Default-Aussteller/Label fuer die otpauth-URI (Authenticator-App). */
const DEFAULT_ISSUER = 'Synapse';

// ---------------------------------------------------------------------------
// Typen
// ---------------------------------------------------------------------------

export type TokenKind = 'access' | 'refresh' | 'authcode' | 'session' | 'service';

/** Eine Zeile aus auth_tokens (Klartext-Token ist NIE enthalten). */
export interface AuthTokenRow {
  token_hash: string;
  kind: TokenKind;
  client_id: string | null;
  scope: string | null;
  label: string | null;
  redirect_uri: string | null;
  code_challenge: string | null;
  parent_token: string | null;
  created_at: Date;
  expires_at: Date | null;
  last_used_at: Date | null;
  account_id?: string | null;
  account_rolle?: AccountRolle | null;
}

/** Rueckgabe beim Ausstellen eines Tokens: Klartext (einmalig!) + Metadaten. */
export interface IssuedToken {
  /** Klartext-Token — nur HIER verfuegbar, wird nirgends persistiert. */
  token: string;
  kind: TokenKind;
  clientId: string | null;
  scope: string | null;
  expiresAt: Date | null;
}

/** Ergebnis einer Refresh-Rotation: neues Access- + neues Refresh-Token. */
export interface RotatedTokens {
  access: IssuedToken;
  refresh: IssuedToken;
}

// ---------------------------------------------------------------------------
// Helfer
// ---------------------------------------------------------------------------

/** SHA-256-Hash (hex) eines Klartext-Tokens — so wird in PG gespeichert. */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Kryptographisch sicheres Klartext-Token: 32 Bytes als Hex (64 Zeichen). */
function generateToken(): string {
  return randomBytes(32).toString('hex');
}

// ===========================================================================
// TOTP (Time-based One-Time Password)
// ===========================================================================

/**
 * Liefert das (Single-Row) TOTP-Secret. Existiert keins, wird eines erzeugt
 * und persistiert. Bootstrap-Quelle optional ENV SYNAPSE_TOTP_SECRET.
 * Das zurueckgegebene Secret ist base32 (otplib-kompatibel).
 */
export async function getOrCreateTotpSecret(pool: Pick<ReturnType<typeof getPool>, 'query'> = getPool()): Promise<string> {
  const existing = await pool.query<{ secret: string }>(
    'SELECT secret FROM auth_totp WHERE id = 1',
  );
  if (existing.rows.length > 0) {
    return existing.rows[0].secret;
  }

  const secret = (process.env.SYNAPSE_TOTP_SECRET || '').trim() || totp.generateSecret();
  // ON CONFLICT schuetzt gegen Races (zwei Prozesse bootstrappen gleichzeitig).
  const inserted = await pool.query<{ secret: string }>(
    `INSERT INTO auth_totp (id, secret) VALUES (1, $1)
     ON CONFLICT (id) DO NOTHING
     RETURNING secret`,
    [secret],
  );
  if (inserted.rows.length > 0) {
    return inserted.rows[0].secret;
  }
  // Race verloren: ein anderer Prozess hat zuerst eingefuegt -> dessen Secret lesen.
  const reread = await pool.query<{ secret: string }>(
    'SELECT secret FROM auth_totp WHERE id = 1',
  );
  return reread.rows[0].secret;
}

/**
 * Baut die otpauth://-URI fuer den QR-Code (Authenticator-App-Import).
 * @param accountName Account-Label (z.B. Domain/Username), Default = issuer.
 * @param issuer Aussteller-Name, Default 'Synapse'.
 */
export async function buildOtpauthUri(
  accountName = DEFAULT_ISSUER,
  issuer = DEFAULT_ISSUER,
): Promise<string> {
  const secret = await getOrCreateTotpSecret();
  return totp.generateURI({ issuer, label: accountName, secret });
}

/** Erzeugt aus einer otpauth-URI einen QR-Code als data:image/png;base64-URL. */
export async function generateQrDataUrl(uri: string): Promise<string> {
  return QRCode.toDataURL(uri, { errorCorrectionLevel: 'M', margin: 1, width: 256 });
}

type TotpWeg = 'confirm' | 'session' | 'service_token' | 'oauth' | 'loesch_token' | 'daemon_host';

const TOTP_GLOBALE_QUELLE = 'global';
const TOTP_RATENFENSTER_MS = MINUTE;
const TOTP_SPERRE_MAX_MS = 15 * MINUTE;

interface TotpVersuche {
  quelle: string;
  fehlversuche: number;
  fenster_ab: Date;
  sperre_bis: Date | null;
  stufe: number;
}

export class TotpSperre extends Error {
  readonly statusCode = 429;
  readonly code = 'totp_gesperrt';
  readonly headers: Record<string, string>;

  constructor(warteSekunden: number) {
    super('Zu viele TOTP-Versuche. Bitte später erneut versuchen.');
    this.headers = { 'Retry-After': String(warteSekunden) };
  }
}

function naechsterTotpFehler(alt: TotpVersuche | undefined, grenze: number, jetzt: Date) {
  const ms = jetzt.getTime();
  const imFenster = alt && ms - alt.fenster_ab.getTime() < TOTP_RATENFENSTER_MS;
  const fehlversuche = imFenster ? alt.fehlversuche + 1 : 1;
  const alteSperre = alt?.sperre_bis?.getTime();
  const alteStufe = alteSperre !== undefined && ms - alteSperre < TOTP_SPERRE_MAX_MS ? (alt?.stufe ?? 0) : 0;
  const stufe = alteStufe > 0 || fehlversuche >= grenze ? Math.min(alteStufe + 1, 5) : 0;
  const sperre = stufe ? Math.min(TOTP_RATENFENSTER_MS * 2 ** (stufe - 1), TOTP_SPERRE_MAX_MS) : 0;
  return { fehlversuche, fenster: imFenster ? alt.fenster_ab : jetzt, stufe, sperre, bis: sperre ? new Date(ms + sperre) : null };
}

interface TotpStand {
  secret: string;
  letzter_zeitschritt: string | null;
  zeit: Date;
}

export async function findeTotpAccount(konto: unknown): Promise<string | null> {
  if (!accountsErzwungen()) return BESTANDS_ACCOUNT_ID;
  if (typeof konto !== 'string') return null;
  const login = konto.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(login)) return null;
  const r = await getPool().query<{ id: string }>(
    'SELECT id::text FROM auth_accounts WHERE login_name=$1 AND NOT gesperrt',
    [login],
  );
  return r.rows[0]?.id ?? null;
}

/** Prüft und verbraucht einen TOTP-Zeitschritt in einer Kontotransaktion. */
export async function verifyTotp(
  code: unknown, direkteQuelle: string, weg: TotpWeg, accountId: string | null = BESTANDS_ACCOUNT_ID,
): Promise<boolean> {
  const strikt = accountsErzwungen();
  const ziel = accountId ?? (strikt ? null : BESTANDS_ACCOUNT_ID);
  if (!ziel || (!strikt && ziel !== BESTANDS_ACCOUNT_ID)) return false;
  const bestand = ziel === BESTANDS_ACCOUNT_ID;
  const peerschluessel = hashToken(direkteQuelle.replace(/^::ffff:/i, ''));
  const gesamtQuelle = bestand ? TOTP_GLOBALE_QUELLE : 'konto:' + ziel;
  const quelle = bestand ? peerschluessel : gesamtQuelle + ':' + peerschluessel;
  const client = await getPool().connect();
  let audit: { grund: 'ungueltig' | 'wiederverwendet'; sperre_sekunden: number } | undefined;
  try {
    await client.query('BEGIN');
    const liesBestand = () => client.query<TotpStand>(
      'SELECT secret, letzter_zeitschritt, clock_timestamp() AS zeit FROM auth_totp WHERE id = 1 FOR UPDATE NOWAIT',
    );
    let stand: TotpStand | undefined;
    if (bestand) {
      stand = (await liesBestand()).rows[0];
      if (!stand) {
        await getOrCreateTotpSecret(client);
        stand = (await liesBestand()).rows[0];
      }
    } else {
      const r = await client.query<TotpStand>(
        `SELECT t.secret, t.letzter_zeitschritt, clock_timestamp() AS zeit
           FROM auth_account_totp t JOIN auth_accounts a ON a.id=t.account_id
          WHERE t.account_id=$1 AND NOT a.gesperrt AND (t.confirmed_at IS NOT NULL OR $2)
          FOR UPDATE OF t NOWAIT`,
        [ziel, weg === 'confirm'],
      );
      stand = r.rows[0];
    }
    if (!stand) {
      await client.query('ROLLBACK');
      return false;
    }

    const { rows } = await client.query<TotpVersuche>(
      'SELECT quelle, fehlversuche, fenster_ab, sperre_bis, stufe FROM auth_totp_versuche WHERE quelle IN ($1, $2)',
      [gesamtQuelle, quelle],
    );
    const global = rows.find((row: TotpVersuche) => row.quelle === gesamtQuelle);
    const lokal = rows.find((row: TotpVersuche) => row.quelle === quelle);
    const warteMs = Math.max(global?.sperre_bis?.getTime() ?? 0, lokal?.sperre_bis?.getTime() ?? 0) - stand.zeit.getTime();
    if (warteMs > 0) throw new TotpSperre(Math.ceil(warteMs / SECOND));

    const token = typeof code === 'string' ? code.trim() : '';
    const pruefung = /^\d{6}$/.test(token) ? totp.verifySync({
      secret: stand.secret,
      token,
      epoch: Math.floor(stand.zeit.getTime() / SECOND),
      epochTolerance: TOTP_TOLERANCE_SEC,
    }) : null;
    const zeitSchritt = pruefung?.valid && 'timeStep' in pruefung ? pruefung.timeStep : undefined;
    const schritt = typeof zeitSchritt === 'number' && Number.isSafeInteger(zeitSchritt) ? zeitSchritt : null;
    const schonVerbraucht = schritt !== null && stand.letzter_zeitschritt !== null && schritt <= Number(stand.letzter_zeitschritt);
    if (schritt !== null && !schonVerbraucht) {
      const speichern = 'SET letzter_zeitschritt = $1, confirmed_at = CASE WHEN $2 THEN COALESCE(confirmed_at, NOW()) ELSE confirmed_at END';
      if (bestand) {
        await client.query('UPDATE auth_totp ' + speichern + ' WHERE id=1', [schritt, weg === 'confirm']);
      } else {
        await client.query('UPDATE auth_account_totp ' + speichern + ' WHERE account_id=$3', [schritt, weg === 'confirm', ziel]);
      }
      await client.query('DELETE FROM auth_totp_versuche WHERE quelle IN ($1, $2)', [gesamtQuelle, quelle]);
      await client.query('COMMIT');
      return true;
    }

    const g = naechsterTotpFehler(global, 10, stand.zeit);
    const l = naechsterTotpFehler(lokal, 5, stand.zeit);
    await client.query(
      `INSERT INTO auth_totp_versuche (quelle, fehlversuche, fenster_ab, sperre_bis, stufe, zuletzt)
       VALUES ($1, $2, $3, $4, $5, $6), ($7, $8, $9, $10, $11, $6)
       ON CONFLICT (quelle) DO UPDATE SET fehlversuche = EXCLUDED.fehlversuche,
         fenster_ab = EXCLUDED.fenster_ab, sperre_bis = EXCLUDED.sperre_bis,
         stufe = EXCLUDED.stufe, zuletzt = EXCLUDED.zuletzt`,
      [gesamtQuelle, g.fehlversuche, g.fenster, g.bis, g.stufe, stand.zeit, quelle, l.fehlversuche, l.fenster, l.bis, l.stufe],
    );
    await client.query('DELETE FROM auth_totp_versuche WHERE zuletzt < $1', [new Date(stand.zeit.getTime() - DAY)]);
    await client.query('COMMIT');
    audit = { grund: schonVerbraucht ? 'wiederverwendet' : 'ungueltig', sperre_sekunden: Math.max(g.sperre, l.sperre) / SECOND };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if ((error as { code?: string })?.code === '55P03') throw new TotpSperre(1);
    throw error;
  } finally {
    client.release();
  }
  if (audit) {
    void logToolCall({ source: 'cloud', tool: 'auth', action: 'totp_fehler', ok: false,
      error: audit.grund, result: JSON.stringify({ weg, ...audit }) });
    if (audit.sperre_sekunden) throw new TotpSperre(audit.sperre_sekunden);
  }
  return false;
}

/** Bestätigt die Einrichtung und verbraucht den Code in derselben Transaktion. */
export function confirmTotp(code: string, direkteQuelle: string, accountId?: string): Promise<boolean> {
  return verifyTotp(code, direkteQuelle, 'confirm', accountId);
}

/** True, wenn TOTP eingerichtet UND bestaetigt wurde. */
export async function isTotpConfirmed(): Promise<boolean> {
  const pool = getPool();
  const res = await pool.query<{ confirmed_at: Date | null }>(
    'SELECT confirmed_at FROM auth_totp WHERE id = 1',
  );
  return res.rows.length > 0 && res.rows[0].confirmed_at != null;
}

// ===========================================================================
// PKCE (Proof Key for Code Exchange, RFC 7636 — S256)
// ===========================================================================

/** base64url-Encoding ohne Padding (RFC 7636). */
function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Verifiziert einen PKCE-S256-Verifier gegen die gespeicherte Challenge.
 * Pflicht: claude.ai + ChatGPT senden immer code_challenge_method=S256.
 * challenge == base64url(SHA-256(verifier)).
 */
export function verifyPkceS256(codeVerifier: string, codeChallenge: string): boolean {
  if (!codeVerifier || !codeChallenge) return false;
  const computed = base64url(createHash('sha256').update(codeVerifier).digest());
  // Konstantzeit-Vergleich vermeiden wir hier bewusst nicht: base64url-Strings
  // gleicher Laenge; ein simpler === reicht fuer den S256-Vergleich (kein Secret-Leak,
  // da Challenge ohnehin oeffentlich uebertragen wird).
  return computed === codeChallenge;
}

// ===========================================================================
// Tokens (access | refresh | authcode | session | service)
// ===========================================================================

/**
 * Interner Insert-Helfer. Gibt das Klartext-Token zurueck (nur hier verfuegbar).
 */
async function insertToken(params: {
  kind: TokenKind;
  accountId?: string;
  clientId?: string | null;
  scope?: string | null;
  label?: string | null;
  redirectUri?: string | null;
  codeChallenge?: string | null;
  parentToken?: string | null;
  daemonHost?: string;
  /** Absolutes Ablaufdatum; null = kein Ablauf (z.B. service-Token). */
  expiresAt: Date | null;
}): Promise<IssuedToken> {
  const token = generateToken();
  const tokenHash = hashToken(token);
  const pool = getPool();
  const accountId = params.accountId ?? aktuellerAccountZugang()?.accountId;
  if (!accountId && accountsErzwungen()) {
    throw new Error('Token-Ausgabe erfordert einen geprüften Account.');
  }
  const insert = `INSERT INTO auth_tokens
       (token_hash, kind, client_id, scope, label, redirect_uri, code_challenge, parent_token, expires_at, account_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`;
  const values = [
    tokenHash, params.kind, params.clientId ?? null, params.scope ?? null, params.label ?? null,
    params.redirectUri ?? null, params.codeChallenge ?? null, params.parentToken ?? null, params.expiresAt,
    accountId ?? BESTANDS_ACCOUNT_ID,
  ];
  if (params.daemonHost) {
    await pool.query(
      `WITH token AS (${insert} RETURNING token_hash)
       INSERT INTO daemon_restore_host_bindings (token_hash, hostname) SELECT token_hash, $11 FROM token`,
      [...values, params.daemonHost],
    );
  } else {
    await pool.query(insert, values);
  }
  return {
    token,
    kind: params.kind,
    clientId: params.clientId ?? null,
    scope: params.scope ?? null,
    expiresAt: params.expiresAt,
  };
}

/** Stellt ein Access-Token aus (Default-TTL 24h). */
export async function issueAccessToken(
  clientId: string,
  scope: string | null = null,
  ttlMs: number = ACCESS_TTL_MS,
  parentToken: string | null = null,
  accountId?: string,
): Promise<IssuedToken> {
  return insertToken({
    kind: 'access',
    accountId,
    clientId,
    scope,
    parentToken,
    expiresAt: new Date(Date.now() + ttlMs),
  });
}

/**
 * Stellt ein Refresh-Token aus. TTL ist ABSOLUT (120 Tage ab Login,
 * KEIN sliding). Die Rotation (rotateRefresh) behaelt dieses absolute Datum bei.
 */
export async function issueRefreshToken(
  clientId: string,
  scope: string | null = null,
  ttlMs: number = REFRESH_TTL_MS,
  accountId?: string,
): Promise<IssuedToken> {
  return insertToken({
    kind: 'refresh',
    accountId,
    clientId,
    scope,
    expiresAt: new Date(Date.now() + ttlMs),
  });
}

/**
 * Stellt einen OAuth Authorization-Code aus (TTL 10min). Speichert PKCE-
 * code_challenge + redirect_uri fuer die spaetere /token-Validierung.
 */
export async function issueAuthCode(
  clientId: string,
  redirectUri: string,
  scope: string | null,
  codeChallenge: string | null,
  ttlMs: number = AUTHCODE_TTL_MS,
  accountId?: string,
): Promise<IssuedToken> {
  return insertToken({
    kind: 'authcode',
    accountId,
    clientId,
    scope,
    redirectUri,
    codeChallenge,
    expiresAt: new Date(Date.now() + ttlMs),
  });
}

/**
 * Stellt ein Web-UI Session-Token aus (TTL 24h, nach erfolgreichem
 * verify_2fa_session). Kein client_id (User-Session, nicht OAuth-Client).
 */
export async function issueSessionToken(
  scope: string | null = null,
  ttlMs: number = SESSION_TTL_MS,
  accountId?: string,
): Promise<IssuedToken> {
  return insertToken({
    kind: 'session',
    accountId,
    scope,
    expiresAt: new Date(Date.now() + ttlMs),
  });
}

/** Stellt ein echtes Service-Token aus; scope ist der serverseitige Principal-Kontext. */
export async function issueServiceToken(
  scope: string,
  label: string | null = null,
  ttlMs: number = SERVICE_TOKEN_TTL_MS,
  daemonHost?: string,
  accountId?: string,
): Promise<IssuedToken> {
  return insertToken({
    kind: 'service',
    accountId,
    scope,
    label,
    daemonHost,
    expiresAt: new Date(Date.now() + ttlMs),
  });
}

const ACCOUNT_FELDER = `account_id::text AS account_id,
  (SELECT a.rolle FROM auth_accounts a WHERE a.id = auth_tokens.account_id AND NOT a.gesperrt) AS account_rolle`;

function aktiverTokenAccount(row: AuthTokenRow | undefined): AuthTokenRow | null {
  if (!row) return null;
  if (!row.account_id) return accountsErzwungen() ? null : row;
  if (!row.account_rolle || (!accountsErzwungen() && row.account_id !== BESTANDS_ACCOUNT_ID)) return null;
  return row;
}

const AUTH_TOKEN_TOUCH_FUNKTION = 'auth_token_touch_drosseln' as const;
const AUTH_TOKEN_TOUCH_CACHE_MS = 5_000;

type TokenTouchStand = {
  aktiv: boolean; quelle: string; abstand_sekunden: number | null; abstand_quelle: string | null; letzter_fehler: string | null;
};
let tokenTouchCache: { bis: number; stand: TokenTouchStand } | null = null;
let tokenTouchAbfrage: Promise<TokenTouchStand> | null = null;

async function leseTokenTouchStand(): Promise<TokenTouchStand> {
  if (tokenTouchCache && tokenTouchCache.bis > Date.now()) return tokenTouchCache.stand;
  if (tokenTouchAbfrage) return tokenTouchAbfrage;
  const abfrage: Promise<TokenTouchStand> = imHintergrund(async () => {
    const s = await leseProfilProduktSchalter(AUTH_TOKEN_TOUCH_FUNKTION, null);
    const aktiv = s.aktiv && !s.letzter_fehler;
    const abstand = aktiv ? (await leseRuntimeUeberwachungEinstellungen()).auth_token_touch_abstand_sekunden : null;
    return { aktiv, quelle: s.quelle, abstand_sekunden: abstand?.wert ?? null,
      abstand_quelle: abstand?.quelle ?? null, letzter_fehler: s.letzter_fehler };
  }).catch((): TokenTouchStand => ({ aktiv: false, quelle: 'fehler', abstand_sekunden: null, abstand_quelle: null,
    letzter_fehler: 'auth_token_touch_einstellung_nicht_lesbar' })).then((stand: TokenTouchStand) => {
    tokenTouchCache = { stand, bis: Date.now() + AUTH_TOKEN_TOUCH_CACHE_MS };
    return stand;
  }).finally(() => { tokenTouchAbfrage = null; });
  tokenTouchAbfrage = abfrage;
  return abfrage;
}

registriereInternQuelle('auth_token_nutzung', async () => {
  const [stand, locks] = await Promise.all([leseTokenTouchStand(), leseHauptpoolLockWartende()]);
  return { funktion: AUTH_TOKEN_TOUCH_FUNKTION, ...stand,
    hauptpool: { wartend: dbPoolZustaende().find((p: { name: string }) => p.name === 'haupt')?.waiting ?? 0, ...locks } };
});

/** Validiert den Token frisch aus PostgreSQL. Bei aktiver Drosselung kann der Nutzungstouch eine gesperrte Zeile überspringen. */
export async function validateToken(token: string): Promise<AuthTokenRow | null> {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const pool = getPool();
  const touch = await leseTokenTouchStand();
  if (touch.aktiv && touch.abstand_sekunden !== null) {
    // Der Touch versucht nur eine fällige Zeile zu sperren. Die Validierung selbst liest unabhängig davon.
    const res = await pool.query<AuthTokenRow>(
      `WITH beruehrt AS (
         UPDATE auth_tokens SET last_used_at=NOW()
           WHERE token_hash = (
             SELECT t.token_hash FROM auth_tokens t
              WHERE t.token_hash=$1 AND (t.expires_at IS NULL OR t.expires_at>NOW())
                AND (t.last_used_at IS NULL OR t.last_used_at<=NOW()-($2::int * interval '1 second'))
              FOR UPDATE SKIP LOCKED
           )
         RETURNING last_used_at
       )
       SELECT token_hash, kind, client_id, scope, label, redirect_uri, code_challenge, parent_token, created_at, expires_at,
              COALESCE((SELECT last_used_at FROM beruehrt), last_used_at) AS last_used_at, ${ACCOUNT_FELDER}
         FROM auth_tokens WHERE token_hash=$1 AND (expires_at IS NULL OR expires_at>NOW())`,
      [tokenHash, touch.abstand_sekunden],
    );
    return aktiverTokenAccount(res.rows[0]);
  }
  // Ohne Schalter gilt der bisherige Touch bei jeder erfolgreichen Tokenabfrage.
  const res = await pool.query<AuthTokenRow>(
    `UPDATE auth_tokens
        SET last_used_at = NOW()
      WHERE token_hash = $1
        AND (expires_at IS NULL OR expires_at > NOW())
      RETURNING token_hash, kind, client_id, scope, label, redirect_uri,
                code_challenge, parent_token, created_at, expires_at, last_used_at, ${ACCOUNT_FELDER}`,
    [tokenHash],
  );
  return aktiverTokenAccount(res.rows[0]);
}

/**
 * Liest eine Token-Zeile per Klartext OHNE last_used_at zu beruehren und OHNE
 * Ablauf-Filter. Nuetzlich fuer Flows die selbst ueber Ablauf/kind entscheiden
 * (z.B. authcode-Einloesung). Liefert null wenn unbekannt.
 */
export async function getTokenRow(token: string): Promise<AuthTokenRow | null> {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const pool = getPool();
  const res = await pool.query<AuthTokenRow>(
    `SELECT token_hash, kind, client_id, scope, label, redirect_uri,
            code_challenge, parent_token, created_at, expires_at, last_used_at, ${ACCOUNT_FELDER}
       FROM auth_tokens WHERE token_hash = $1`,
    [tokenHash],
  );
  return aktiverTokenAccount(res.rows[0]);
}

/**
 * OAuth-2.1-konforme Refresh-Rotation:
 *   - prueft das vorgelegte Refresh-Token (existiert, kind=refresh, nicht abgelaufen)
 *   - invalidiert es SOFORT (Single-Use, Rotation-Pflicht fuer public clients)
 *   - stellt neues Access-Token (24h) + neues Refresh-Token aus
 *   - das neue Refresh-Token erbt das URSPRUENGLICHE absolute 120d-Ablaufdatum
 *     (KEIN sliding-Reset!)
 * Liefert null bei ungueltigem/abgelaufenem Refresh-Token
 *   -> Aufrufer (AUTH-3) gibt RFC6749 invalid_grant zurueck.
 */
export async function rotateRefresh(refreshToken: string): Promise<RotatedTokens | null> {
  if (!refreshToken) return null;
  const oldHash = hashToken(refreshToken);
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Zeile sperren (FOR UPDATE) damit parallele Rotation desselben Tokens nicht doppelt feuert.
    const sel = await client.query<AuthTokenRow>(
      `SELECT token_hash, kind, client_id, scope, expires_at, ${ACCOUNT_FELDER}
         FROM auth_tokens
        WHERE token_hash = $1 AND kind = 'refresh'
        FOR UPDATE`,
      [oldHash],
    );
    const row = aktiverTokenAccount(sel.rows[0]);
    if (!row || (row.expires_at != null && row.expires_at.getTime() <= Date.now())) {
      await client.query('ROLLBACK');
      return null;
    }
    if (!row.client_id) {
      // Refresh ohne client_id ist inkonsistent -> ablehnen.
      await client.query('ROLLBACK');
      return null;
    }

    const absoluteExpiry = row.expires_at; // urspruengliches absolutes 120d-Datum erben
    const scope = row.scope ?? null;
    const clientId = row.client_id;
    const accountId = row.account_id ?? BESTANDS_ACCOUNT_ID;

    // Altes Refresh-Token sofort invalidieren (Single-Use).
    await client.query('DELETE FROM auth_tokens WHERE token_hash = $1', [oldHash]);

    // Neues Access-Token (24h).
    const accessPlain = generateToken();
    await client.query(
      `INSERT INTO auth_tokens (token_hash, kind, client_id, scope, expires_at, account_id)
       VALUES ($1, 'access', $2, $3, $4, $5)`,
      [hashToken(accessPlain), clientId, scope, new Date(Date.now() + ACCESS_TTL_MS), accountId],
    );

    // Neues Refresh-Token mit GLEICHEM absolutem Ablauf.
    const refreshPlain = generateToken();
    await client.query(
      `INSERT INTO auth_tokens (token_hash, kind, client_id, scope, expires_at, account_id)
       VALUES ($1, 'refresh', $2, $3, $4, $5)`,
      [hashToken(refreshPlain), clientId, scope, absoluteExpiry, accountId],
    );

    await client.query('COMMIT');

    return {
      access: { token: accessPlain, kind: 'access', clientId, scope, expiresAt: new Date(Date.now() + ACCESS_TTL_MS) },
      refresh: { token: refreshPlain, kind: 'refresh', clientId, scope, expiresAt: absoluteExpiry },
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Widerruft ein einzelnes Token (per Klartext). Liefert true wenn etwas geloescht wurde. */
export async function revokeToken(token: string): Promise<boolean> {
  if (!token) return false;
  const pool = getPool();
  const res = await pool.query('DELETE FROM auth_tokens WHERE token_hash = $1', [hashToken(token)]);
  return (res.rowCount ?? 0) > 0;
}

/** Widerruft ALLE Tokens eines OAuth-Clients (Revoke pro Client). Liefert Anzahl. */
export async function revokeByClient(clientId: string): Promise<number> {
  if (!clientId) return 0;
  const pool = getPool();
  const res = await pool.query('DELETE FROM auth_tokens WHERE client_id = $1', [clientId]);
  return res.rowCount ?? 0;
}

/**
 * Listet Tokens (Metadaten, KEIN Klartext/Hash-Leak fuer UI noetig — wir geben
 * den Hash mit, damit die UI gezielt revoken kann). Optional nach kind/client gefiltert.
 */
export async function listTokens(filter?: { kind?: TokenKind; clientId?: string; accountId?: string }): Promise<AuthTokenRow[]> {
  const pool = getPool();
  const conds: string[] = [];
  const args: unknown[] = [];
  if (filter?.kind) {
    args.push(filter.kind);
    conds.push(`kind = $${args.length}`);
  }
  if (filter?.clientId) {
    args.push(filter.clientId);
    conds.push(`client_id = $${args.length}`);
  }
  if (filter?.accountId) {
    args.push(filter.accountId);
    conds.push(`account_id = $${args.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const res = await pool.query<AuthTokenRow>(
    `SELECT token_hash, kind, client_id, scope, label, redirect_uri,
            code_challenge, parent_token, created_at, expires_at, last_used_at
       FROM auth_tokens ${where}
      ORDER BY created_at DESC`,
    args,
  );
  return res.rows;
}

/** Loescht abgelaufene Tokens (Wartung; optional von einem Cron/Hook aufrufbar). */
export async function purgeExpiredTokens(): Promise<number> {
  const pool = getPool();
  const res = await pool.query(
    'DELETE FROM auth_tokens WHERE expires_at IS NOT NULL AND expires_at <= NOW()',
  );
  return res.rowCount ?? 0;
}
