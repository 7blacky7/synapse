/**
 * P30-T4 (thought 35efe99c): taeglicher Abgleich je Anbieter - Modelle, Preise je Modell, Guthaben - mit Verlauf in PG.
 * Die Anbieter-Abfragen liefert der Aufrufer (rest-api, dort liegen die Schluessel); hier Takt, Speichern und Vergleich.
 * PREISE: OpenRouter aus dem oeffentlichen Katalog (aktualisiereOpenRouterPreise schreibt die Registry); Anthropic und DeepSeek
 *   bieten keine Preisschnittstelle, dort ist model_registry die Quelle. Verbrauch steht in api_agent_reservierungen (apiKostenUebersicht).
 * SCHALTER anbindungen_abgleich (global, Standard AUS, nur ausdruecklich): AUS = kein Netzaufruf, weder per Takt noch per Knopf.
 * anbindungen_modellimport (Standard AUS) uebernimmt API-Kataloge samt Preisen und markiert weggefallene Modelle.
 * DEBUG: GET /api/anbindungen/abgleich (Schalter mit Quelle, letzter Lauf, je Anbieter Status/Fehler).
 */
import { getPool } from '../db/client.js';
import { getModelsDev, type ModelsDevRegistry } from './models-dev.js';
import { invalidateCutoffCache, synchronisiereModellCutoffs, type CutoffAbgleich } from './model-cutoffs.js';
import { invalidateCache as invalidateModellRegistry } from './model-registry.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import { ANBINDUNG_API_ANBIETER, type AnbindungSchalterStand } from './anbindung-freigaben.js';
import { synchronisiereAbgleichKatalog, type AbgleichKataloge } from './anbindung-modellimport.js';
export type { AbgleichKataloge, AbgleichKatalogModell } from './anbindung-modellimport.js';

export const ANBINDUNGEN_ABGLEICH_FUNKTION = 'anbindungen_abgleich' as const;
export const ABGLEICH_ABSTAND_STUNDEN = 24;
export const ANBINDUNGEN_MODELLIMPORT_FUNKTION = 'anbindungen_modellimport' as const;

export interface AbgleichAnbieter {
  anbieter: string; art: 'cli' | 'api'; status: 'ok' | 'ohne_zugang' | 'fehler'; fehler: string | null;
  modelle_beim_anbieter: number | null;
  /** Beim Anbieter vorhanden, nicht in der Registry (gekuerzt) bzw. in der Registry, beim Anbieter nicht mehr. */
  neu: string[]; fehlen: string[];
  guthaben_usd: number | null; hinweis: string | null;
  modellimport?: { angelegt: number; neu_fehlend: number; wieder_da: number; fehler: string | null };
}
export interface AbgleichQuellen {
  /** Preise in die Registry schreiben (OpenRouter); Fehler landen im Ergebnis, sie brechen den Lauf nicht ab. */
  preise: () => Promise<unknown>;
  anbieter: (kataloge?: AbgleichKataloge, beobachtet?: Record<string, string[]>) => Promise<AbgleichAnbieter[]>;
  modellMetadaten?: () => Promise<ModelsDevRegistry | null>;
}
export interface Preis { anbieter: string; modell: string; eingabe: number | null; ausgabe: number | null; context_window: number | null }
export interface PreisAenderung { anbieter: string; modell: string; eingabe_alt: number | null; eingabe: number | null; ausgabe_alt: number | null; ausgabe: number | null; prozent: number }

export function abgleichFaellig(letzter: Date | string | null, jetzt: number = Date.now(), stunden: number = ABGLEICH_ABSTAND_STUNDEN): boolean {
  return !letzter || jetzt - new Date(letzter).getTime() >= stunden * 3_600_000;
}

const anteil = (alt: number | null, neu: number | null): number => (alt && neu !== null ? Math.round(((neu - alt) / alt) * 1000) / 10 : 0);

/** Geaenderte Preise zwischen zwei Staenden; prozent = groessere der beiden Aenderungen (mit Vorzeichen). */
export function preisAenderungen(alt: readonly Preis[], neu: readonly Preis[]): PreisAenderung[] {
  const vorher = new Map(alt.map(p => [p.anbieter + '\n' + p.modell, p]));
  return neu.flatMap(p => {
    const a = vorher.get(p.anbieter + '\n' + p.modell);
    if (!a || (a.eingabe === p.eingabe && a.ausgabe === p.ausgabe)) return [];
    const e = anteil(a.eingabe, p.eingabe), o = anteil(a.ausgabe, p.ausgabe);
    return [{ anbieter: p.anbieter, modell: p.modell, eingabe_alt: a.eingabe, eingabe: p.eingabe, ausgabe_alt: a.ausgabe, ausgabe: p.ausgabe, prozent: Math.abs(e) >= Math.abs(o) ? e : o }];
  });
}

export async function leseAbgleichSchalter(): Promise<{ aktiv: boolean; quelle: string; letzter_fehler: string | null }> {
  const s = await leseProfilProduktSchalter(ANBINDUNGEN_ABGLEICH_FUNKTION, null);
  return { aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle, letzter_fehler: s.letzter_fehler };
}

async function leseModellimportSchalter(): Promise<AnbindungSchalterStand> {
  const s = await leseProfilProduktSchalter(ANBINDUNGEN_MODELLIMPORT_FUNKTION, null);
  return { aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle, letzter_fehler: s.letzter_fehler };
}

const kurz = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/** Ein Lauf. null = ein anderer Prozess gleicht gerade ab (Advisory-Lock). */
export async function fuehreAbgleichAus(quellen: AbgleichQuellen, ausloeser: string): Promise<{ id: string; anbieter: AbgleichAnbieter[]; preise_fehler: string | null; cutoffs: CutoffAbgleich } | null> {
  const c = await getPool().connect();
  try {
    const frei = (await c.query<{ ok: boolean }>("SELECT pg_try_advisory_lock(hashtext('anbindung-abgleich')) AS ok")).rows[0]?.ok;
    if (!frei) return null;
    try {
      const modellimport_schalter = await leseModellimportSchalter();
      const kataloge: AbgleichKataloge | undefined = modellimport_schalter.aktiv ? {} : undefined;
      const preise_fehler = kataloge ? null : await quellen.preise().then(() => null, kurz);
      const beobachtet: Record<string, string[]> = {};
      const [anbieter, modellMetadaten] = await Promise.all([
        quellen.anbieter(kataloge, beobachtet),
        (quellen.modellMetadaten ?? getModelsDev)().catch(() => null),
      ]);
      await c.query('BEGIN');
      for (const name of ANBINDUNG_API_ANBIETER) {
        const katalog = kataloge?.[name];
        const stand = anbieter.find(m => m.anbieter === name);
        if (!katalog || !stand) continue;
        await c.query('SAVEPOINT modellimport_anbieter');
        try {
          const { fehlen, ...zahlen } = await synchronisiereAbgleichKatalog(c, name, katalog);
          stand.fehlen = fehlen;
          stand.modellimport = { ...zahlen, fehler: null };
        } catch (e) {
          await c.query('ROLLBACK TO SAVEPOINT modellimport_anbieter');
          stand.modellimport = { angelegt: 0, neu_fehlend: 0, wieder_da: 0, fehler: kurz(e) };
        }
        await c.query('RELEASE SAVEPOINT modellimport_anbieter');
      }
      let cutoffs: CutoffAbgleich;
      await c.query('SAVEPOINT modell_cutoffs');
      try {
        cutoffs = await synchronisiereModellCutoffs(c, modellMetadaten, beobachtet);
      } catch (e) {
        await c.query('ROLLBACK TO SAVEPOINT modell_cutoffs');
        cutoffs = { aktualisiert: 0, unbekannt: [], fehler: kurz(e) };
      }
      await c.query('RELEASE SAVEPOINT modell_cutoffs');
      const id = (await c.query<{ id: string }>('INSERT INTO anbindung_abgleiche (ausloeser, ergebnis) VALUES ($1, $2::jsonb) RETURNING id::text AS id',
        [ausloeser, JSON.stringify({ anbieter, preise_fehler, cutoffs })])).rows[0].id;
      await c.query(
        `INSERT INTO anbindung_preis_verlauf (abgleich_id, anbieter, modell, eingabe_usd_mtok, ausgabe_usd_mtok, context_window)
         SELECT $1::bigint, provider, alias, pricing_input_usd_per_mtok, pricing_output_usd_per_mtok, context_window FROM model_registry WHERE provider LIKE '%-api'`, [id]);
      await c.query('COMMIT');
      if (cutoffs.aktualisiert) invalidateCutoffCache();
      if (anbieter.some(stand => stand.modellimport?.angelegt)) invalidateModellRegistry();
      // P30-T5: Hinweis an den User bei Preisaenderung ueber der Schwelle (Schalter anbindungen_budget). Wirft nie.
      await leseAbgleichStand().then(async (s) => (await import('./anbindung-budget.js')).meldePreisAenderungen(id, s.aenderungen))
        .catch((e) => console.error('[anbindung-abgleich] Preishinweis fehlgeschlagen:', kurz(e)));
      // P30-T11: Warnung bei niedrigem Anbieter-Guthaben (Schalter anbindungen_budget). Wirft nie.
      await import('./anbindung-budget.js').then((m) => m.meldeGuthaben(anbieter))
        .catch((e) => console.error('[anbindung-abgleich] Guthabenwarnung fehlgeschlagen:', kurz(e)));
      return { id, anbieter, preise_fehler, cutoffs };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      await c.query("SELECT pg_advisory_unlock(hashtext('anbindung-abgleich'))").catch(() => undefined);
    }
  } finally {
    c.release();
  }
}

async function preiseVon(abgleich_id: string): Promise<Preis[]> {
  const r = await getPool().query<{ anbieter: string; modell: string; e: string | null; a: string | null; context_window: number | null }>(
    'SELECT anbieter, modell, eingabe_usd_mtok AS e, ausgabe_usd_mtok AS a, context_window FROM anbindung_preis_verlauf WHERE abgleich_id = $1', [abgleich_id]);
  return r.rows.map(z => ({ anbieter: z.anbieter, modell: z.modell, eingabe: z.e === null ? null : Number(z.e), ausgabe: z.a === null ? null : Number(z.a), context_window: z.context_window }));
}

export async function leseAbgleichStand(): Promise<{
  schalter: Awaited<ReturnType<typeof leseAbgleichSchalter>>; zeitpunkt: string | null; ausloeser: string | null; anbieter: AbgleichAnbieter[];
  preise_fehler: string | null; aenderungen: PreisAenderung[]; naechster_ab: string | null;
  modellimport_schalter: AnbindungSchalterStand;
  cutoffs: CutoffAbgleich | null;
}> {
  const [schalter, modellimport_schalter] = await Promise.all([leseAbgleichSchalter(), leseModellimportSchalter()]);
  const r = await getPool().query<{ id: string; zeitpunkt: Date; ausloeser: string; ergebnis: { anbieter?: AbgleichAnbieter[]; preise_fehler?: string | null; cutoffs?: CutoffAbgleich } }>(
    'SELECT id::text AS id, zeitpunkt, ausloeser, ergebnis FROM anbindung_abgleiche ORDER BY anbindung_abgleiche.id DESC LIMIT 2');
  const [neu, alt] = r.rows;
  const aenderungen = neu && alt ? preisAenderungen(await preiseVon(alt.id), await preiseVon(neu.id)) : [];
  return {
    schalter, modellimport_schalter, zeitpunkt: neu?.zeitpunkt.toISOString() ?? null, ausloeser: neu?.ausloeser ?? null, anbieter: neu?.ergebnis.anbieter ?? [],
    preise_fehler: neu?.ergebnis.preise_fehler ?? null, cutoffs: neu?.ergebnis.cutoffs ?? null, aenderungen,
    naechster_ab: neu && schalter.aktiv ? new Date(neu.zeitpunkt.getTime() + ABGLEICH_ABSTAND_STUNDEN * 3_600_000).toISOString() : null,
  };
}

/** Takt: gleicht ab, wenn der Schalter EIN und der letzte Lauf aelter als 24 h ist. */
export async function abgleichTakt(quellen: AbgleichQuellen): Promise<'aus' | 'nicht_faellig' | 'gelaufen' | 'belegt'> {
  if (!(await leseAbgleichSchalter()).aktiv) return 'aus';
  const letzter = (await getPool().query<{ zeitpunkt: Date }>('SELECT zeitpunkt FROM anbindung_abgleiche ORDER BY id DESC LIMIT 1')).rows[0]?.zeitpunkt ?? null;
  if (!abgleichFaellig(letzter)) return 'nicht_faellig';
  return (await fuehreAbgleichAus(quellen, 'takt')) ? 'gelaufen' : 'belegt';
}
