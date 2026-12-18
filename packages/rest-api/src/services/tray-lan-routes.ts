import { createHmac, randomBytes } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { TLSSocket } from 'node:tls';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { validateToken } from './auth.js';
import { accountPrincipal, accountRouteErlaubt } from './account-autorisation.js';
import { daemonHostFuerToken, istPcDaemonScope } from './daemon-host-auth.js';

const belegDauerMs = 60_000;
const belegGrenze = 2048;
const gelernteAdresseDauerMs = 5 * 60_000;
const gelernteAdresseGrenze = 16;
const angebotGrenze = 8;

const privateGegenstellen = new BlockList();
privateGegenstellen.addSubnet('10.0.0.0', 8, 'ipv4');
privateGegenstellen.addSubnet('172.16.0.0', 12, 'ipv4');
privateGegenstellen.addSubnet('192.168.0.0', 16, 'ipv4');
privateGegenstellen.addSubnet('fc00::', 7, 'ipv6');

// Auth-Hook und Auth-Routen laufen in getrennten Fastify-Kontexten,
// verwenden aber denselben HTTP-Server.
const gelernteLanAdressen = new WeakMap<object, Map<string, number>>();

function lanUrsprung(raw: string): string | null {
  try {
    const url = new URL(raw);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) return null;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) === 4) {
      const [a, b] = host.split('.').map(Number);
      if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return url.origin;
    }
    if (isIP(host) === 6 && /^f[cd]/i.test(host)) return url.origin;
    return null;
  } catch {
    return null;
  }
}

function socketProtokoll(request: FastifyRequest): 'http' | 'https' {
  return request.socket instanceof TLSSocket && request.socket.encrypted ? 'https' : 'http';
}

function direkterLanUrsprung(request: FastifyRequest): string | null {
  const gegenstelle = request.raw.socket.remoteAddress;
  if (!gegenstelle) return null;
  const familie = isIP(gegenstelle);
  if (!familie || !privateGegenstellen.check(gegenstelle, familie === 6 ? 'ipv6' : 'ipv4')) return null;

  // Die Node-Header-Namen sind kleingeschrieben. Proxy-Header dürfen
  // weder einen LAN-Ursprung lernen noch einen Instanzbeleg erhalten.
  const headers = request.raw.headers;
  if (Object.keys(headers).some(name =>
    name === 'forwarded' || name.startsWith('x-forwarded-') || name.startsWith('cf-') ||
    name === 'cdn-loop' || name === 'x-real-ip'
  )) return null;

  const host = headers.host;
  if (!host || !/^(?:[0-9.]+|\[[0-9a-f:]+\])(?::[0-9]+)?$/i.test(host)) return null;
  return lanUrsprung(socketProtokoll(request) + '://' + host);
}

/** Nur nach erfolgreicher Authentifizierung eines hostgebundenen PC-Zugangs aufrufen. */
export function merkeTrayLanAnfrage(request: FastifyRequest): void {
  const ursprung = direkterLanUrsprung(request);
  if (!ursprung) return;
  const server = request.server.server;
  let adressen = gelernteLanAdressen.get(server);
  if (!adressen) {
    adressen = new Map();
    gelernteLanAdressen.set(server, adressen);
  }
  adressen.delete(ursprung);
  if (adressen.size >= gelernteAdresseGrenze) {
    const aelteste = adressen.keys().next().value;
    if (aelteste !== undefined) adressen.delete(aelteste);
  }
  adressen.set(ursprung, Date.now() + gelernteAdresseDauerMs);
}

function lanAdressen(request: FastifyRequest): string[] {
  const kandidaten = new Set<string>();
  const jetzt = Date.now();
  const gelernt = gelernteLanAdressen.get(request.server.server);
  for (const [adresse, bis] of [...(gelernt ?? [])].reverse()) {
    if (bis <= jetzt) gelernt?.delete(adresse);
    else kandidaten.add(adresse);
  }

  // Damit der erste Login über den Tunnel schon Kandidaten erhält, liest
  // die API ihre Interfaces und den Port des tatsächlichen Listeners.
  const port = request.socket.localPort;
  if (port) {
    const schnittstellen = networkInterfaces();
    for (const name of Object.keys(schnittstellen)) {
      for (const ip of schnittstellen[name] ?? []) {
        if (ip.internal) continue;
        const host = ip.family === 'IPv6' ? '[' + ip.address + ']' : ip.address;
        const basis = lanUrsprung(socketProtokoll(request) + '://' + host + ':' + port);
        if (basis) kandidaten.add(basis);
      }
    }
  }
  return [...kandidaten].slice(0, angebotGrenze);
}

type LanBeleg = { schluessel: string; adressen: string[]; bis: number };

export function registriereTrayLanRouten(
  fastify: FastifyInstance,
  bearer: (request: FastifyRequest) => string | null,
): void {
  const belege = new Map<string, LanBeleg>();

  fastify.get('/api/auth/lan-adressen', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const token = bearer(request);
    const principal = accountPrincipal(request);
    const zugang = principal ?? (token ? await validateToken(token) : null);
    if (zugang?.kind !== 'service' || !istPcDaemonScope(zugang.scope) ||
        !accountRouteErlaubt(request, zugang) ||
        (!principal && !(await daemonHostFuerToken(zugang.token_hash)))) {
      return reply.code(403).send({ success: false });
    }

    merkeTrayLanAnfrage(request);
    const adressen = lanAdressen(request);
    if (adressen.length === 0) return { adressen };
    const jetzt = Date.now();
    for (const [id, beleg] of belege) {
      if (beleg.bis <= jetzt) belege.delete(id);
    }
    if (belege.size >= belegGrenze) return reply.code(503).send({ success: false });

    const beleg = randomBytes(24).toString('hex');
    const schluessel = randomBytes(32).toString('hex');
    belege.set(beleg, { schluessel, adressen, bis: jetzt + belegDauerMs });
    return { adressen, beleg, schluessel };
  });

  fastify.post<{ Body: { beleg?: string; nonce?: string; adresse?: string } }>(
    '/api/auth/lan-beleg', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const { beleg, nonce, adresse } = request.body ?? {};
      if (typeof beleg !== 'string' || !/^[0-9a-f]{48}$/.test(beleg) ||
          typeof nonce !== 'string' || !/^[0-9a-f]{48}$/.test(nonce) ||
          typeof adresse !== 'string' || adresse.length > 128) {
        return reply.code(404).send({ success: false });
      }
      const ausgabe = belege.get(beleg);
      const basis = lanUrsprung(adresse);
      if (!ausgabe || ausgabe.bis <= Date.now() || !basis || !ausgabe.adressen.includes(basis) ||
          direkterLanUrsprung(request) !== basis) {
        return reply.code(404).send({ success: false });
      }
      const nachweis = createHmac('sha256', Buffer.from(ausgabe.schluessel, 'hex'))
        .update(nonce + '\n' + basis).digest('hex');
      return { nachweis };
    },
  );
}
