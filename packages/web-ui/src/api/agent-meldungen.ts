/** P30-T9: GET /api/anbindungen/meldungen und POST …/:id/erledigt (rest-api routes/anbindungen.ts). */
import { apiFetch } from './auth';
import type { MeldungenStand } from '../components/agent-meldungen-logik';

export async function ladeMeldungen(): Promise<MeldungenStand> {
  const r = await apiFetch('/api/anbindungen/meldungen');
  const d = await r.json().catch(() => null) as (MeldungenStand & { success?: boolean }) | null;
  if (!r.ok || !d || d.success === false) throw new Error('HTTP ' + r.status);
  return d;
}

export async function erledigeMeldung(id: string): Promise<void> {
  const r = await apiFetch('/api/anbindungen/meldungen/' + encodeURIComponent(id) + '/erledigt', { method: 'POST' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
}
