import { getPool } from '../db/client.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import { ProfilVerwaltungFehler, pflichtText, pruefeProfilVerwalter } from './agent-profil-verwalter.js';
import type { AusweisAkteur } from './agent-profil-vertrag.js';

export const ABO_API_WECHSEL_FUNKTION = 'abo_limit_api_wechsel' as const;
export const ABO_API_WECHSEL_AKTEUR = 'abo-limit-api-wechsel';

export const ABO_KETTE_CLIS = ['claude', 'codex', 'agy'] as const;
export type AboKetteCli = typeof ABO_KETTE_CLIS[number];
export const ABO_KETTE_PROVIDER: Record<AboKetteCli, string> = { claude: 'anthropic', codex: 'openai', agy: 'antigravity' };

function ketteName(project: string): string { return 'abo_kette_cli_reihenfolge:' + project; }
function istCliReihenfolge(wert: unknown): wert is AboKetteCli[] {
  return Array.isArray(wert) && wert.length <= ABO_KETTE_CLIS.length && new Set(wert).size === wert.length
    && wert.every(rt => (ABO_KETTE_CLIS as readonly unknown[]).includes(rt));
}
export async function leseAboKette(project: string) {
  const schalter = await leseProfilProduktSchalter('abo_kette', project);
  const aktiv = schalter.aktiv && !schalter.letzter_fehler;
  const r = await getPool().query<{ wert: unknown }>(
    'SELECT wert FROM runtime_ueberwachung_einstellungen WHERE name=$1', [ketteName(project)]);
  const wert = r.rows[0]?.wert;
  return { ...schalter, aktiv, reihenfolge: istCliReihenfolge(wert) ? wert : [...ABO_KETTE_CLIS],
    reihenfolge_quelle: istCliReihenfolge(wert) ? 'einstellung' : 'standard' };
}
export async function setzeAboKetteReihenfolge(project: string, wert: unknown, grund: unknown, akteur: AusweisAkteur) {
  const wer = await pruefeProfilVerwalter(akteur, project);
  const anlass = pflichtText(grund, 'grund_fehlt', 10, 500);
  if (!istCliReihenfolge(wert)) throw new ProfilVerwaltungFehler('abo_cli_reihenfolge_ungueltig');
  await getPool().query(`INSERT INTO runtime_ueberwachung_einstellungen(name,wert,grund,gesetzt_von,setter_identity_id)
    VALUES($1,$2::jsonb,$3,$4,$5) ON CONFLICT(name) DO UPDATE SET wert=EXCLUDED.wert,grund=EXCLUDED.grund,
    gesetzt_von=EXCLUDED.gesetzt_von,setter_identity_id=EXCLUDED.setter_identity_id,gesetzt_am=NOW()`,
    [ketteName(project),JSON.stringify(wert),anlass,wer.wer,wer.actor_identity_id]);
  return leseAboKette(project);
}

function fallbackName(project: string): string { return 'abo_limit_api_modell:' + project; }

export async function leseAboApiFallback(project: string) {
  const [schalter, wert] = await Promise.all([
    leseProfilProduktSchalter(ABO_API_WECHSEL_FUNKTION, project),
    getPool().query<{ wert: string; gesetzt_von: string; gesetzt_am: Date }>(
      'SELECT wert, gesetzt_von, gesetzt_am FROM runtime_ueberwachung_einstellungen WHERE name=$1', [fallbackName(project)]),
  ]);
  const eingestellt = wert.rows[0];
  return { aktiv: schalter.aktiv && !schalter.letzter_fehler, quelle: schalter.quelle,
    modell: typeof eingestellt?.wert === 'string' ? eingestellt.wert : null, gesetzt_von: eingestellt?.gesetzt_von ?? null,
    gesetzt_am: eingestellt?.gesetzt_am ?? null };
}

export async function setzeAboApiFallback(project: string, modell: unknown, grund: unknown, akteur: AusweisAkteur) {
  const wer = await pruefeProfilVerwalter(akteur, project);
  const anlass = pflichtText(grund, 'grund_fehlt', 10, 500);
  if (modell !== null && (typeof modell !== 'string' || !modell.trim() || modell.length > 128)) {
    throw new ProfilVerwaltungFehler('api_fallback_modell_ungueltig');
  }
  if (typeof modell === 'string') {
    const { leseApiModelle } = await import('./api-agent-dienst.js');
    if (!(await leseApiModelle()).some(m => m.alias === modell.trim())) {
      throw new ProfilVerwaltungFehler('modell_unbekannt');
    }
  }
  await getPool().query(`INSERT INTO runtime_ueberwachung_einstellungen(name,wert,grund,gesetzt_von,setter_identity_id)
    VALUES($1,$2::jsonb,$3,$4,$5) ON CONFLICT(name) DO UPDATE SET wert=EXCLUDED.wert,grund=EXCLUDED.grund,
    gesetzt_von=EXCLUDED.gesetzt_von,setter_identity_id=EXCLUDED.setter_identity_id,gesetzt_am=NOW()`,
    [fallbackName(project),JSON.stringify(typeof modell === 'string' ? modell.trim() : null),anlass,wer.wer,wer.actor_identity_id]);
  return leseAboApiFallback(project);
}

export async function leseAgentAboReset(identityId: string): Promise<number | null> {
  const r = await getPool().query<{ reset_ms: string | null }>(
    "SELECT COALESCE(startrezept->'abo_kette'->'ursprung'->>'reset_ms', startrezept->'abo_limit'->>'reset_ms') AS reset_ms FROM agent_identitaeten WHERE id=$1", [identityId]);
  return r.rows[0]?.reset_ms ? Number(r.rows[0].reset_ms) : null;
}
import { meldeAboLimitHinweis } from './agent-meldungen.js';
import { WRAPPER_ZIEL_SQL } from './runtime-daemon-zugang.js';
import { HAUPTAGENT_PROJEKT } from './virtuelle-projekte.js';
import { leseRuntimeUeberwachungWerte, resetZeitMs } from './runtime-ueberwachung.js';

const ANBIETER = ABO_KETTE_PROVIDER;

export async function meldeAgentAboLimit(e: {
  identity_id: string; project: string; agent: string; runtime: string; status: 'rejected' | 'allowed'; resets_at?: unknown;
}): Promise<{ limit: boolean; resets_at: string | null }> {
  if (!Object.hasOwn(ANBIETER, e.runtime)) return { limit: false, resets_at: null };
  const provider = ANBIETER[e.runtime as keyof typeof ANBIETER];
  const pool = getPool();
  const ziel = (await pool.query<{ runtime: string | null; modell: string | null; wrapper_pid: number | null }>(
    `SELECT COALESCE(${WRAPPER_ZIEL_SQL}, CASE WHEN i.project=$5 AND i.rolle='main' THEN
      (SELECT r.runtime FROM agent_runtime_instances r WHERE r.runtime=$6 AND r.assigned_to_main) END) AS runtime,
      w.model AS modell, w.wrapper_pid FROM agent_identitaet_wrapper_status w
      JOIN agent_identitaeten i ON i.id = w.identity_id AND i.project = w.project
      WHERE i.id=$1 AND i.project=$2 AND i.agent_id=$3 AND i.status='aktiv'
        AND w.provider=$4 AND w.status IN ('running','idle')`, [e.identity_id,e.project,e.agent,provider,HAUPTAGENT_PROJEKT,e.runtime])).rows[0];
  if (!ziel?.runtime || !['claude','codex'].includes(ziel.runtime)) return { limit: false, resets_at: null };
  if (e.status === 'allowed') {
    await pool.query(`UPDATE agent_identitaeten
      SET startrezept = CASE WHEN startrezept->'api_lauf_wahl'->>'wer' = $4
        THEN jsonb_set(startrezept,'{abo_limit,reset_ms}',to_jsonb($5::bigint),false) ELSE startrezept - 'abo_limit' END
      WHERE id=$1 AND project=$2 AND startrezept->'abo_limit'->>'provider' = $3`,
      [e.identity_id,e.project,provider,ABO_API_WECHSEL_AKTEUR,Date.now()]);
    return { limit: false, resets_at: null };
  }

  const jetzt = Date.now();
  const gemeldet = resetZeitMs(e.resets_at);
  const ende = gemeldet && gemeldet > jetzt && gemeldet <= jetzt + 31 * 86400_000 ? gemeldet
    : jetzt + (await leseRuntimeUeberwachungWerte()).kontingent_ohne_reset_minuten * 60_000;
  const r = await pool.query(`UPDATE agent_identitaeten
    SET startrezept = jsonb_set(COALESCE(startrezept,'{}'::jsonb),'{abo_limit}',$4::jsonb,true)
    WHERE id=$1 AND project=$2 AND status='aktiv' AND (startrezept->'abo_limit'->>'provider' IS DISTINCT FROM $3
      OR COALESCE((startrezept->'abo_limit'->>'reset_ms')::bigint,0) <= $5) RETURNING id`,
    [e.identity_id,e.project,provider,JSON.stringify({ provider, runtime: ziel.runtime, modell: ziel.modell, reset_ms: ende, wrapper_pid: ziel.wrapper_pid }),jetzt]);
  if (r.rows.length) await meldeAboLimitHinweis(e.project,e.agent,new Date(ende).toISOString());
  const gespeichert = (await pool.query<{ reset_ms: string | null }>(
    "SELECT startrezept->'abo_limit'->>'reset_ms' AS reset_ms FROM agent_identitaeten WHERE project=$1 AND id=$2",
    [e.project,e.identity_id])).rows[0]?.reset_ms;
  return { limit: !!gespeichert, resets_at: gespeichert ? new Date(Number(gespeichert)).toISOString() : null };
}
