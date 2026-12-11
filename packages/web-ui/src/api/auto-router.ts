/** P30-T8: GET/PUT /api/anbindungen/router/:identity_id (rest-api routes/anbindungen.ts). */
import { apiFetch } from './auth';
import { routerFehler, type RouterRegeln, type RouterStand, type RouterStufe } from '../components/auto-router-logik';

async function router(identityId: string, init?: RequestInit): Promise<RouterStand> {
  const r = await apiFetch('/api/anbindungen/router/' + encodeURIComponent(identityId), init);
  const d = await r.json().catch(() => null) as { success?: boolean; router?: RouterStand; error?: { code?: string; message?: string } } | null;
  if (!r.ok || !d?.router) throw new Error(routerFehler(d?.error?.code ?? '', d?.error?.message ?? 'HTTP ' + r.status));
  return d.router;
}

export const ladeRouter = (identityId: string) => router(identityId);
export const speichereRouter = (identityId: string, e: { aktiv: boolean; kette: RouterStufe[]; regeln: RouterRegeln }) =>
  router(identityId, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ aktiv: e.aktiv, regeln: e.regeln, kette: e.kette.map((s) => ({ anbieter: s.anbieter, modell: s.modell })) }) });
