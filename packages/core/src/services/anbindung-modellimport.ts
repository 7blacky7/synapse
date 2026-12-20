/** P30-T4: Synchronisiert den API-Katalog unter dem Lock des Anbindungsabgleichs. */
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { ANBINDUNG_API_ANBIETER } from './anbindung-freigaben.js';

export interface AbgleichKatalogModell {
  id: string;
  kontext?: number | null;
  ausgabelimit?: number | null;
  eingabe?: number | null;
  ausgabe?: number | null;
}

type Anbieter = typeof ANBINDUNG_API_ANBIETER[number];
export type AbgleichKataloge = Partial<Record<Anbieter, AbgleichKatalogModell[]>>;

const praefixe = { 'anthropic-api': 'api-', 'openrouter-api': 'or-', 'venice-api': 'vn-', 'deepseek-api': 'ds-', 'google-api': 'gg-', 'ollama-api': 'ollama-' };
const preisQuellen: Partial<Record<Anbieter, string>> = { 'openrouter-api': 'openrouter-katalog:api-v1-models', 'venice-api': 'venice-katalog:models' };

function aliasVorschlag(anbieter: Anbieter, id: string): string {
  const name = (id.split('/').pop() ?? id).toLowerCase().replace(/^(claude|deepseek)-(?=.+)/,
    (praefix) => (anbieter === 'anthropic-api' && praefix === 'claude-') || (anbieter === 'deepseek-api' && praefix === 'deepseek-') ? '' : praefix);
  return praefixe[anbieter] + (name.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 160) || 'modell');
}

function tokenwert(n?: number | null): number | null {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
}

function preiswert(n?: number | null): number | null {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < 999999.99995 ? n : null;
}

export async function synchronisiereAbgleichKatalog(c: PoolClient, anbieter: Anbieter, katalog: readonly AbgleichKatalogModell[]) {
  // Leere und fehlerhafte Listen duerfen keine bestehenden Modelle als weggefallen markieren.
  if (!katalog.length || katalog.some(m => !m.id.trim() || m.id.includes('\0'))) throw new Error('katalog_format');

  const registry = (await c.query<{ alias: string; full_id: string; provider: string; anbieter_fehlt_seit: Date | null }>(
    'SELECT alias, full_id, provider, anbieter_fehlt_seit FROM model_registry ORDER BY alias')).rows;
  const belegt = new Set(registry.map(m => m.alias));
  const eigene = registry.filter(m => m.provider === anbieter);
  const bekannt = new Set(eigene.map(m => m.full_id));
  const modelle = new Map(katalog.map(m => [m.id, m]));
  const neu = [];
  for (const id of [...modelle.keys()].sort()) {
    if (bekannt.has(id)) continue;
    const basis = aliasVorschlag(anbieter, id);
    let alias = basis;
    for (let kollision = 1; belegt.has(alias); kollision++) {
      const suffix = createHash('sha256').update(id + ':' + kollision).digest('hex').slice(0, 12);
      alias = basis + '-' + suffix;
    }
    belegt.add(alias);
    neu.push({ alias, id });
  }

  const werte = [...modelle.values()].map(m => ({
    id: m.id, kontext: tokenwert(m.kontext), ausgabelimit: tokenwert(m.ausgabelimit),
    eingabe: preiswert(m.eingabe), ausgabe: preiswert(m.ausgabe),
  }));
  const daten = 'jsonb_to_recordset($2::jsonb) AS k(id text, kontext integer, ausgabelimit integer, eingabe numeric, ausgabe numeric)';
  const gegenwart = eigene.filter(m => modelle.has(m.full_id) || (anbieter === 'anthropic-api' &&
    [...modelle.keys()].some(id => id.startsWith(m.full_id + '-') && /-\d{8}$/.test(id))));

  const angelegt = (await c.query<{ alias: string; full_id: string }>(
    `WITH neue_modelle AS (
      INSERT INTO model_registry (alias, full_id, provider, context_window, output_limit, runtime_binary, runtime_path,
        corridor_min, corridor_max, pricing_input_usd_per_mtok, pricing_output_usd_per_mtok)
      SELECT n.alias, k.id, $1, k.kontext, k.ausgabelimit, 'node', '@synapse/agents/api-worker',
        CASE WHEN k.kontext >= 1000000 THEN 80 ELSE 73 END, CASE WHEN k.kontext >= 1000000 THEN 97 ELSE 88 END, k.eingabe, k.ausgabe
      FROM ${daten} JOIN jsonb_to_recordset($3::jsonb) AS n(alias text, id text) USING (id)
      ON CONFLICT (alias) DO NOTHING RETURNING alias, full_id
    ), sperren AS (
      INSERT INTO anbindung_freigaben (anbieter, modell, frei, grund, gesetzt_von)
      SELECT $1, alias, false, 'Neu im Anbieter-Katalog', 'anbindung-abgleich' FROM neue_modelle
      ON CONFLICT (anbieter, modell) DO UPDATE SET frei = false, grund = EXCLUDED.grund,
        gesetzt_von = EXCLUDED.gesetzt_von, gesetzt_am = EXCLUDED.gesetzt_am
    )
    SELECT alias, full_id FROM neue_modelle`, [anbieter, JSON.stringify(werte), JSON.stringify(neu)])).rows;

  await c.query(`UPDATE model_registry AS m SET
      context_window = COALESCE(k.kontext, m.context_window),
      output_limit = CASE WHEN $1 = 'openrouter-api' THEN COALESCE(k.ausgabelimit, m.output_limit)
                          ELSE COALESCE(m.output_limit, k.ausgabelimit) END,
      pricing_input_usd_per_mtok = COALESCE(k.eingabe, m.pricing_input_usd_per_mtok),
      pricing_output_usd_per_mtok = COALESCE(k.ausgabe, m.pricing_output_usd_per_mtok),
      updated_at = NOW()
    FROM ${daten} WHERE m.provider = $1 AND m.full_id = k.id
      AND (k.kontext IS NOT NULL OR k.ausgabelimit IS NOT NULL OR k.eingabe IS NOT NULL OR k.ausgabe IS NOT NULL)`,
  [anbieter, JSON.stringify(werte)]);

  const da = new Set(gegenwart.map(m => m.alias).concat(angelegt.map(m => m.alias)));
  const fehlt = eigene.filter(m => !da.has(m.alias));
  await c.query(`UPDATE model_registry SET anbieter_fehlt_seit = CASE WHEN alias = ANY($2::text[]) THEN NULL ELSE NOW() END
    WHERE provider = $1 AND ((alias = ANY($2::text[]) AND anbieter_fehlt_seit IS NOT NULL)
                         OR (alias = ANY($3::text[]) AND anbieter_fehlt_seit IS NULL))`, [anbieter, [...da], fehlt.map(m => m.alias)]);

  const quelle = preisQuellen[anbieter];
  if (quelle) {
    await c.query(`INSERT INTO api_modell_preisstand (alias, quelle, eingabe_usd_mtok, ausgabe_usd_mtok, context_window, stand)
      SELECT m.alias, $3, k.eingabe, k.ausgabe, k.kontext, NOW()
      FROM ${daten} JOIN model_registry m ON m.full_id = k.id AND m.provider = $1
      WHERE k.eingabe IS NOT NULL AND k.ausgabe IS NOT NULL
      ON CONFLICT (alias) DO UPDATE SET quelle = EXCLUDED.quelle, eingabe_usd_mtok = EXCLUDED.eingabe_usd_mtok,
        ausgabe_usd_mtok = EXCLUDED.ausgabe_usd_mtok, context_window = EXCLUDED.context_window, stand = EXCLUDED.stand`,
    [anbieter, JSON.stringify(werte), quelle]);
  }

  return { angelegt: angelegt.length, neu_fehlend: fehlt.filter(m => !m.anbieter_fehlt_seit).length,
    wieder_da: gegenwart.filter(m => m.anbieter_fehlt_seit).length, fehlen: [...new Set(fehlt.map(m => m.full_id))] };
}
