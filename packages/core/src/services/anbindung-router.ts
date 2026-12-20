/**
 * P30-T8 (thoughts 42dd66f2, e57843ca): Auto-Router je Agent. Wechselt das Modell nach drei Regeln (Abo-Kontingent verbraucht, Preis
 * +X %, Anbieter-Budget ab 90 %), optional zurueck zur ersten Stufe. Kennung, Verlauf und Aufgabe bleiben.
 * GRENZEN: Gewechselt wird nur, wenn das AKTUELLE Modell in der Reihenfolge steht und der Agent laeuft (ein ruhender Agent wird nie
 * gestartet, eine Wahl ausserhalb der Liste bleibt). KEIN Wechsel wegen Ablehnungen. Kostenpflichtige Stufen nur ausdruecklich
 * eingetragen, und eintragen darf sie nur, wer ueber API-Kosten entscheidet. Hauptagent: nicht unterstuetzt.
 * Zwischen zwei Versuchen je Agent liegen ROUTER_RUHE_MINUTEN (kein Hin-und-her, keine Fehlerschleife).
 * SCHALTER anbindungen_router (global, Standard AUS, nur ausdruecklich): AUS = kein Takt, keine Aenderung.
 * DEBUG: GET /api/anbindungen/router/:identity_id (Schalter mit Quelle, Lage je Stufe, Protokoll); routerTakt liefert je Agent den Grund.
 */
import { getPool } from '../db/client.js';
import { ProfilVerwaltungFehler } from './agent-profil-verwalter.js';
import { leseProfilProduktSchalter } from './agent-profil-schalter.js';
import {
  ANBINDUNG_API_ANBIETER, ANBINDUNG_CLI_ANBIETER, bewerteAnbindung, leseAnbindungSchalter, leseAnbindungZeilen, pruefeAnbindungRecht, type AnbindungAkteur,
} from './anbindung-freigaben.js';
import { apiBudgetSperrhinweis, istApiBudgetSperre, leseAnbieterBudgets, leseBudgetSchalter } from './anbindung-budget.js';
import { pruefeSteuerRecht, type SteuerAkteur } from './runtime-agenten-steuerung.js';

export const ANBINDUNGEN_ROUTER_FUNKTION = 'anbindungen_router' as const;
export const ROUTER_MAX_STUFEN = 8;
export const ROUTER_RUHE_MINUTEN = 15;
export const ROUTER_BUDGET_PROZENT = 90;

export interface RouterStufe { anbieter: string; modell: string; basis_ein: number | null; basis_aus: number | null }
export interface RouterRegeln { kontingent: boolean; preis: boolean; preis_prozent: number; budget: boolean; zurueck: boolean }
export type RouterSperrgrund = 'gesperrt' | 'preis_unbekannt' | 'kontingent' | 'budget' | 'preis';
export interface RouterLage {
  frei: (anbieter: string, modell: string) => boolean;
  /** Abo-Kontingent verbraucht (CLI-Runtime). */
  kontingent: ReadonlySet<string>;
  /** Anbieter-Budget in Prozent; leer, solange anbindungen_budget AUS ist. */
  budget: ReadonlyMap<string, number>;
  preise: ReadonlyMap<string, { ein: number | null; aus: number | null }>;
}
export interface RouterProtokoll { von: string | null; nach: string; anlass: string; erfolg: boolean; fehler: string | null; zeit: string }
export interface RouterStand {
  schalter: { aktiv: boolean; quelle: string; letzter_fehler: string | null };
  identity_id: string; aktiv: boolean; kette: Array<RouterStufe & { sperrgrund: RouterSperrgrund | null; preis_ein: number | null; preis_aus: number | null; aktuell: boolean }>;
  regeln: RouterRegeln; budget_sperre: ReturnType<typeof apiBudgetSperrhinweis> | null; gesetzt_von: string | null; gesetzt_am: string | null; protokoll: RouterProtokoll[];
}

export const ROUTER_STANDARD_REGELN: RouterRegeln = { kontingent: true, preis: false, preis_prozent: 20, budget: true, zurueck: true };

function fehler(code: string, details?: Record<string, unknown>): never { throw new ProfilVerwaltungFehler(code, details); }
const istApi = (anbieter: string): boolean => (ANBINDUNG_API_ANBIETER as readonly string[]).includes(anbieter);
const istCli = (anbieter: string): boolean => (ANBINDUNG_CLI_ANBIETER as readonly string[]).includes(anbieter);
export const stufenName = (s: { anbieter: string; modell: string }): string => s.anbieter + '/' + s.modell.replace(/^codex\//, '');

/** Rein: warum ist die Stufe gerade nicht nutzbar? Nur eingeschaltete Regeln zaehlen. */
export function routerSperrgrund(s: RouterStufe, lage: RouterLage, regeln: RouterRegeln): RouterSperrgrund | null {
  if (!lage.frei(s.anbieter, s.modell)) return 'gesperrt';
  const preis = lage.preise.get(s.modell);
  const preisBekannt = s.anbieter === 'ollama-api' ? preis?.ein === 0 && preis.aus === 0 : (preis?.ein ?? 0) > 0 && (preis?.aus ?? 0) > 0;
  if (istApi(s.anbieter) && !preisBekannt) return 'preis_unbekannt';
  if (regeln.kontingent && lage.kontingent.has(s.anbieter)) return 'kontingent';
  if (regeln.budget && (lage.budget.get(s.anbieter) ?? 0) >= ROUTER_BUDGET_PROZENT) return 'budget';
  if (regeln.preis && preis) {
    const grenze = 1 + regeln.preis_prozent / 100;
    const teurer = (alt: number | null, neu: number | null) => !!alt && !!neu && neu > alt * grenze + 1e-9;
    if (teurer(s.basis_ein, preis.ein) || teurer(s.basis_aus, preis.aus)) return 'preis';
  }
  return null;
}

/** Rein: Ziel des naechsten Wechsels oder null. Anlass ist nur eine der drei Regeln bzw. die Rueckkehr. */
export function waehleRouterStufe(
  kette: readonly RouterStufe[], aktuell: number, lage: RouterLage, regeln: RouterRegeln, vomRouter: boolean,
): { ziel: number; anlass: 'kontingent' | 'budget' | 'preis' | 'zurueck' } | { ziel: null; grund: string } {
  if (aktuell < 0 || aktuell >= kette.length) return { ziel: null, grund: 'modell_nicht_in_reihenfolge' };
  const grund = routerSperrgrund(kette[aktuell], lage, regeln);
  if (grund === 'kontingent' || grund === 'budget' || grund === 'preis') {
    const ziel = kette.findIndex((s, i) => i !== aktuell && routerSperrgrund(s, lage, regeln) === null && (lage.budget.get(s.anbieter) ?? 0) < 100);
    return ziel < 0 ? { ziel: null, grund: 'keine_freie_stufe' } : { ziel, anlass: grund };
  }
  if (regeln.zurueck && vomRouter && aktuell > 0 && routerSperrgrund(kette[0], lage, regeln) === null) return { ziel: 0, anlass: 'zurueck' };
  return { ziel: null, grund: grund ?? 'alles_in_ordnung' };
}

export async function leseRouterSchalter(): Promise<{ aktiv: boolean; quelle: string; letzter_fehler: string | null }> {
  const s = await leseProfilProduktSchalter(ANBINDUNGEN_ROUTER_FUNKTION, null);
  return { aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle, letzter_fehler: s.letzter_fehler };
}

interface Ziel { identity_id: string; project: string; agent_id: string; rolle: string; modell_bestaetigt: string | null; api_modell: string | null; api_aktiv: boolean; api_fehler: string | null }

async function ladeZiel(identity_id: unknown): Promise<Ziel> {
  if (typeof identity_id !== 'string' || !/^[a-f0-9-]{36}$/i.test(identity_id)) fehler('identitaet_unbekannt');
  const r = await getPool().query<Ziel>(
    `SELECT i.id::text AS identity_id, i.project, i.agent_id, i.rolle, i.modell_bestaetigt, l.modell AS api_modell, l.letzter_fehler AS api_fehler,
            COALESCE(l.status IN ('bereit','laeuft') OR (l.status = 'pausiert' AND l.letzter_fehler LIKE '%budget%'), FALSE) AS api_aktiv
       FROM agent_identitaeten i LEFT JOIN api_agent_laeufe l ON l.identity_id::text = i.id::text
      WHERE i.id = $1 AND i.status = 'aktiv' LIMIT 1`, [identity_id]);
  if (!r.rows[0]) fehler('identitaet_unbekannt');
  return r.rows[0];
}

/** Index der laufenden Stufe: aktiver API-Lauf geht vor dem bestaetigten CLI-Modell. -1 = nicht in der Reihenfolge. */
function aktuelleStufe(kette: readonly RouterStufe[], z: Ziel): number {
  if (z.api_aktiv && z.api_modell) return kette.findIndex((s) => istApi(s.anbieter) && s.modell === z.api_modell);
  const m = z.modell_bestaetigt;
  return m ? kette.findIndex((s) => istCli(s.anbieter) && (s.modell === m || s.modell === 'codex/' + m)) : -1;
}

async function leseLage(): Promise<RouterLage> {
  const { leseApiModelle, leseApiBudget } = await import('./api-agent-dienst.js');
  const [schalter, zeilen, modelle, apiBudget, budgetSchalter, kontingent] = await Promise.all([
    leseAnbindungSchalter(), leseAnbindungZeilen(), leseApiModelle(), leseApiBudget(), leseBudgetSchalter(),
    getPool().query<{ runtime: string }>('SELECT runtime FROM runtime_ueberwachung_stand WHERE kontingent_bis > NOW()'),
  ]);
  const budgets = budgetSchalter.aktiv ? await leseAnbieterBudgets() : [];
  return {
    frei: (anbieter, modell) => {
      const standard = istCli(anbieter) || apiBudget.erlaubte_modelle.includes(modell);
      return schalter.aktiv ? bewerteAnbindung(zeilen, anbieter, modell, standard).frei : standard;
    },
    kontingent: new Set(kontingent.rows.map((x) => x.runtime)),
    budget: new Map(budgets.map((b) => [b.anbieter, b.prozent])),
    preise: new Map(modelle.map((m) => [m.alias, { ein: m.eingabe, aus: m.ausgabe }])),
  };
}

interface Zeile { identity_id: string; aktiv: boolean; kette: RouterStufe[]; regeln: Partial<RouterRegeln>; akteur: SteuerAkteur; gesetzt_von: string; gesetzt_am: Date }

async function protokollVon(identity_id: string, limit = 20): Promise<RouterProtokoll[]> {
  const r = await getPool().query<Omit<RouterProtokoll, 'zeit'> & { erstellt_am: Date }>(
    'SELECT von, nach, anlass, erfolg, fehler, erstellt_am FROM anbindung_router_protokoll WHERE identity_id = $1 ORDER BY anbindung_router_protokoll.id DESC LIMIT $2', [identity_id, limit]);
  return r.rows.map((p) => ({ von: p.von, nach: p.nach, anlass: p.anlass, erfolg: p.erfolg, fehler: p.fehler, zeit: p.erstellt_am.toISOString() }));
}

export async function leseRouter(akteur: AnbindungAkteur | null, identity_id: unknown): Promise<RouterStand> {
  const z = await ladeZiel(identity_id);
  await pruefeSteuerRecht(akteur, z.project);
  if (z.rolle === 'main') fehler('ziel_ist_main', { hinweis: 'Auto-Router gilt nicht fuer den Hauptagenten' });
  const [schalter, zeile, lage, protokoll] = await Promise.all([
    leseRouterSchalter(),
    getPool().query<Zeile>('SELECT * FROM anbindung_router WHERE identity_id = $1', [z.identity_id]).then((r) => r.rows[0] ?? null),
    leseLage(), protokollVon(z.identity_id),
  ]);
  const regeln = { ...ROUTER_STANDARD_REGELN, ...(zeile?.regeln ?? {}) };
  const kette = zeile?.kette ?? [];
  const aktuell = aktuelleStufe(kette, z);
  return {
    schalter, identity_id: z.identity_id, aktiv: zeile?.aktiv === true, regeln,
    budget_sperre: istApiBudgetSperre(z.api_fehler) ? apiBudgetSperrhinweis(z.api_fehler) : null,
    kette: kette.map((s, i) => ({ ...s, aktuell: i === aktuell, sperrgrund: routerSperrgrund(s, lage, regeln), preis_ein: lage.preise.get(s.modell)?.ein ?? null, preis_aus: lage.preise.get(s.modell)?.aus ?? null })),
    gesetzt_von: zeile?.gesetzt_von ?? null, gesetzt_am: zeile?.gesetzt_am.toISOString() ?? null, protokoll,
  };
}

export async function setzeRouter(
  akteur: AnbindungAkteur | null, e: { identity_id: unknown; aktiv: unknown; kette: unknown; regeln?: unknown },
): Promise<RouterStand> {
  const schalter = await leseRouterSchalter();
  if (!schalter.aktiv) fehler('funktion_aus', { funktion: ANBINDUNGEN_ROUTER_FUNKTION, quelle: schalter.quelle });
  const z = await ladeZiel(e.identity_id);
  const von = await pruefeSteuerRecht(akteur, z.project);
  if (z.rolle === 'main') fehler('ziel_ist_main', { hinweis: 'Auto-Router gilt nicht fuer den Hauptagenten' });
  if (typeof e.aktiv !== 'boolean') fehler('aktiv_fehlt');
  if (!Array.isArray(e.kette) || e.kette.length > ROUTER_MAX_STUFEN) fehler('kette_ungueltig', { maximum: ROUTER_MAX_STUFEN });
  const lage = await leseLage();
  const alt = (await getPool().query<{ kette: RouterStufe[] }>('SELECT kette FROM anbindung_router WHERE identity_id = $1', [z.identity_id])).rows[0]?.kette ?? [];
  const gesehen = new Set<string>();
  const kette: RouterStufe[] = e.kette.map((roh) => {
    const s = (roh ?? {}) as { anbieter?: unknown; modell?: unknown };
    const anbieter = typeof s.anbieter === 'string' ? s.anbieter : '';
    const modell = typeof s.modell === 'string' ? s.modell.trim() : '';
    if (!(istApi(anbieter) || istCli(anbieter))) fehler('anbieter_unbekannt', { anbieter });
    // P29-T28 (Entscheidung Koordinator): agy-Stufen erst, wenn Spawn/Modellwechsel je agy-Modell live ist (C4).
    if (anbieter === 'agy') fehler('router_agy_noch_nicht', { anbieter, hinweis: 'Antigravity kann noch keine Router-Stufe sein (Wechsel auf agy-Modelle folgt mit P29-T28 C4).' });
    if (!modell || modell.length > 200 || (istApi(anbieter) && !lage.preise.has(modell))) fehler('modell_unbekannt', { modell });
    if (!lage.frei(anbieter, modell)) fehler('modell_nicht_erlaubt', { modell, anbieter, hinweis: 'Nur freigeschaltete Modelle (Seite Anbindungen)' });
    if (gesehen.has(anbieter + '|' + modell)) fehler('kette_ungueltig', { doppelt: modell });
    gesehen.add(anbieter + '|' + modell);
    // Preisbasis: bleibt beim Umsortieren erhalten, neue Stufen merken sich den heutigen Preis.
    const frueher = alt.find((a) => a.anbieter === anbieter && a.modell === modell);
    return { anbieter, modell, basis_ein: frueher ? frueher.basis_ein : lage.preise.get(modell)?.ein ?? null, basis_aus: frueher ? frueher.basis_aus : lage.preise.get(modell)?.aus ?? null };
  });
  // Jede kostenpflichtige Stufe braucht das Geldrecht, auch beim Wiedereinschalten.
  if (kette.some((s) => istApi(s.anbieter))) await pruefeAnbindungRecht(akteur, true);
  if (e.aktiv && kette.length < 2) fehler('kette_zu_kurz', { hinweis: 'Zum Einschalten mindestens zwei Stufen' });
  const r = (e.regeln ?? {}) as Partial<Record<keyof RouterRegeln, unknown>>;
  const ja = (k: 'kontingent' | 'preis' | 'budget' | 'zurueck') => typeof r[k] === 'boolean' ? r[k] as boolean : ROUTER_STANDARD_REGELN[k];
  const pct = r.preis_prozent === undefined ? ROUTER_STANDARD_REGELN.preis_prozent : r.preis_prozent;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 1 || pct > 1000) fehler('preis_prozent_ungueltig', { erlaubt: '1 bis 1000' });
  const regeln: RouterRegeln = { kontingent: ja('kontingent'), preis: ja('preis'), preis_prozent: pct, budget: ja('budget'), zurueck: ja('zurueck') };
  await getPool().query(
    `INSERT INTO anbindung_router (identity_id, aktiv, kette, regeln, akteur, gesetzt_von, gesetzt_am) VALUES ($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,NOW())
     ON CONFLICT (identity_id) DO UPDATE SET aktiv=EXCLUDED.aktiv, kette=EXCLUDED.kette, regeln=EXCLUDED.regeln, akteur=EXCLUDED.akteur, gesetzt_von=EXCLUDED.gesetzt_von, gesetzt_am=EXCLUDED.gesetzt_am`,
    [z.identity_id, e.aktiv, JSON.stringify(kette), JSON.stringify(regeln), JSON.stringify(akteur), von]);
  return leseRouter(akteur, z.identity_id);
}

const ANLASS_TEXT: Record<string, string> = { kontingent: 'Abo-Kontingent verbraucht', budget: 'Anbieter-Budget fast erreicht', preis: 'Preis gestiegen', zurueck: 'erste Stufe wieder verfuegbar' };

export interface RouterWechsel { identity_id: string; project: string; von: RouterStufe; nach: RouterStufe; anlass: string; akteur: SteuerAkteur }
export interface RouterDienste {
  /** Fuehrt den Wechsel aus (REST: Modellwechsel bzw. API-Laufwahl); wirft bei Ablehnung. */
  wechsle: (w: RouterWechsel) => Promise<void>;
  /** Laeuft der Agent gerade? Ruhende werden nie gestartet. */
  laeuft: (z: { identity_id: string; project: string }) => Promise<boolean>;
}

/** Ein Durchlauf ueber alle eingeschalteten Router. Liefert je Agent, was passiert ist (Debug). */
export async function routerTakt(dienste: RouterDienste): Promise<Array<{ identity_id: string; ergebnis: string }>> {
  if (!(await leseRouterSchalter()).aktiv) return [];
  const sperre = await getPool().connect();
  try {
    if (!(await sperre.query<{ ok: boolean }>("SELECT pg_try_advisory_lock(hashtext('synapse-anbindung-router')) AS ok")).rows[0]?.ok) return [];
    try {
      const zeilen = (await getPool().query<Zeile>('SELECT * FROM anbindung_router WHERE aktiv ORDER BY identity_id')).rows;
      if (!zeilen.length) return [];
      const lage = await leseLage();
      const aus: Array<{ identity_id: string; ergebnis: string }> = [];
      for (const zeile of zeilen) {
        const merke = (ergebnis: string) => aus.push({ identity_id: zeile.identity_id, ergebnis });
        try {
          const z = await ladeZiel(zeile.identity_id);
          if (z.rolle === 'main') { merke('ziel_ist_main'); continue; }
          if (istApiBudgetSperre(z.api_fehler)) { merke(z.api_fehler); continue; }
          const regeln = { ...ROUTER_STANDARD_REGELN, ...zeile.regeln };
          const aktuell = aktuelleStufe(zeile.kette, z);
          const letzter = (await getPool().query<{ nach: string; juengst: boolean }>(
            `SELECT nach, erstellt_am > NOW() - make_interval(mins => $2) AS juengst FROM anbindung_router_protokoll
              WHERE identity_id = $1 ORDER BY id DESC LIMIT 1`, [z.identity_id, ROUTER_RUHE_MINUTEN])).rows[0];
          if (letzter?.juengst) { merke('ruhezeit'); continue; }
          const erfolg = (await getPool().query<{ nach: string }>(
            'SELECT nach FROM anbindung_router_protokoll WHERE identity_id = $1 AND erfolg ORDER BY id DESC LIMIT 1', [z.identity_id])).rows[0];
          const vomRouter = aktuell >= 0 && erfolg?.nach === stufenName(zeile.kette[aktuell]);
          const wahl = waehleRouterStufe(zeile.kette, aktuell, lage, regeln, vomRouter);
          if (wahl.ziel === null) { merke(wahl.grund); continue; }
          if (wahl.anlass === 'budget') { merke('router_budget_bestaetigung_fehlt'); continue; }
          if (!(z.api_aktiv || (await dienste.laeuft(z)))) { merke('agent_ruht'); continue; }
          // Die Runtime-Ueberwachung zieht den Agenten gerade um: nicht dazwischenfunken.
          const umzug = await getPool().query("SELECT 1 FROM runtime_ueberwachung_umzuege WHERE identity_id::text = $1 AND status IN ('aktiv','wechsel_stop','zurueck_stop') LIMIT 1", [z.identity_id]);
          if (umzug.rows.length) { merke('umzug_der_ueberwachung'); continue; }
          const von = zeile.kette[aktuell], nach = zeile.kette[wahl.ziel];
          // Geldrecht gilt auch bei der Ausfuehrung (Rolle kann sich seit dem Speichern geaendert haben).
          let meldung: string | null = null;
          try {
            if (istApi(nach.anbieter)) await pruefeAnbindungRecht(zeile.akteur, true);
            await dienste.wechsle({ identity_id: z.identity_id, project: z.project, von, nach, anlass: ANLASS_TEXT[wahl.anlass], akteur: zeile.akteur });
          } catch (err) {
            meldung = String((err as { code?: unknown }).code ?? (err as Error).message).slice(0, 200);
          }
          await getPool().query('INSERT INTO anbindung_router_protokoll (identity_id, von, nach, anlass, erfolg, fehler) VALUES ($1,$2,$3,$4,$5,$6)',
            [z.identity_id, stufenName(von), stufenName(nach), ANLASS_TEXT[wahl.anlass], meldung === null, meldung]);
          merke(meldung === null ? 'gewechselt' : 'fehlgeschlagen: ' + meldung);
        } catch (err) {
          merke('fehler: ' + String((err as Error).message).slice(0, 200));
        }
      }
      return aus;
    } finally {
      await sperre.query("SELECT pg_advisory_unlock(hashtext('synapse-anbindung-router'))");
    }
  } finally {
    sperre.release();
  }
}
