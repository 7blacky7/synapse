import { clearTimeout, setTimeout } from 'node:timers';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { leseProfilProduktSchalter, logToolCall } from '@synapse/core';

const INTERVALL_MS = 60_000;
const MAX_GRUPPEN = 512;
const GRUPPEN_PRO_AUDIT = 12;
const SCOPE_PRAEFIXE = ['daemon', 'compute-node', 'wrapper', 'runtime-daemon', 'hauptagent', 'agent:identitaet'];

interface BeobachteterZugang {
  art: string;
  scope: string;
  ausgabe?: string;
}

const zugaenge = new WeakMap<FastifyRequest, BeobachteterZugang>();

function scopeFamilie(scope: string | null | undefined): string {
  if (!scope) return 'ohne';
  for (const praefix of SCOPE_PRAEFIXE) {
    if (scope === praefix || scope.startsWith(praefix + ':')) return praefix + ':*';
  }
  if (scope === 'mcp:tools' || scope === 'ui:tray') return scope;
  return 'sonstige';
}

export function merkeAuthScope(request: FastifyRequest, row: { kind: string; scope: string | null }): void {
  zugaenge.set(request, { art: row.kind, scope: scopeFamilie(row.scope) });
}

export function merkeAuthAusgabe(request: FastifyRequest, scope: string): void {
  const zugang = zugaenge.get(request) ?? { art: 'totp', scope: 'ohne' };
  zugaenge.set(request, { ...zugang, ausgabe: scopeFamilie(scope) });
}

function mcpKategorie(route: string, method: string, body: unknown): string | undefined {
  if (method !== 'POST' || (route !== '/' && route !== '/mcp' && route !== '/mcp/messages')) return undefined;
  const istAsset = (nachricht: unknown): boolean => {
    const n = nachricht as { method?: unknown; params?: { name?: unknown } } | null;
    return n?.method === 'tools/call' && n.params?.name === 'asset_intel';
  };
  return (Array.isArray(body) ? body.some(istAsset) : istAsset(body)) ? 'asset_intel' : 'mcp';
}

/** Vorläufige Kandidaten der engeren Daemon-Liste, ausschließlich für den Audit-Bericht. */
function daemonKandidat(route: string): boolean {
  return route.startsWith('/api/daemon/')
    || route.startsWith('/api/project-init/restore/')
    || route.startsWith('/api/project-init/host-loesen/')
    || route.startsWith('/api/project-init/projekt-loeschen/')
    || route === '/api/intern/daemon/befehle'
    || route === '/api/intern/daemon/antwort'
    || route === '/api/claude/pre-tool-use';
}

interface Gruppe extends BeobachteterZugang {
  methode: string;
  route: string;
  mcp?: string;
  daemon_kandidat?: boolean;
  anzahl: number;
}

export function registriereAuthScopeBeobachtung(app: FastifyInstance): void {
  const gruppen = new Map<string, Gruppe>();
  let verworfen = 0;
  let seit: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lauf: Promise<void> | undefined;

  function plane(): void {
    if (timer || lauf) return;
    timer = setTimeout(() => {
      timer = undefined;
      void schreiben();
    }, INTERVALL_MS);
    timer.unref();
  }

  function erfasse(request: FastifyRequest): void {
    const zugang = zugaenge.get(request);
    if (!zugang) return;
    zugaenge.delete(request);
    const route = request.is404 ? '(keine Route)' : (request.routeOptions.url ?? '(keine Route)');
    const methode = request.method;
    const mcp = mcpKategorie(route, methode, request.body);
    const daemon_kandidat = zugang.scope === 'daemon:*' ? daemonKandidat(route) : undefined;
    const merkmale = { ...zugang, methode, route, mcp, daemon_kandidat };
    const key = JSON.stringify(merkmale);
    const gruppe = gruppen.get(key);
    if (gruppe) {
      gruppe.anzahl++;
    } else if (gruppen.size < MAX_GRUPPEN) {
      gruppen.set(key, { ...merkmale, anzahl: 1 });
    } else {
      verworfen++;
    }
    seit ??= new Date().toISOString();
    plane();
  }

  async function schreiben(): Promise<void> {
    if (lauf) return lauf;
    if (!gruppen.size) return;
    const snapshot = [...gruppen.values()];
    const fenster = { seit, bis: new Date().toISOString() };
    const ueberlauf = verworfen;
    gruppen.clear();
    seit = undefined;
    verworfen = 0;
    lauf = (async () => {
      const schalter = await leseProfilProduktSchalter('auth_scope_beobachtung');
      if (!schalter.aktiv) return;
      for (let i = 0; i < snapshot.length; i += GRUPPEN_PRO_AUDIT) {
        const result = JSON.stringify({ ...fenster, ...(i === 0 && ueberlauf ? { ueberlauf } : {}),
          gruppen: snapshot.slice(i, i + GRUPPEN_PRO_AUDIT) });
        await logToolCall({ source: 'cloud', tool: 'auth', action: 'scope_beobachtung', ok: true, result });
      }
    })();
    try { await lauf; }
    catch (error) { app.log.warn({ err: error }, 'Auth-Scope-Beobachtung konnte nicht geschrieben werden'); }
    finally { lauf = undefined; if (gruppen.size) plane(); }
  }

  // preHandler erfasst auch übernommene Streams. onResponse deckt vorzeitig
  // beendete und die separat authentifizierenden öffentlichen Auth-Routen ab.
  app.addHook('preHandler', async (request: FastifyRequest) => { erfasse(request); });
  app.addHook('onResponse', async (request: FastifyRequest) => { erfasse(request); });
  app.addHook('onClose', async () => {
    if (timer) { clearTimeout(timer); timer = undefined; }
    if (lauf) await lauf.catch(() => undefined);
    await schreiben();
    if (timer) clearTimeout(timer);
  });
}
