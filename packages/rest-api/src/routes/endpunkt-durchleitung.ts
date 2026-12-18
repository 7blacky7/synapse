/**
 * P33 (User 16.12.2026, Bauplan thought cbde2d51): Durchleitung zu eigenen Endpunkten.
 *   ANY /api/endpunkte/:name/v1/*   Authorization: Bearer <SYNAPSE_EP_<NAME>_KEY>   (Token 'sep_…' aus variablenWerte)
 * Agenten kennen weder die echte Adresse noch den echten Schluessel; sie nutzen nur die Variablen SYNAPSE_EP_<NAME>_URL/_KEY.
 * Pruefung je Aufruf (core pruefeDurchleitung): Token gueltig, Endpunkt aktiv, Projektfreigabe aktiv (Entzug wirkt sofort).
 * Regeln je Modell (core belegeModell): wie oft gleichzeitig, sperrt -> 409 mit Code. Last je Projekt (core zaehleNutzung).
 * AUTH: auth-hook laesst NUR diesen Pfad ohne Sitzung durch (middleware/auth-hook.ts); ohne gueltiges sep_-Token gibt es hier nichts.
 * Antwort: gepuffert (kein Durchreichen von Streams); Kopfzeilen des Ziels nur Content-Type. Fehlertexte maskieren den echten Schluessel.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { EndpunktFehler, belegeModell, endpunktZiel, gibModellFrei, leseEndpunktTransport, pruefeDurchleitung, zaehleNutzung } from '@synapse/core';

import { trayEndpunktAuftrag } from '../services/tray-endpunkt-vermittler.js';

export const DURCHLEITUNG_PREFIX = '/api/endpunkte/';
const STATUS: Record<string, number> = {
  token_ungueltig: 401, funktion_aus: 503, endpunkt_aus: 503, schluessel_nicht_lesbar: 500,
  modell_nie: 409, modell_voll: 409, modell_gesperrt: 409,
  tray_endpunkt_aus: 503, tray_endpunkt_nicht_verfuegbar: 503, tray_endpunkt_belegt: 409,
  tray_endpunkt_zeitlimit: 504, tray_endpunkt_eingabe_zu_gross: 413, tray_endpunkt_operation_ungueltig: 405,
  tray_endpunkt_redirect: 502, tray_endpunkt_antwort_zu_gross: 502, tray_endpunkt_ungueltige_antwort: 502,
  tray_endpunkt_ziel_nicht_erreichbar: 502, tray_endpunkt_abgebrochen: 503,
};

function fehlerAntwort(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof EndpunktFehler) {
    return reply.code(STATUS[err.code] ?? 400).send({ error: { code: err.code, message: err.code, details: err.details ?? null } });
  }
  return reply.code(502).send({ error: { code: 'ziel_nicht_erreichbar', message: err instanceof Error ? err.message.slice(0, 200) : 'Fehler' } });
}

/** Rest-Pfad nach /v1/: nur harmlose Zeichen, kein '..', nichts Absolutes. */
export function sichererRestPfad(rest: string): string | null {
  if (rest.length > 300 || rest.includes('..') || rest.startsWith('/') || !/^[A-Za-z0-9_./:-]*$/.test(rest)) return null;
  return rest;
}

export async function endpunktDurchleitungRoutes(fastify: FastifyInstance): Promise<void> {
  // Rohdaten fuer Nicht-JSON (z. B. Bilder, Audio, 3D) unveraendert durchreichen; JSON bleibt beim Standard-Parser.
  fastify.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  fastify.route<{ Params: { name: string; '*': string } }>({
    method: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
    url: '/api/endpunkte/:name/v1/*',
    bodyLimit: 64 * 1024 * 1024,
    handler: async (request, reply) => {
      const auth = String(request.headers.authorization ?? '');
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      let belegung: string | null = null;
      let ziel: Awaited<ReturnType<typeof endpunktZiel>> | null = null;
      let z: Awaited<ReturnType<typeof pruefeDurchleitung>> | null = null;
      const start = Date.now();
      const body = request.body;
      const istJson = body !== undefined && body !== null && !Buffer.isBuffer(body) && typeof body === 'object';
      const modell = istJson && typeof (body as { model?: unknown }).model === 'string' ? (body as { model: string }).model : '';
      try {
        const rest = sichererRestPfad(request.params['*'] ?? '');
        if (rest === null) return reply.code(400).send({ error: { code: 'pfad_ungueltig', message: 'pfad_ungueltig' } });
        z = await pruefeDurchleitung(request.params.name, token);
        if (modell) belegung = await belegeModell(z.endpunkt_id, modell, z.project, z.identity_id);
        const tray = await leseEndpunktTransport(z.endpunkt_id) === 'tray';
        if (!tray) ziel = await endpunktZiel(z.endpunkt_id);
        const q = request.url.includes('?') ? request.url.slice(request.url.indexOf('?')) : '';
        const kopf: Record<string, string> = { Accept: String(request.headers.accept ?? 'application/json') };
        if (ziel?.key) kopf.Authorization = 'Bearer ' + ziel.key;
        let senden: string | Buffer | undefined;
        if (request.method !== 'GET' && body !== undefined && body !== null) {
          senden = Buffer.isBuffer(body) ? body : JSON.stringify(body);
          kopf['Content-Type'] = Buffer.isBuffer(body) ? String(request.headers['content-type'] ?? 'application/octet-stream') : 'application/json';
        }
        const antwort = ziel
          ? await fetch(ziel.basis + '/' + rest + q, { method: request.method, headers: kopf, body: senden, signal: AbortSignal.timeout(ziel.zeitlimit_ms) })
          : await trayEndpunktAuftrag(z.endpunkt_id, z.project, {token}, request.method, rest + q, body,
              () => reply.raw.destroyed && !reply.raw.writableEnded);
        const daten = Buffer.from(await antwort.arrayBuffer());
        // Vor dem Senden freigeben: sonst sieht ein direkt folgender Aufruf das Modell noch belegt („nur einmal“).
        if (belegung) { await gibModellFrei(belegung).catch(() => {}); belegung = null; }
        let tokens = { ein: 0, aus: 0 };
        const typ = antwort.headers.get('content-type') ?? 'application/octet-stream';
        if (typ.includes('json')) {
          try {
            const u = (JSON.parse(daten.toString('utf8')) as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage;
            tokens = { ein: Number(u?.prompt_tokens) || 0, aus: Number(u?.completion_tokens) || 0 };
          } catch { /* keine Zaehlung */ }
        }
        await zaehleNutzung(z.endpunkt_id, modell, z.project, { ok: antwort.ok, dauer_ms: Date.now() - start, tokens_ein: tokens.ein, tokens_aus: tokens.aus }).catch(() => {});
        return reply.code(antwort.status).header('content-type', typ).send(ziel?.key ? Buffer.from(daten.toString('latin1').split(ziel.key).join('***'), 'latin1') : daten);
      } catch (err) {
        if (belegung) { await gibModellFrei(belegung).catch(() => {}); belegung = null; }
        if (z) await zaehleNutzung(z.endpunkt_id, modell, z.project, { ok: false, dauer_ms: Date.now() - start }).catch(() => {});
        if (ziel?.key && err instanceof Error) err.message = err.message.split(ziel.key).join('***');
        return fehlerAntwort(reply, err);
      } finally {
        if (belegung) await gibModellFrei(belegung).catch(() => {});
      }
    },
  });
}
