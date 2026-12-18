import { createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { validateToken } from './auth.js';
import { daemonHostFuerToken, istPcDaemonScope } from './daemon-host-auth.js';

const belegDauerMs = 60_000;
const belegGrenze = 2048;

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

function lanAdressen(): string[] {
  const konfiguriert = (process.env.SYNAPSE_API_LAN_URLS ?? '').split(/[\s,]+/);
  const adressen = konfiguriert.map(lanUrsprung).filter((url): url is string => url !== null);
  return [...new Set(adressen)].slice(0, 4);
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
    const zugang = token ? await validateToken(token) : null;
    if (zugang?.kind !== 'service' || !istPcDaemonScope(zugang.scope) ||
        !(await daemonHostFuerToken(zugang.token_hash))) {
      return reply.code(403).send({ success: false });
    }

    const adressen = lanAdressen();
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
          request.headers.host !== new URL(basis).host) {
        return reply.code(404).send({ success: false });
      }
      const nachweis = createHmac('sha256', Buffer.from(ausgabe.schluessel, 'hex'))
        .update(nonce + '\n' + basis).digest('hex');
      return { nachweis };
    },
  );
}
