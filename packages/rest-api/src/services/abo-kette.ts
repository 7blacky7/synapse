/** P35-T45: Abo-Ziele in derselben nachgewiesenen Container-Generation. */
import { ABO_KETTE_PROVIDER, CLI_CONTAINER_STANDARD, agyTransport, getPool, leseUeberwachungStaende,
  pruefeCliAnbindung, type AboKetteCli } from '@synapse/core';
import type { RuntimeStatus } from './agent-runtime/types.js';
import { leseRuntimeOrt, type RuntimeOrt } from './agent-runtime/knoten-zugriff.js';
import { leseAgyModelleFuerAbo } from './agent-runtime/cli-agy-modelle.js';
import { runtimeZugriff } from './agent-runtime/container-zugriff.js';
import { pruefeAgyAnmeldungFuerAbo } from './agent-runtime/cli-container-zustand.js';

type Transport = 'claude' | 'codex';
export interface AboKetteDienste {
  status(runtime: Transport): Promise<RuntimeStatus>;
  modell(runtime: Transport): Promise<string>;
}
export type AboKandidat = { runtime: AboKetteCli; modell: string | null; zustand: string; limit_bis?: number };
export interface AboSignal {
  provider: string; runtime: string; modell: string | null; reset_ms: number; wrapper_pid?: number; rueck_eingaenge?: string[];
}
export interface AboKetteStand {
  ursprung: AboSignal;
  rezept: Record<string, unknown>;
  limits: Partial<Record<string, number>>;
  ziel?: { runtime: AboKetteCli; modell: string; pid: number };
  vorgemerkt?: { runtime: AboKetteCli; modell: string; rueckkehr?: true };
}

export function gleicherCliContainer(von: RuntimeStatus | null, nach: RuntimeStatus | null,
  vonOrt: RuntimeOrt | null, nachOrt: RuntimeOrt | null): boolean {
  return !!von?.container.id && !!vonOrt && !!nachOrt && nach?.container.id === von.container.id
    && von.container.name === CLI_CONTAINER_STANDARD && nach.container.name === von.container.name
    && vonOrt.ort === nachOrt.ort && vonOrt.knoten_id === nachOrt.knoten_id;
}

export function bewerteAboKandidat(e: { gleich: boolean; status: string | undefined; installiert: boolean | undefined;
  angemeldet: boolean; reset: number; jetzt: number }): string {
  if (!e.gleich) return 'anderer_container_oder_unbekannt';
  if (e.status !== 'running') return 'container_aus';
  if (!e.installiert) return 'cli_nicht_installiert';
  if (!e.angemeldet) return 'nicht_angemeldet';
  if (e.reset > e.jetzt) return 'abo_limit';
  return 'frei';
}

export async function findeAboKandidaten(e: { project: string; quelle: string; reihenfolge: AboKetteCli[];
  limits: AboKetteStand['limits']; jetzt: number; dienste: AboKetteDienste; rueckkehrModell?: string }): Promise<AboKandidat[]> {
  if (e.quelle !== 'claude' && e.quelle !== 'codex') return [];
  const [claude, codex, claudeOrt, codexOrt, kontingent, meldungen] = await Promise.all([
    e.dienste.status('claude').catch(() => null), e.dienste.status('codex').catch(() => null),
    leseRuntimeOrt('claude'), leseRuntimeOrt('codex'), leseUeberwachungStaende(),
    getPool().query(
      `SELECT startrezept->'abo_limit'->>'provider' AS provider, MAX((startrezept->'abo_limit'->>'reset_ms')::bigint)::text AS bis
        FROM agent_identitaeten WHERE status='aktiv' AND start_ort='container' AND startrezept ? 'abo_limit'
        GROUP BY 1`),
  ]);
  const staende = { claude, codex }, orte = { claude: claudeOrt, codex: codexOrt };
  const aktuelleLimits = new Map<string, number>((meldungen.rows as Array<{ provider: string; bis: string }>)
    .map(m => [m.provider, Number(m.bis)]));
  const auswahl: AboKandidat[] = [];
  for (const runtime of e.reihenfolge) {
    // Die vorhandene AGY-Anmeldeprobe gilt für den lokalen Claude-Zugang zum gemeinsamen Container.
    const rt = runtime === 'agy' ? await agyTransport(e.project).catch(() => null) : runtime;
    const transport: Transport | null = rt === 'claude' ? 'claude' : rt === 'codex' ? 'codex' : null;
    if (!transport) { auswahl.push({ runtime, modell: null, zustand: 'cli_nicht_verfuegbar' }); continue; }
    const stand = staende[transport];
    const gleich = gleicherCliContainer(staende[e.quelle], stand, orte[e.quelle], orte[transport]);
    const provider = ABO_KETTE_PROVIDER[runtime];
    const bis = Math.max(e.limits[provider] ?? 0, aktuelleLimits.get(provider) ?? 0,
      runtime === 'agy' ? 0 : Date.parse(kontingent[runtime].kontingent_bis ?? '') || 0);
    const agyGleicherZugang = runtime === 'agy' && gleich
      && gleicherCliContainer(claude, stand, claudeOrt, orte[transport]) && stand?.container.status === 'running';
    const angemeldet = runtime === 'agy'
      ? agyGleicherZugang && (await pruefeAgyAnmeldungFuerAbo().catch(() => 'unbekannt')) === 'ja'
      : stand?.authentication.status === 'authenticated';
    let zustand = bewerteAboKandidat({ gleich, status: stand?.container.status,
      installiert: runtime === 'agy' ? true : stand?.installed, angemeldet, reset: bis, jetzt: e.jetzt });
    let modell: string | null = null;
    if (zustand === 'frei') {
      const agyZugriff = runtime === 'agy' && !e.rueckkehrModell ? runtimeZugriff('claude') : null;
      const moegliche = e.rueckkehrModell ? [e.rueckkehrModell] : runtime === 'agy'
        ? (agyZugriff ? await leseAgyModelleFuerAbo(agyZugriff) : []).map(m => 'agy/' + m.id)
        : [await e.dienste.modell(transport).catch(() => null)];
      for (const m of moegliche) {
        if (m && await pruefeCliAnbindung(runtime, m).then(() => true, () => false)) { modell = m; break; }
      }
      if (!modell) zustand = 'kein_freigegebenes_modell';
    }
    auswahl.push({ runtime, modell, zustand, ...(bis > e.jetzt ? { limit_bis: bis } : {}) });
  }
  return auswahl;
}
