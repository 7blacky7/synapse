/** P35-T45: Modellgenauer Kosten- und Aufrufbeleg für den automatischen Abo-Wechsel. */
import { getAufrufZiel, getPoolModel, searchPool, type AufrufZiel, type PoolModel } from '@synapse/core';

export function freierAboKandidat(m: PoolModel): boolean {
  return m.preisbelegNull === 'anbieter' && m.costClass === 'free' && m.allowed && !m.deprecated
    && m.wire === 'openai' && m.capabilities.includes('tools') && !m.cooldownUntil
    && (m.reachability === 'ready' || m.reachability === 'unverified');
}

export function freieAboAntwort(wert: unknown, modell: string): wert is Record<string, unknown> {
  if (!wert || typeof wert !== 'object') return false;
  const r = wert as { error?: unknown; model?: unknown; usage?: { cost?: unknown }; choices?: Array<{
    error?: unknown; finish_reason?: unknown; message?: { role?: unknown };
  }> };
  const auswahl = Array.isArray(r.choices) ? r.choices[0] : undefined;
  return !r.error && r.model === modell && r.usage?.cost === 0 && !!auswahl && !auswahl.error
    && auswahl.finish_reason !== 'error' && auswahl.message?.role === 'assistant';
}

const PROBE_GUELTIG_MS = 60_000;
const PROBE_FEHLER_MS = 30_000;
const MAX_PROBEN = 4;
const proben = new Map<string, { bis: number; ok: Promise<boolean> }>();

export async function freiesAboZiel(ref: string): Promise<AufrufZiel | null> {
  const m = await getPoolModel(ref);
  if (!m || m.ref !== ref || !freierAboKandidat(m)) return null;
  const ziel = await getAufrufZiel(ref);
  return ziel?.ref === ref && ziel.modelId === m.modelId && ziel.wire === 'openai' ? ziel : null;
}

export async function rufeFreiesAboZiel(ziel: AufrufZiel, rumpf: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown> | null> {
  const antwort = await fetch(ziel.url, {
    method: 'POST', headers: ziel.headers, redirect: 'error', signal,
    body: JSON.stringify({ ...rumpf, model: ziel.modelId, stream: false, usage: { include: true } }),
  });
  if (!antwort.ok) {
    await antwort.body?.cancel();
    return null;
  }
  const inhalt: unknown = await antwort.json();
  return freieAboAntwort(inhalt, ziel.modelId) ? inhalt : null;
}

export async function pruefeFreiesAboModell(ref: string): Promise<AufrufZiel | null> {
  const ziel = await freiesAboZiel(ref);
  if (!ziel) return null;
  const jetzt = Date.now();
  for (const [modell, probe] of proben) if (probe.bis <= jetzt) proben.delete(modell);
  let probe = proben.get(ref);
  if (!probe) {
    const ok = rufeFreiesAboZiel(ziel, {
      messages: [{ role: 'user', content: 'ping' }], max_tokens: 1,
    }, AbortSignal.timeout(6000)).then(r => r !== null, () => false);
    const eintrag = { bis: jetzt + PROBE_GUELTIG_MS, ok };
    proben.set(ref, eintrag);
    void ok.then(gueltig => { if (!gueltig) eintrag.bis = jetzt + PROBE_FEHLER_MS; });
    probe = eintrag;
  }
  return (await probe.ok) ? ziel : null;
}

export async function waehleFreiesAboModell(): Promise<{ ref: string | null; kandidaten: Array<{ ref: string; grund: string }> }> {
  const kandidaten: Array<{ ref: string; grund: string }> = [];
  const pool = await searchPool({ cost: 'free', capabilities: ['tools'], limit: 200 });
  const geeignet: PoolModel[] = pool.models.filter(freierAboKandidat);
  for (let von = 0; von < geeignet.length; von += MAX_PROBEN) {
    const gruppe = geeignet.slice(von, von + MAX_PROBEN);
    const geprueft: Array<AufrufZiel | null> = await Promise.all(gruppe.map(m => pruefeFreiesAboModell(m.ref)));
    for (const [i, ziel] of geprueft.entries()) {
      kandidaten.push({ ref: gruppe[i].ref, grund: ziel ? 'kosten_null_und_probe_ok' : 'modellprobe_ohne_kostenbeleg' });
    }
    const erster = geprueft.find(ziel => ziel !== null);
    if (erster) return { ref: erster.ref, kandidaten };
  }
  return { ref: null, kandidaten };
}
