/**
 * P30-T2 (User 11.12.2026, thought fe3f7771; Vorschlag 0d1a8b64, GO Channel 44397): FUEHRENDE QUELLE fuer die Frage "ist dieses
 * Modell freigeschaltet" - account-weit, ueber CLI und API, ohne Projektbezug.
 *
 * REGEL (bewerteAnbindung): Anbieter-Zeile ('*') AUS sperrt alles; sonst gewinnt die Modell-Zeile; sonst Anbieter-Zeile EIN;
 *   sonst der Standard = bisheriges Verhalten (CLI frei; API frei, wenn in api_agent_budget.erlaubte_modelle).
 * WIRKUNG nur mit Produkt-Schalter anbindungen_freigaben (global, Standard AUS; AUS/Lesefehler = Bestand):
 *   freigeschaltet gilt fuer ALLE Agenten aller Projekte; die Freigabe je Identitaet (api_agent_freigaben) ist dann nur noch
 *   Limit (grenze_usd) bzw. Verbot (aktiv=false). Budgetbetrag und Preispflicht bleiben unveraendert.
 * RECHTE (memory regel-koordinator-darf-api-freigaben-und-schalter-setzen, Koordinator-Entscheid Channel 44410): account-weit,
 *   deshalb User oder Koordinator des Projekts synapse; der Hauptagent nur, wo kein Geld fliesst (CLI-Freigaben, Container).
 * DEBUG: GET /api/anbindungen/modelle liefert Schalter mit Quelle und je Modell die Quelle der Entscheidung.
 */
import type { PoolClient } from 'pg';
import { getPool } from '../db/client.js';
import { ProfilVerwaltungFehler, pflichtText } from './agent-profil-verwalter.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';

export const ANBINDUNGEN_FREIGABEN_FUNKTION = 'anbindungen_freigaben' as const;
/** Seite „Anbindungen“ samt Container-Aktionen (Neustart, Logs), global, Standard AUS. */
export const ANBINDUNGEN_SEITE_FUNKTION = 'anbindungen_seite' as const;
// P29-T28 C1: agy (Antigravity) ist dritte Abo-CLI. Sie hat KEINE eigene Runtime (laeuft als cli_id 'agy' im gemeinsamen Container),
// deshalb getrennt: ANBINDUNG_CLI_RUNTIMES = CLIs mit eigenem Driver/Status im Manager. Aufrufer mit manager.driver(rt) duerfen nur diese nutzen
// (rest-api routes/anbindungen.ts filtert agy selbst heraus, C2 linde).
export const ANBINDUNG_CLI_ANBIETER = ['claude', 'codex', 'agy'] as const;
export const ANBINDUNG_CLI_RUNTIMES = ['claude', 'codex'] as const;
/** Praefix der agy-Modelle in Freigaben und Modellwahl: 'agy/<id>' mit der nackten id aus 'agy models' (wie 'codex/<slug>'). */
export const AGY_MODELL_PRAEFIX = 'agy/';
/** Gueltiger agy-Freigabeschluessel: agy/ + id aus a-z0-9 . _ - (bis 80 Zeichen), wie der Parser in core agy-modelle.ts. */
export const AGY_MODELL_SCHLUESSEL = /^agy\/[a-z0-9._-]{1,80}$/;
export const ANBINDUNG_API_ANBIETER = ['anthropic-api', 'openrouter-api', 'deepseek-api', 'venice-api', 'google-api', 'ollama-api'] as const;
export const ANBINDUNG_ALLE_MODELLE = '*';

export interface AnbindungZeile { anbieter: string; modell: string; frei: boolean; grund: string; gesetzt_von: string; gesetzt_am: string }
export type AnbindungQuelle = 'anbieter' | 'modell' | 'standard';
export interface AnbindungSchalterStand { aktiv: boolean; quelle: string; letzter_fehler: string | null }
export type AnbindungAkteur = { art: 'user' } | { art: 'identity'; identity_id: string };

function fehler(code: string, details?: Record<string, unknown>): never { throw new ProfilVerwaltungFehler(code, details); }

export const ANBINDUNGEN_CONTAINER_ANSICHT_FUNKTION = 'anbindungen_container_ansicht' as const;

export async function leseAnbindungSchalter(funktion: typeof ANBINDUNGEN_FREIGABEN_FUNKTION | typeof ANBINDUNGEN_SEITE_FUNKTION | typeof ANBINDUNGEN_CONTAINER_ANSICHT_FUNKTION = ANBINDUNGEN_FREIGABEN_FUNKTION): Promise<AnbindungSchalterStand> {
  const s = await leseProfilProduktSchalter(funktion, null);
  return { aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle, letzter_fehler: s.letzter_fehler };
}

export async function leseAnbindungZeilen(db: Pick<PoolClient, 'query'> = getPool()): Promise<AnbindungZeile[]> {
  const r = await db.query<Omit<AnbindungZeile, 'gesetzt_am'> & { gesetzt_am: Date }>(
    'SELECT anbieter, modell, frei, grund, gesetzt_von, gesetzt_am FROM anbindung_freigaben ORDER BY anbieter, modell');
  return r.rows.map(z => ({ ...z, gesetzt_am: z.gesetzt_am.toISOString() }));
}

export function bewerteAnbindung(
  zeilen: ReadonlyArray<{ anbieter: string; modell: string; frei: boolean }>, anbieter: string, modell: string, standard: boolean,
): { frei: boolean; quelle: AnbindungQuelle } {
  const alle = zeilen.find(z => z.anbieter === anbieter && z.modell === ANBINDUNG_ALLE_MODELLE);
  if (alle && !alle.frei) return { frei: false, quelle: 'anbieter' };
  const einzeln = zeilen.find(z => z.anbieter === anbieter && z.modell === modell);
  if (einzeln) return { frei: einzeln.frei, quelle: 'modell' };
  if (alle) return { frei: true, quelle: 'anbieter' };
  return { frei: standard, quelle: 'standard' };
}

/** Wirksam freigeschaltete API-Aliase. Schalter AUS = genau die Budget-Modellliste (Bestand). */
export async function apiAnbindungStand(
  erlaubte: readonly string[], modelle: ReadonlyArray<{ alias: string; anbieter: string }>,
): Promise<{ schalter: AnbindungSchalterStand; frei: string[]; quellen: Record<string, AnbindungQuelle> }> {
  const schalter = await leseAnbindungSchalter();
  if (!schalter.aktiv) return { schalter, frei: [...erlaubte], quellen: {} };
  const zeilen = await leseAnbindungZeilen();
  const quellen: Record<string, AnbindungQuelle> = {};
  const frei = modelle.filter(m => {
    const b = bewerteAnbindung(zeilen, m.anbieter, m.alias, erlaubte.includes(m.alias));
    quellen[m.alias] = b.quelle;
    return b.frei;
  }).map(m => m.alias);
  return { schalter, frei, quellen };
}

/** Modell-Schluessel einer CLI wie in der Modellwahl (codex: 'codex/<slug>'). */
export function cliModellSchluessel(runtime: string, modell: string): string {
  if (runtime === 'agy') return modell.startsWith(AGY_MODELL_PRAEFIX) ? modell : AGY_MODELL_PRAEFIX + modell;
  return runtime === 'codex' && !modell.startsWith('codex/') ? 'codex/' + modell : modell;
}

/** P30-T7: Wechsel auf ein gesperrtes CLI-Modell abweisen. Ohne runtime entscheidet das Praefix; Schalter AUS = keine Pruefung. */
export async function pruefeCliAnbindung(runtime: unknown, modell: unknown): Promise<void> {
  if (typeof modell !== 'string' || !modell) return;
  // P29-T28: 'agy/<id>' bzw. runtime 'agy' (cli_id) prueft gegen den Anbieter agy.
  const rt = modell.startsWith(AGY_MODELL_PRAEFIX) ? 'agy' : typeof runtime === 'string' && runtime ? runtime : modell.startsWith('codex/') ? 'codex' : 'claude';
  if (!(ANBINDUNG_CLI_ANBIETER as readonly string[]).includes(rt) || !(await leseAnbindungSchalter()).aktiv) return;
  const b = bewerteAnbindung(await leseAnbindungZeilen(), rt, cliModellSchluessel(rt, modell), true);
  if (!b.frei) fehler('modell_nicht_erlaubt', { modell, runtime: rt, anbindung_quelle: b.quelle, hinweis: 'Nicht freigeschaltet: User oder Koordinator geben es unter Anbindungen frei.' });
}

/** Verwaltungsprojekt: nur dessen Koordinator handelt account-weit. */
export const ANBINDUNG_VERWALTUNGS_PROJEKT = 'synapse';

/** User, Koordinator von synapse oder (ohne Geld) Hauptagent; liefert den Namen fuers Protokoll, sonst recht_fehlt. */
export async function pruefeAnbindungRecht(akteur: AnbindungAkteur | null, geld = false): Promise<string> {
  if (akteur?.art === 'user') return 'user';
  if (akteur?.art === 'identity') {
    const r = await getPool().query<{ rolle: string; agent_id: string }>(
      `SELECT rolle, agent_id FROM agent_identitaeten WHERE id = $1 AND status = 'aktiv'
        AND ((rolle = 'koordinator' AND project = $2) OR (rolle = 'main' AND NOT $3::boolean))`,
      [akteur.identity_id, ANBINDUNG_VERWALTUNGS_PROJEKT, geld]);
    if (r.rows[0]) return r.rows[0].rolle + ':' + r.rows[0].agent_id;
  }
  fehler('recht_fehlt', { grund: geld ? 'API-Freigaben (Geld) aendern nur User oder der Koordinator von synapse' : 'Anbindungen verwalten User, Koordinator von synapse oder Hauptagent' });
}

/** Manuelle Eingabe je 1 Mio. Tokens. Positive Aufrufpreise müssen in die Registry-Präzision passen. */
export async function setzeAnbindungModellpreis(
  akteur: AnbindungAkteur | null, e: { modell: unknown; preis_ein?: unknown; preis_aus?: unknown; preis_cache?: unknown; grund?: unknown },
) {
  const von = await pruefeAnbindungRecht(akteur, true);
  const modell = pflichtText(e.modell, 'modell_unbekannt');
  const grund = pflichtText(e.grund, 'grund_fehlt');
  function preis(wert: unknown, feld: string, minimum: number): number {
    if (typeof wert !== 'number' || !Number.isFinite(wert) || wert < minimum || wert >= 999999.99995) {
      fehler('preis_ungueltig', { feld, einheit: 'USD je 1 Mio. Tokens' });
    }
    return Math.round(wert * 10000) / 10000;
  }
  const ein = preis(e.preis_ein, 'preis_ein', 0.0001);
  const aus = preis(e.preis_aus, 'preis_aus', 0.0001);
  const cache = e.preis_cache === undefined || e.preis_cache === null ? null : preis(e.preis_cache, 'preis_cache', 0);
  const r = await getPool().query<{ anbieter: string }>(
    `WITH modell AS (
       UPDATE model_registry SET pricing_input_usd_per_mtok=$2, pricing_output_usd_per_mtok=$3,
         pricing_cache_usd_per_mtok=CASE WHEN $4::boolean THEN $5::numeric ELSE pricing_cache_usd_per_mtok END, updated_at=NOW()
       WHERE alias=$1 AND provider=ANY($6::text[]) AND provider <> 'ollama-api' AND enabled RETURNING alias, provider, context_window
     )
     INSERT INTO api_modell_preisstand (alias, quelle, eingabe_usd_mtok, ausgabe_usd_mtok, context_window, stand, letzter_manueller_grund)
       SELECT alias,$7,$2,$3,context_window,NOW(),$8 FROM modell
     ON CONFLICT (alias) DO UPDATE SET quelle=EXCLUDED.quelle, eingabe_usd_mtok=EXCLUDED.eingabe_usd_mtok,
       ausgabe_usd_mtok=EXCLUDED.ausgabe_usd_mtok, context_window=EXCLUDED.context_window, stand=EXCLUDED.stand,
       letzter_manueller_grund=EXCLUDED.letzter_manueller_grund
     RETURNING (SELECT provider FROM modell) AS anbieter`,
    [modell, ein, aus, e.preis_cache !== undefined, cache, ANBINDUNG_API_ANBIETER, 'manuell:' + von, grund]);
  if (!r.rows[0]) fehler('modell_unbekannt', { modell });
  return { modell, anbieter: r.rows[0].anbieter, preis_ein: ein, preis_aus: aus,
    ...(e.preis_cache !== undefined ? { preis_cache: cache } : {}), grund, gesetzt_von: von };
}

/** frei null = Zeile entfernen (zurueck zum Standard); modell null = ganzer Anbieter. */
export async function setzeAnbindungFreigabe(
  akteur: AnbindungAkteur | null, e: { anbieter: unknown; modell?: unknown; frei: unknown; grund: unknown },
): Promise<{ anbieter: string; modell: string; frei: boolean | null; gesetzt_von: string }> {
  // Alles ausser den Abo-CLIs gilt als Geld (auch ein unbekannter Anbieter: strengere Pruefung zuerst).
  const von = await pruefeAnbindungRecht(akteur, !(ANBINDUNG_CLI_ANBIETER as readonly unknown[]).includes(e.anbieter));
  const erlaubt: readonly string[] = [...ANBINDUNG_CLI_ANBIETER, ...ANBINDUNG_API_ANBIETER];
  const anbieter = typeof e.anbieter === 'string' ? e.anbieter.trim() : '';
  if (!erlaubt.includes(anbieter)) fehler('anbieter_unbekannt', { anbieter, erlaubt });
  const modell = e.modell === null || e.modell === undefined ? ANBINDUNG_ALLE_MODELLE : typeof e.modell === 'string' ? e.modell.trim() : '';
  if (!modell || modell.length > 200) fehler('modell_unbekannt', { modell: e.modell });
  // P29-T28: agy-Modelle nur als agy/<id> (Anbieter-Ebene weiter mit modell null bzw. '*').
  if (anbieter === 'agy' && modell !== ANBINDUNG_ALLE_MODELLE && !AGY_MODELL_SCHLUESSEL.test(modell)) fehler('modell_unbekannt', { modell, anbieter, erwartet: 'agy/<id>' });
  if (e.frei !== null && typeof e.frei !== 'boolean') fehler('frei_ungueltig', { erlaubt: [true, false, null] });
  const frei = e.frei as boolean | null;
  const grund = pflichtText(e.grund, 'grund_fehlt');
  if (frei === true && modell !== ANBINDUNG_ALLE_MODELLE && (ANBINDUNG_API_ANBIETER as readonly string[]).includes(anbieter)) {
    const { rows } = await getPool().query<{ preis_bekannt: boolean | null }>(
      `SELECT CASE WHEN provider='ollama-api' THEN pricing_input_usd_per_mtok=0 AND pricing_output_usd_per_mtok=0
                    ELSE pricing_input_usd_per_mtok > 0 AND pricing_output_usd_per_mtok > 0 END AS preis_bekannt
       FROM model_registry WHERE provider=$1 AND alias=$2 AND enabled`, [anbieter, modell]);
    if (!rows[0]) fehler('modell_unbekannt', { modell, anbieter });
    if (!rows[0].preis_bekannt) fehler('preis_unbekannt', { modell, anbieter,
      grund: 'Ein- und Ausgabepreis müssen vor der Modellfreigabe hinterlegt sein.' });
  }
  if (frei === null) {
    await getPool().query('DELETE FROM anbindung_freigaben WHERE anbieter = $1 AND modell = $2', [anbieter, modell]);
  } else {
    await getPool().query(
      `INSERT INTO anbindung_freigaben (anbieter, modell, frei, grund, gesetzt_von, gesetzt_am) VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT (anbieter, modell) DO UPDATE SET frei=EXCLUDED.frei, grund=EXCLUDED.grund, gesetzt_von=EXCLUDED.gesetzt_von, gesetzt_am=EXCLUDED.gesetzt_am`,
      [anbieter, modell, frei, grund, von]);
  }
  return { anbieter, modell, frei, gesetzt_von: von };
}
