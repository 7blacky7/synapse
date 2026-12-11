/**
 * P29-T2 (User 11.12.2026, Memory regel-koordinator-darf-api-freigaben-und-schalter-setzen): der KOORDINATOR darf die
 * Modellliste des globalen API-Budgets aendern - nicht die Budget-Hoehe.
 *   Wer: nur eine aktive Identitaet mit Ausweis, rolle koordinator, im Projekt API_BUDGET_VERWALTER_PROJEKT. Kein Legacy-Koordinator
 *     (Rolle aus dem Namen ist selbst behauptet), kein Koordinator anderer Projekte (das Budget gilt account-weit), keine Agenten.
 *   Was: nur erlaubte_modelle eines BESTEHENDEN Budgets. grenze_usd/zeitraum/reset_tag duerfen fehlen oder muessen unveraendert
 *     sein; das erste Budget, jede Aenderung der Hoehe und das Entfernen bleiben beim User.
 *   Protokoll: gesetzt_von 'koordinator:<agent_id>', setter_identity_id, dazu agent_identitaet_audit 'api_budget_modelle' (alt/neu).
 */
import { getPool } from '../db/client.js';
import { ProfilVerwaltungFehler } from './agent-profil-verwalter.js';
import type { AusweisAkteur } from './agent-profil-vertrag.js';

export const API_BUDGET_VERWALTER_PROJEKT = 'synapse' as const;

export interface BudgetKoordinator { identity_id: string; agent_id: string }

/** Aktive Koordinator-Identitaet des Verwalterprojekts, sonst null. */
export async function verwalterKoordinator(identityId: string): Promise<BudgetKoordinator | null> {
  const r = await getPool().query<BudgetKoordinator>(
    "SELECT id::text AS identity_id, agent_id FROM agent_identitaeten WHERE id=$1 AND project=$2 AND status='aktiv' AND rolle='koordinator'",
    [identityId, API_BUDGET_VERWALTER_PROJEKT]);
  return r.rows[0] ?? null;
}

export async function budgetKoordinator(akteur: AusweisAkteur | null): Promise<BudgetKoordinator | null> {
  return akteur?.art === 'identitaet' ? verwalterKoordinator(akteur.principal.identity_id) : null;
}

/** P29-T2: Protokoll, wenn der Koordinator eine Runtime-Konfiguration uebernommen hat. */
export async function protokolliereRuntimeConfig(k: BudgetKoordinator, runtime: string, neu: { rootPath: string; image: string }): Promise<void> {
  await getPool().query(
    "INSERT INTO agent_identitaet_audit (identity_id, wer, aktion, neu, grund) VALUES ($1,$2,'runtime_config_uebernahme',$3::jsonb,$4)",
    [k.identity_id, k.agent_id, JSON.stringify({ runtime, ...neu }), 'P29-T2: vorhandenen Runtime-Container uebernommen']);
}

export async function schreibeBudgetModelleAlsKoordinator(
  k: BudgetKoordinator, modelle: string[], grund: string,
  wunsch: { grenze_usd?: unknown; zeitraum?: unknown; reset_tag?: unknown },
): Promise<void> {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const alt = (await c.query<{ grenze_usd: string; zeitraum: string; reset_tag: number; erlaubte_modelle: string[] }>(
      'SELECT grenze_usd, zeitraum, reset_tag, erlaubte_modelle FROM api_agent_budget WHERE id = 1 FOR UPDATE')).rows[0];
    if (!alt) throw new ProfilVerwaltungFehler('recht_fehlt', { grund: 'Das erste API-Budget setzt nur der User' });
    const abweichend = [
      ['grenze_usd', wunsch.grenze_usd, Number(alt.grenze_usd)],
      ['zeitraum', wunsch.zeitraum, alt.zeitraum],
      ['reset_tag', wunsch.reset_tag, alt.reset_tag],
    ].filter(([, neu, bisher]) => neu !== undefined && neu !== null && neu !== bisher).map(([name]) => name);
    if (abweichend.length) {
      throw new ProfilVerwaltungFehler('recht_fehlt', { grund: 'Budget-Hoehe, Zeitraum und Reset-Tag aendert nur der User', abweichend });
    }
    await c.query(
      'UPDATE api_agent_budget SET erlaubte_modelle=$1::text[], grund=$2, gesetzt_von=$3, setter_identity_id=$4, gesetzt_am=NOW() WHERE id = 1',
      [modelle, grund, 'koordinator:' + k.agent_id, k.identity_id]);
    await c.query(
      "INSERT INTO agent_identitaet_audit (identity_id, wer, aktion, alt, neu, grund) VALUES ($1,$2,'api_budget_modelle',$3::jsonb,$4::jsonb,$5)",
      [k.identity_id, k.agent_id, JSON.stringify({ erlaubte_modelle: alt.erlaubte_modelle }), JSON.stringify({ erlaubte_modelle: modelle }), grund]);
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    c.release();
  }
}
