/**
 * P30-T5 (thought 35efe99c): Budget je API-Anbieter mit Warnung ab 80/90 % und harter Sperre bei 100 %, Hinweis bei Preisaenderung.
 * ZUSAETZLICH zum globalen API-Budget (api_agent_budget): es kann nur enger machen, nie mehr erlauben. Der Zeitraum beginnt wie dort.
 * SPERRE: pruefeAnbieterBudgetTx in reserviereApiAufruf (unter der Sperre der globalen Budgetzeile) -> anbieter_budget_erschoepft.
 * BENACHRICHTIGUNG: einmal je Anbieter, Zeitraum und Stufe in die Inbox des Users; Preisaenderungen ab PREIS_SCHWELLE_PROZENT
 *   einmal je Abgleich. SCHALTER anbindungen_budget (global, Standard AUS, nur ausdruecklich): AUS = keine Sperre, keine Meldung.
 * RECHTE: User oder Koordinator von synapse (Geld). DEBUG: GET /api/anbindungen/budgets (Schalter mit Quelle, Verbrauch, Stufe).
 */
import type { PoolClient } from 'pg';
import { getPool } from '../db/client.js';
import { ProfilVerwaltungFehler, pflichtText } from './agent-profil-verwalter.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import { ANBINDUNG_API_ANBIETER, pruefeAnbindungRecht, type AnbindungAkteur } from './anbindung-freigaben.js';
import { postToInbox } from './inbox.js';

export const ANBINDUNGEN_BUDGET_FUNKTION = 'anbindungen_budget' as const;
export const PREIS_SCHWELLE_PROZENT = 10;
const API_BUDGET_GRUENDE = {
  budget_erschoepft: { grund: 'Das globale API-Restbudget reicht für den nächsten Aufruf nicht aus.', loesung: 'Auf den nächsten Zeitraum warten oder das globale API-Budget unter Einstellungen prüfen lassen. Den Lauf anschließend fortsetzen.' },
  agent_budget_erschoepft: { grund: 'Das API-Restbudget dieses Agenten reicht für den nächsten Aufruf nicht aus.', loesung: 'Die Budgetgrenze unter API-Agenten › Freigaben je Agent prüfen lassen und den Lauf fortsetzen.' },
  anbieter_budget_erschoepft: { grund: 'Das Restbudget dieses API-Anbieters reicht für den nächsten Aufruf nicht aus.', loesung: 'Auf den nächsten Zeitraum warten oder das Anbieter-Budget unter Anbindungen prüfen lassen. Den Lauf anschließend fortsetzen.' },
} as const;
export type ApiBudgetSperreCode = keyof typeof API_BUDGET_GRUENDE;
export function istApiBudgetSperre(code: string | null | undefined): code is ApiBudgetSperreCode {
  return typeof code === 'string' && Object.hasOwn(API_BUDGET_GRUENDE, code);
}
export function apiBudgetSperrhinweis(code: ApiBudgetSperreCode) {
  return { code, ...API_BUDGET_GRUENDE[code] };
}

export type BudgetStufe = 'ok' | 'warnung' | 'kritisch' | 'gesperrt';
export type BudgetZeitraum = 'tag' | 'woche' | 'monat';
export interface AnbieterBudget { anbieter: string; grenze_usd: number; zeitraum: BudgetZeitraum; verbraucht_usd: number; prozent: number; stufe: BudgetStufe; beginn: string }
export type Melder = (text: string) => Promise<unknown>;

function fehler(code: string, details?: Record<string, unknown>): never { throw new ProfilVerwaltungFehler(code, details); }
const inbox: Melder = (text) => postToInbox('system', 'user', text, 'synapse');

export function budgetStufe(prozent: number): BudgetStufe {
  return prozent >= 100 ? 'gesperrt' : prozent >= 90 ? 'kritisch' : prozent >= 80 ? 'warnung' : 'ok';
}

export async function leseBudgetSchalter(): Promise<{ aktiv: boolean; quelle: string; letzter_fehler: string | null }> {
  const s = await leseProfilProduktSchalter(ANBINDUNGEN_BUDGET_FUNKTION, null);
  return { aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle, letzter_fehler: s.letzter_fehler };
}

type Db = Pick<PoolClient, 'query'>;
async function verbrauch(db: Db, anbieter: string, beginn: string): Promise<number> {
  const r = await db.query<{ usd: string }>(
    `SELECT COALESCE(SUM(CASE WHEN r.status='offen' THEN r.reserviert_usd ELSE r.usd END),0) AS usd
       FROM api_agent_reservierungen r LEFT JOIN model_registry m ON m.alias = r.modell
      WHERE COALESCE(r.anbieter,m.provider) = $1 AND r.erstellt_am >= $2::date AND r.status IN ('offen','gebucht','verfallen')`, [anbieter, beginn]);
  return Number(r.rows[0]?.usd ?? 0);
}

async function stand(db: Db, z: { anbieter: string; grenze_usd: string; zeitraum: BudgetZeitraum }, zusatz = 0): Promise<AnbieterBudget> {
  const { apiZeitraumBeginn } = await import('./api-agent-dienst.js');
  const beginn = apiZeitraumBeginn(z.zeitraum, 1);
  const grenze = Number(z.grenze_usd);
  const verbraucht = Math.round((await verbrauch(db, z.anbieter, beginn) + zusatz) * 1e8) / 1e8;
  const prozent = Math.round((verbraucht / grenze) * 1000) / 10;
  return { anbieter: z.anbieter, grenze_usd: grenze, zeitraum: z.zeitraum, verbraucht_usd: verbraucht, prozent, stufe: budgetStufe(prozent), beginn };
}

/** Einmal je Schluessel melden. false = war schon gemeldet. */
export async function meldeEinmal(schluessel: string, text: string, melde: Melder = inbox): Promise<boolean> {
  const r = await getPool().query('INSERT INTO anbindung_warnungen (schluessel, text) VALUES ($1,$2) ON CONFLICT (schluessel) DO NOTHING', [schluessel, text]);
  if (!r.rowCount) return false;
  await melde(text);
  return true;
}

function meldeStufe(b: AnbieterBudget, melde?: Melder): Promise<boolean> {
  if (b.stufe === 'ok') return Promise.resolve(false);
  const text = b.stufe === 'gesperrt'
    ? `Budget fuer ${b.anbieter} erreicht (${b.grenze_usd} $ je ${b.zeitraum}): weitere kostenpflichtige Aufrufe dieses Anbieters sind gesperrt.`
    : `Budget fuer ${b.anbieter} zu ${b.prozent} % verbraucht (${b.grenze_usd} $ je ${b.zeitraum}).`;
  return meldeEinmal(`budget:${b.anbieter}:${b.beginn}:${b.stufe}`, text, melde);
}

/** Gate in der Reservierungs-Transaktion. Ohne Budgetzeile fuer den Anbieter: keine Pruefung. */
export async function pruefeAnbieterBudgetTx(c: Db, e: { anbieter: string; reserve_usd: number }, melde?: Melder): Promise<AnbieterBudget | null> {
  const z = (await c.query<{ anbieter: string; grenze_usd: string; zeitraum: BudgetZeitraum }>(
    'SELECT anbieter, grenze_usd, zeitraum FROM anbindung_budgets WHERE anbieter = $1', [e.anbieter])).rows[0];
  if (!z) return null;
  const b = await stand(c, z, e.reserve_usd);
  const gesperrt = b.verbraucht_usd > b.grenze_usd;
  void meldeStufe(gesperrt ? { ...b, stufe: 'gesperrt' } : b, melde).catch((err) => console.error('[anbindung-budget] Meldung fehlgeschlagen:', (err as Error).message));
  if (gesperrt) fehler('anbieter_budget_erschoepft', { anbieter: b.anbieter, grenze_usd: b.grenze_usd, zeitraum: b.zeitraum, beginn: b.beginn, benoetigt_usd: e.reserve_usd,
    rest_usd: Math.max(0, Math.round((b.grenze_usd - (b.verbraucht_usd - e.reserve_usd)) * 1e8) / 1e8),
    grund: 'Das Restbudget dieses Anbieters reicht für den Aufruf nicht aus.',
    loesung: 'Auf den nächsten Zeitraum warten oder das Budget dieses Anbieters unter Anbindungen prüfen lassen.' });
  return b;
}

export async function leseAnbieterBudgets(): Promise<AnbieterBudget[]> {
  const r = await getPool().query<{ anbieter: string; grenze_usd: string; zeitraum: BudgetZeitraum }>('SELECT anbieter, grenze_usd, zeitraum FROM anbindung_budgets ORDER BY anbieter');
  return Promise.all(r.rows.map((z) => stand(getPool(), z)));
}

/** grenze_usd null = Anbieter-Budget entfernen. */
export async function setzeAnbieterBudget(
  akteur: AnbindungAkteur | null, e: { anbieter: unknown; grenze_usd: unknown; zeitraum?: unknown; grund: unknown },
): Promise<{ anbieter: string; grenze_usd: number | null; gesetzt_von: string }> {
  const von = await pruefeAnbindungRecht(akteur, true);
  const anbieter = typeof e.anbieter === 'string' ? e.anbieter : '';
  if (!(ANBINDUNG_API_ANBIETER as readonly string[]).includes(anbieter)) fehler('anbieter_unbekannt', { anbieter, erlaubt: [...ANBINDUNG_API_ANBIETER] });
  const grund = pflichtText(e.grund, 'grund_fehlt');
  if (e.grenze_usd === null) {
    await getPool().query('DELETE FROM anbindung_budgets WHERE anbieter = $1', [anbieter]);
    return { anbieter, grenze_usd: null, gesetzt_von: von };
  }
  const grenze = e.grenze_usd;
  if (typeof grenze !== 'number' || !Number.isFinite(grenze) || grenze < 0.01 || grenze > 1e7) fehler('grenze_ungueltig', { grund: 'grenze_usd ab 0,01' });
  const zeitraum = e.zeitraum === undefined || e.zeitraum === null ? 'monat' : e.zeitraum;
  if (zeitraum !== 'tag' && zeitraum !== 'woche' && zeitraum !== 'monat') fehler('zeitraum_ungueltig', { erlaubt: ['tag', 'woche', 'monat'] });
  await getPool().query(
    `INSERT INTO anbindung_budgets (anbieter, grenze_usd, zeitraum, grund, gesetzt_von, gesetzt_am) VALUES ($1,$2,$3,$4,$5,NOW())
     ON CONFLICT (anbieter) DO UPDATE SET grenze_usd=EXCLUDED.grenze_usd, zeitraum=EXCLUDED.zeitraum, grund=EXCLUDED.grund, gesetzt_von=EXCLUDED.gesetzt_von, gesetzt_am=EXCLUDED.gesetzt_am`,
    [anbieter, grenze, zeitraum, grund, von]);
  return { anbieter, grenze_usd: grenze, gesetzt_von: von };
}

// P30-T11: Warnung, wenn das Guthaben beim Anbieter (Abgleich) unter die Schwelle faellt; einmal je Anbieter und Tag. Schalter anbindungen_budget.
export const GUTHABEN_SCHWELLE_STANDARD_USD = 5;

export async function leseGuthabenSchwelle(): Promise<number> {
  const r = await getPool().query<{ wert: number }>("SELECT wert FROM anbindung_waechter_einstellung WHERE name = 'guthaben_schwelle_usd'");
  return r.rows[0]?.wert ?? GUTHABEN_SCHWELLE_STANDARD_USD;
}

/** Nur User oder Koordinator von synapse (Geld). 0 schaltet die Warnung faktisch ab. */
export async function setzeGuthabenSchwelle(akteur: AnbindungAkteur | null, usd: unknown): Promise<number> {
  await pruefeAnbindungRecht(akteur, true);
  if (typeof usd !== 'number' || !Number.isInteger(usd) || usd < 0 || usd > 100_000) fehler('schwelle_ungueltig', { erlaubt: 'ganze Zahl 0 bis 100000 (USD)' });
  await getPool().query("INSERT INTO anbindung_waechter_einstellung (name, wert) VALUES ('guthaben_schwelle_usd', $1) ON CONFLICT (name) DO UPDATE SET wert = EXCLUDED.wert", [usd]);
  return usd;
}

/** Rein: Anbieter mit abgerufenem Guthaben unter der Schwelle (kein Guthaben abgerufen = keine Aussage). */
export function guthabenUnterSchwelle<T extends { anbieter: string; guthaben_usd: number | null }>(liste: readonly T[], schwelle: number): T[] {
  return schwelle > 0 ? liste.filter((z) => z.guthaben_usd !== null && z.guthaben_usd < schwelle) : [];
}

/** Meldungen an die User-Inbox; liefert die Anbieter, fuer die gemeldet wurde. Schalter AUS = nichts. */
export async function meldeGuthaben(
  liste: ReadonlyArray<{ anbieter: string; guthaben_usd: number | null }>, melde?: Melder, jetzt: Date = new Date(),
): Promise<string[]> {
  if (!(await leseBudgetSchalter()).aktiv) return [];
  const schwelle = await leseGuthabenSchwelle();
  const gemeldet: string[] = [];
  for (const z of guthabenUnterSchwelle(liste, schwelle)) {
    const text = `Guthaben bei ${z.anbieter} niedrig: ${z.guthaben_usd} $ (Warnschwelle ${schwelle} $). Bitte beim Anbieter aufladen.`;
    if (await meldeEinmal(`guthaben:${z.anbieter}:${jetzt.toISOString().slice(0, 10)}`, text, melde)) gemeldet.push(z.anbieter);
  }
  return gemeldet;
}

/** Ein Hinweis je Abgleich mit allen Preisaenderungen ab der Schwelle. Schalter AUS = nichts. */
export async function meldePreisAenderungen(
  abgleich_id: string, aenderungen: ReadonlyArray<{ anbieter: string; modell: string; prozent: number }>, melde?: Melder,
): Promise<boolean> {
  const gross = aenderungen.filter((a) => Math.abs(a.prozent) >= PREIS_SCHWELLE_PROZENT);
  if (!gross.length || !(await leseBudgetSchalter()).aktiv) return false;
  const text = 'Preisaenderung bei API-Modellen: ' + gross.map((a) => `${a.modell} (${a.anbieter}) ${a.prozent > 0 ? '+' : ''}${a.prozent} %`).join(', ') + '.';
  return meldeEinmal('preis:' + abgleich_id, text, melde);
}
