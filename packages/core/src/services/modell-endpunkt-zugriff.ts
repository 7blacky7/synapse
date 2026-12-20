/**
 * MODUL: modell-endpunkt-zugriff.ts (P33, User 16.12.2026, Bauplan thought cbde2d51)
 * ZWECK: Eigene Endpunkte als Werkzeug fuer Projekte.
 *   - Sicht Koordinator: Endpunkte seines Kontos + ihm freigegebene fremde; je Endpunkt Projekte, Last je Projekt, letzte Nutzung,
 *     Variablen, Modelle, Regeln. Nie Endpunkte anderer Konten ohne Freigabe.
 *   - Sicht andere Kennungen eines Projekts: nur, DASS es freigegebene Endpunkte gibt (Name, Typ, Modelle, Variablennamen).
 *   - Projektfreigabe: Koordinator des Projekts NUR mit User-Zustimmung (Wortlaut im Audit), oder der User selbst.
 *   - Teilen mit anderen Konten: nur der Besitzer (User).
 *   - Variablen statt Adresse/Schluessel: SYNAPSE_EP_<NAME>_URL (Synapse-Durchleitung) und SYNAPSE_EP_<NAME>_KEY
 *     (kurzlebiges Synapse-Token 'sep_…', nur der Hash liegt in der DB). Echte Adresse und Schluessel sieht kein Agent.
 *   - Belegung (Regeln je Modell: wie oft gleichzeitig, sperrt) mit Lease; Last als Tagesaggregat.
 * DATEN: Schema 202 und 204. Konto-Freigaben und davon abgeleitete Projektfreigaben werden getrennt gespeichert.
 * SCHALTER: modell_endpunkte (wie modell-endpunkte.ts); AUS = nichts sichtbar, keine Durchleitung.
 */
import { createHash, randomBytes } from 'node:crypto';
import { getPool } from '../db/client.js';
import { accountsErzwungen, aktuellerAccountZugang } from './auth-account.js';
import { HAUPTAGENT_PROJEKT } from './virtuelle-projekte.js';
import { entschluesseleAgentToken } from './agent-token-tresor.js';
import { EndpunktFehler, leseEndpunkteSchalter, modellStartErlaubt, wirksameParameter, TRAY_ENDPUNKT_DATENHINWEIS, type ModellRegel, type ParamQuelle } from './modell-endpunkte.js';

export const BESTANDS_KONTO = '00000000-0000-4000-8000-000000000001';
const fehler = (code: string, details?: Record<string, unknown>): never => { throw new EndpunktFehler(code, details); };
async function schalterPflicht(): Promise<void> {
  const s = await leseEndpunkteSchalter();
  if (!s.aktiv) fehler('funktion_aus', { schalter: 'modell_endpunkte', quelle: s.quelle });
}

/** Wer fragt: der User (Web-Sitzung, mit Konto) oder eine Agenten-Kennung. */
export type EndpunktAkteur = { art: 'user'; account_id: string | null } | { art: 'identity'; identity_id: string };

// ---------------------------------------------------------------------------------------------
// Rein, testbar
// ---------------------------------------------------------------------------------------------
/** Variablenname je Endpunkt: SYNAPSE_EP_<NAME>_URL / _KEY / _MODELLE (Name in Grossbuchstaben, - -> _). */
export function endpunktVariablen(name: string): { url: string; key: string; modelle: string } {
  const n = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return { url: `SYNAPSE_EP_${n}_URL`, key: `SYNAPSE_EP_${n}_KEY`, modelle: `SYNAPSE_EP_${n}_MODELLE` };
}
export const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');
/** Pfad der Durchleitung (relativ zur Synapse-API). */
export const durchleitungPfad = (name: string): string => `/api/endpunkte/${name}/v1`;

export interface NutzungZeile { project: string; aufrufe: number; fehler: number; tokens_ein: number; tokens_aus: number; dauer_ms: number; letzte_am: string | null }

// ---------------------------------------------------------------------------------------------
// Konto und Rolle
// ---------------------------------------------------------------------------------------------
interface Kennung { id: string; project: string; rolle: string; account_id: string | null }
async function kennung(identity_id: string): Promise<Kennung> {
  if (!/^[0-9a-f-]{36}$/i.test(identity_id)) fehler('kennung_unbekannt');
  const r = await getPool().query<Kennung>(
    "SELECT id::text, project, rolle, account_id::text FROM agent_identitaeten WHERE id = $1 AND status = 'aktiv'", [identity_id]);
  return r.rows[0] ?? fehler('kennung_unbekannt');
}
async function kontoVon(a: EndpunktAkteur): Promise<string> {
  if (a.art === 'user') return a.account_id ?? BESTANDS_KONTO;
  return (await kennung(a.identity_id)).account_id ?? BESTANDS_KONTO;
}

/** Endpunkte, die ein Konto sehen darf: eigene + ihm (Konto) freigegebene. */
async function kontoEndpunktIds(account_id: string): Promise<Set<string>> {
  const r = await getPool().query<{ id: string }>(
    `SELECT e.id::text FROM modell_endpunkte e WHERE e.account_id = $1
     UNION SELECT f.endpunkt_id::text FROM modell_endpunkt_freigaben f WHERE f.art = 'konto' AND f.account_id = $1 AND f.entzogen_am IS NULL`, [account_id]);
  return new Set(r.rows.map((x) => x.id));
}
/** Endpunkte, die fuer ein Projekt freigegeben sind (aktiv, Endpunkt aktiv). */
async function projektEndpunktIds(project: string, konto: string | null): Promise<Set<string>> {
  const r = await getPool().query<{ id: string }>(
    `SELECT f.endpunkt_id::text AS id FROM modell_endpunkt_projektfreigaben_aktiv f
     JOIN modell_endpunkte e ON e.id = f.endpunkt_id
     WHERE f.project = $1 AND e.aktiv
       AND (f.konto_freigabe_id IS NULL OR f.freigebendes_konto_id = $2)`, [project, konto]);
  return new Set(r.rows.map((x) => x.id));
}

// ---------------------------------------------------------------------------------------------
// Sichten
// ---------------------------------------------------------------------------------------------
interface EpZeile { id: string; name: string; anzeige_name: string | null; typ: string; art: 'lan' | 'extern'; herkunft: string; aktiv: boolean; account_id: string | null; parameter: Record<string, unknown>; letzter_test: Record<string, unknown> | null }
async function endpunkte(ids: Set<string>): Promise<EpZeile[]> {
  if (!ids.size) return [];
  const r = await getPool().query<EpZeile>(
    'SELECT id::text, name, anzeige_name, typ, art, herkunft, aktiv, account_id::text, parameter, letzter_test FROM modell_endpunkte WHERE id = ANY($1::uuid[]) ORDER BY name', [[...ids]]);
  return r.rows;
}
async function modelleVon(ids: string[]): Promise<Map<string, string[]>> {
  const m = new Map<string, string[]>();
  if (!ids.length) return m;
  const r = await getPool().query<{ endpunkt_id: string; full_id: string }>(
    'SELECT endpunkt_id::text, full_id FROM model_registry WHERE endpunkt_id = ANY($1::uuid[]) AND enabled ORDER BY full_id', [ids]);
  for (const z of r.rows) m.set(z.endpunkt_id, [...(m.get(z.endpunkt_id) ?? []), z.full_id]);
  return m;
}

export interface AgentenSichtEintrag { name: string; anzeige_name: string | null; typ: string; modelle: string[]; variablen: ReturnType<typeof endpunktVariablen> }
/** Sicht jeder Kennung im Projekt: nur, DASS es Endpunkte gibt (Name, Typ, Modelle, Variablennamen). */
export async function agentenSicht(project: string, konto: string | null = null): Promise<AgentenSichtEintrag[]> {
  await schalterPflicht();
  const eps = await endpunkte(await projektEndpunktIds(project, konto));
  const mod = await modelleVon(eps.map((e) => e.id));
  return eps.map((e) => ({ name: e.name, anzeige_name: e.anzeige_name, typ: e.typ, modelle: mod.get(e.id) ?? [], variablen: endpunktVariablen(e.name) }));
}

export interface KoordinatorSichtEintrag extends AgentenSichtEintrag {
  id: string; art: 'lan' | 'extern'; aktiv: boolean; eigen: boolean; datenhinweis?: string; regeln: Record<string, ModellRegel>;
  parameter: Record<string, { wert: unknown; quelle: ParamQuelle }>;
  projekte: Array<{ project: string; freigegeben_am: string; gesetzt_von: string }>; im_projekt: boolean;
  last: NutzungZeile[]; letzte_nutzung: string | null; laeuft_gerade: number;
}
/** Sicht des Koordinators (oder Users): Endpunkte seines Kontos + ihm freigegebene, mit Verteilung, Last, letzter Nutzung. */
export async function koordinatorSicht(akteur: EndpunktAkteur, tage = 30): Promise<{ konto: string; project: string | null; endpunkte: KoordinatorSichtEintrag[] }> {
  await schalterPflicht();
  let project: string | null = null;
  if (akteur.art === 'identity') {
    const k = await kennung(akteur.identity_id);
    if (k.rolle !== 'koordinator') fehler('recht_fehlt', { grund: 'Details zu Endpunkten sieht nur der Koordinator (oder der User).' });
    project = k.project;
  }
  const konto = await kontoVon(akteur);
  const eps = await endpunkte(await kontoEndpunktIds(konto));
  const ids = eps.map((e) => e.id);
  const mod = await modelleVon(ids);
  const fr = ids.length ? (await getPool().query<{ endpunkt_id: string; project: string; am: Date; gesetzt_von: string }>(
    `SELECT DISTINCT ON (endpunkt_id, project) endpunkt_id::text, project, am, gesetzt_von
     FROM modell_endpunkt_projektfreigaben_aktiv
     WHERE endpunkt_id = ANY($1::uuid[]) AND
       (konto_freigabe_id IS NULL OR freigebendes_konto_id = $2 OR
        EXISTS (SELECT 1 FROM modell_endpunkte e WHERE e.id = endpunkt_id AND e.account_id = $2))
     ORDER BY endpunkt_id, project, konto_freigabe_id NULLS FIRST, am`, [ids, konto])).rows : [];
  const nu = ids.length ? (await getPool().query<{ endpunkt_id: string } & NutzungZeile>(
    `SELECT endpunkt_id::text, project, SUM(aufrufe)::int AS aufrufe, SUM(fehler)::int AS fehler, SUM(tokens_ein)::bigint::float8 AS tokens_ein,
       SUM(tokens_aus)::bigint::float8 AS tokens_aus, SUM(dauer_ms)::bigint::float8 AS dauer_ms, MAX(letzte_am)::text AS letzte_am
     FROM modell_endpunkt_nutzung WHERE endpunkt_id = ANY($1::uuid[]) AND tag >= CURRENT_DATE - $2::int GROUP BY endpunkt_id, project ORDER BY project`,
    [ids, Math.max(1, Math.min(365, Math.trunc(tage)))])).rows : [];
  const be = ids.length ? (await getPool().query<{ endpunkt_id: string; n: number }>(
    'SELECT endpunkt_id::text, COUNT(*)::int AS n FROM modell_endpunkt_belegung WHERE endpunkt_id = ANY($1::uuid[]) AND bis > NOW() GROUP BY endpunkt_id', [ids])).rows : [];
  return { konto, project, endpunkte: eps.map((e) => {
    const p = wirksameParameter(e.parameter ?? {}, (e.letzter_test?.ausgelesen ?? null) as Record<string, unknown> | null, e.art);
    const last = nu.filter((x) => x.endpunkt_id === e.id).map(({ endpunkt_id: _x, ...rest }) => rest);
    const projekte = fr.filter((x) => x.endpunkt_id === e.id).map((x) => ({ project: x.project, freigegeben_am: x.am.toISOString(), gesetzt_von: x.gesetzt_von }));
    return {
      id: e.id, name: e.name, anzeige_name: e.anzeige_name, typ: e.typ, art: e.art, aktiv: e.aktiv, eigen: e.account_id === konto,
      ...(e.herkunft === 'tray' ? { datenhinweis: TRAY_ENDPUNKT_DATENHINWEIS } : {}),
      modelle: mod.get(e.id) ?? [], variablen: endpunktVariablen(e.name), regeln: (p.modell_regeln?.wert ?? {}) as Record<string, ModellRegel>, parameter: p,
      projekte, im_projekt: project !== null && projekte.some((x) => x.project === project),
      last, letzte_nutzung: last.reduce<string | null>((m, x) => (x.letzte_am && (!m || x.letzte_am > m) ? x.letzte_am : m), null),
      laeuft_gerade: be.find((x) => x.endpunkt_id === e.id)?.n ?? 0,
    };
  }) };
}

// ---------------------------------------------------------------------------------------------
// Freigaben
// ---------------------------------------------------------------------------------------------
async function sichtbarerEndpunkt(akteur: EndpunktAkteur, name: string): Promise<{ id: string; name: string; besitzer: string | null; konto: string; herkunft: string }> {
  const konto = await kontoVon(akteur);
  const r = await getPool().query<{ id: string; name: string; account_id: string | null; herkunft: string }>('SELECT id::text, name, account_id::text, herkunft FROM modell_endpunkte WHERE name = $1', [String(name ?? '').trim().toLowerCase()]);
  const e = r.rows[0];
  if (!e || !(await kontoEndpunktIds(konto)).has(e.id)) return fehler('endpunkt_unbekannt', { name });
  return { id: e.id, name: e.name, besitzer: e.account_id, konto, herkunft: e.herkunft };
}

/**
 * Projektfreigabe. User: jedes Projekt. Koordinator: nur sein Projekt und NUR mit User-Zustimmung (Wortlaut, mind. 2 Zeichen),
 * die im Audit (user_zustimmung) landet. Wiederholung ist ein No-op.
 */
export async function gibProjektFrei(akteur: EndpunktAkteur, e: { name: string; project?: string; user_zustimmung?: unknown; grund?: unknown }):
  Promise<{ freigegeben: boolean; schon_frei: boolean; project: string; endpunkt: string; datenhinweis?: string }> {
  await schalterPflicht();
  let project = typeof e.project === 'string' ? e.project.trim() : '';
  let von = 'user';
  let zustimmung: string | null = typeof e.user_zustimmung === 'string' && e.user_zustimmung.trim() ? e.user_zustimmung.trim().slice(0, 500) : null;
  if (akteur.art === 'identity') {
    const k = await kennung(akteur.identity_id);
    if (k.rolle !== 'koordinator') fehler('recht_fehlt', { grund: 'Endpunkte gibt nur der Koordinator des Projekts frei (mit User-Zustimmung).' });
    if (project && project !== k.project) fehler('recht_fehlt', { grund: 'Nur fuer das eigene Projekt', eigenes_projekt: k.project });
    project = k.project;
    if (!zustimmung || zustimmung.length < 2) fehler('user_zustimmung_fehlt', { hinweis: 'Erst den User fragen; seine Antwort (z. B. „ja“) als user_zustimmung mitgeben.' });
    von = 'koordinator:' + k.id;
  } else {
    zustimmung = zustimmung ?? 'User selbst (Web-UI)';
  }
  if (!project || project.length > 100) fehler('projekt_fehlt');
  const ep = await sichtbarerEndpunkt(akteur, e.name);
  const r = await getPool().query(
    `INSERT INTO modell_endpunkt_projektfreigaben
       (endpunkt_id, project, freigebendes_konto_id, konto_freigabe_id, gesetzt_von, user_zustimmung, grund)
     SELECT e.id, $2, $6, k.id, $3, $4, $5
     FROM modell_endpunkte e
     JOIN auth_accounts b ON b.id = e.account_id AND NOT b.gesperrt
     JOIN auth_accounts a ON a.id = $6 AND NOT a.gesperrt
     LEFT JOIN modell_endpunkt_freigaben k ON k.endpunkt_id = e.id AND k.art = 'konto'
       AND k.account_id = a.id AND k.entzogen_am IS NULL
     WHERE e.id = $1 AND (e.account_id = a.id OR k.id IS NOT NULL)
     ON CONFLICT DO NOTHING`,
    [ep.id, project, von, zustimmung, typeof e.grund === 'string' ? e.grund.slice(0, 500) : null, ep.konto]);
  return { freigegeben: (r.rowCount ?? 0) > 0, schon_frei: (r.rowCount ?? 0) === 0, project, endpunkt: ep.name,
    ...(ep.herkunft === 'tray' ? { datenhinweis: TRAY_ENDPUNKT_DATENHINWEIS } : {}) };
}

/** Projektfreigabe entziehen (User; Koordinator nur im eigenen Projekt). Laufende Tokens des Projekts werden sofort ungueltig. */
export async function entzieheProjekt(akteur: EndpunktAkteur, e: { name: string; project?: string }): Promise<{ entzogen: number }> {
  await schalterPflicht();
  let project = typeof e.project === 'string' ? e.project.trim() : '';
  let von = 'user';
  if (akteur.art === 'identity') {
    const k = await kennung(akteur.identity_id);
    if (k.rolle !== 'koordinator' || (project && project !== k.project)) fehler('recht_fehlt');
    project = k.project; von = 'koordinator:' + k.id;
  }
  const ep = await sichtbarerEndpunkt(akteur, e.name);
  const r = await getPool().query(
    `UPDATE modell_endpunkt_projektfreigaben
     SET entzogen_am = NOW(), entzogen_von = $3
     WHERE endpunkt_id = $1 AND project = $2 AND entzogen_am IS NULL AND freigebendes_konto_id = $4`,
    [ep.id, project, von, ep.konto]);
  return { entzogen: r.rowCount ?? 0 };
}

/** Mit einem anderen Konto teilen (nur der User als Besitzer). Gesperrte/unbekannte Konten nie. */
export async function teileMitKonto(akteur: EndpunktAkteur, e: { name: string; account_id: unknown; grund?: unknown; entziehen?: boolean }): Promise<{ geaendert: boolean }> {
  await schalterPflicht();
  if (akteur.art !== 'user') fehler('recht_fehlt', { grund: 'Teilen mit anderen Konten nur durch den User.' });
  const ep = await sichtbarerEndpunkt(akteur, e.name);
  if ((ep.besitzer ?? BESTANDS_KONTO) !== ep.konto) fehler('recht_fehlt', { grund: 'Nur eigene Endpunkte lassen sich teilen.' });
  const ziel = typeof e.account_id === 'string' ? e.account_id : '';
  if (!/^[0-9a-f-]{36}$/i.test(ziel) || ziel === ep.konto) fehler('konto_ungueltig');
  const acc = await getPool().query<{ gesperrt: boolean }>('SELECT gesperrt FROM auth_accounts WHERE id = $1', [ziel]);
  if (!acc.rows[0]) fehler('konto_unbekannt');
  if (e.entziehen) {
    const r = await getPool().query("UPDATE modell_endpunkt_freigaben SET entzogen_am = NOW(), entzogen_von = 'user' WHERE endpunkt_id = $1 AND art = 'konto' AND account_id = $2 AND entzogen_am IS NULL", [ep.id, ziel]);
    return { geaendert: (r.rowCount ?? 0) > 0 };
  }
  if (acc.rows[0]!.gesperrt) fehler('konto_gesperrt');
  const r = await getPool().query(
    "INSERT INTO modell_endpunkt_freigaben (endpunkt_id, art, account_id, gesetzt_von, user_zustimmung, grund) VALUES ($1, 'konto', $2, 'user', 'User selbst', $3) ON CONFLICT DO NOTHING",
    [ep.id, ziel, typeof e.grund === 'string' ? e.grund.slice(0, 500) : null]);
  return { geaendert: (r.rowCount ?? 0) > 0 };
}

// ---------------------------------------------------------------------------------------------
// Variablen (kurzlebige Tokens) und Durchleitung
// ---------------------------------------------------------------------------------------------
/**
 * Werte der Variablen fuer eine Kennung in ihrem Projekt (nur fuer Endpunkte, die dort freigegeben sind).
 * Token gilt ttl_s (Standard 12 h, hoechstens 24 h); alte abgelaufene Tokens werden nebenbei entfernt.
 */
export async function variablenWerte(identity_id: string, basis_url: string, ttl_s = 43_200): Promise<Record<string, string>> {
  await schalterPflicht();
  const k = await kennung(identity_id);
  const eps = await endpunkte(await projektEndpunktIds(k.project, k.account_id));
  const mod = await modelleVon(eps.map((e) => e.id));
  await getPool().query('DELETE FROM modell_endpunkt_token WHERE ablauf < NOW()');
  const aus: Record<string, string> = {};
  const ttl = Math.max(60, Math.min(86_400, Math.trunc(ttl_s)));
  for (const e of eps) {
    const token = 'sep_' + randomBytes(32).toString('hex');
    const r = await getPool().query(
      `INSERT INTO modell_endpunkt_token (hash, endpunkt_id, project, identity_id, ablauf, projektfreigabe_id)
       SELECT $1, e.id, f.project, a.id::uuid, NOW() + make_interval(secs => $5), f.id
       FROM modell_endpunkt_projektfreigaben_aktiv f
       JOIN modell_endpunkte e ON e.id = f.endpunkt_id AND e.aktiv
       JOIN agent_identitaeten a ON a.id = $4 AND a.project = f.project AND a.status = 'aktiv'
       JOIN auth_accounts k ON k.id = a.account_id AND NOT k.gesperrt
       WHERE f.endpunkt_id = $2 AND f.project = $3
         AND (f.konto_freigabe_id IS NULL OR f.freigebendes_konto_id = k.id)
       ORDER BY f.konto_freigabe_id NULLS FIRST, f.am, f.id LIMIT 1`,
      [tokenHash(token), e.id, k.project, k.id, ttl]);
    if (!r.rowCount) continue;
    const v = endpunktVariablen(e.name);
    aus[v.url] = basis_url.replace(/\/+$/, '') + durchleitungPfad(e.name);
    aus[v.key] = token;
    aus[v.modelle] = (mod.get(e.id) ?? []).join(',');
  }
  return aus;
}

/** Prueft ein Durchleitungs-Token gegen Endpunktnamen, Ablauf, aktive Projektfreigabe und Endpunkt aktiv. */
export async function pruefeDurchleitung(name: string, token: string): Promise<{ endpunkt_id: string; name: string; project: string; identity_id: string | null }> {
  await schalterPflicht();
  if (!/^sep_[0-9a-f]{64}$/.test(token)) fehler('token_ungueltig');
  const r = await getPool().query<{ endpunkt_id: string; name: string; project: string; identity_id: string | null }>(
    `SELECT t.endpunkt_id::text, e.name, t.project, t.identity_id::text
     FROM modell_endpunkt_token t JOIN modell_endpunkte e ON e.id = t.endpunkt_id
     JOIN modell_endpunkt_projektfreigaben_aktiv f ON f.id = t.projektfreigabe_id
       AND f.endpunkt_id = t.endpunkt_id AND f.project = t.project
     JOIN agent_identitaeten a ON a.id = t.identity_id::text AND a.project = t.project AND a.status = 'aktiv'
     JOIN auth_accounts k ON k.id = a.account_id AND NOT k.gesperrt
     WHERE t.hash = $1 AND t.ablauf > NOW() AND e.aktiv AND e.name = $2
       AND (f.konto_freigabe_id IS NULL OR f.freigebendes_konto_id = k.id)`,
    [tokenHash(token), name]);
  return r.rows[0] ?? fehler('token_ungueltig');
}

/**
 * Belegt ein Modell fuer einen Aufruf (Regeln je Modell). Serialisiert je Endpunkt (Advisory-Lock in der Transaktion), Lease lease_s.
 * Liefert die Belegungs-ID (zum Freigeben) oder wirft modell_nie|modell_voll|modell_gesperrt.
 */
export async function belegeModell(endpunkt_id: string, modell: string, project: string, identity_id: string | null, lease_s = 900): Promise<string> {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['modell_endpunkt:' + endpunkt_id]);
    const e = await c.query<{ parameter: Record<string, unknown> }>('SELECT parameter FROM modell_endpunkte WHERE id = $1', [endpunkt_id]);
    const regeln = (e.rows[0]?.parameter?.modell_regeln ?? {}) as Record<string, ModellRegel>;
    const lauf = await c.query<{ modell: string }>('SELECT modell FROM modell_endpunkt_belegung WHERE endpunkt_id = $1 AND bis > NOW()', [endpunkt_id]);
    const ok = modellStartErlaubt(regeln, modell, lauf.rows.map((x) => x.modell));
    if (!ok.erlaubt) { await c.query('ROLLBACK'); return fehler(ok.grund, { modell, ...(ok.durch ? { durch: ok.durch } : {}), ...(ok.max !== undefined ? { max: ok.max } : {}) }); }
    const r = await c.query<{ id: string }>(
      'INSERT INTO modell_endpunkt_belegung (endpunkt_id, modell, project, identity_id, bis) VALUES ($1, $2, $3, $4, NOW() + make_interval(secs => $5)) RETURNING id::text',
      [endpunkt_id, modell, project, identity_id, Math.max(10, Math.min(7200, Math.trunc(lease_s)))]);
    await c.query('DELETE FROM modell_endpunkt_belegung WHERE bis < NOW() - INTERVAL \'1 hour\'');
    await c.query('COMMIT');
    return r.rows[0]!.id;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }
}
export async function gibModellFrei(belegung_id: string): Promise<void> {
  await getPool().query('DELETE FROM modell_endpunkt_belegung WHERE id = $1', [belegung_id]);
}

/**
 * Besitzpruefung fuer die Web-/Hauptagent-Verwaltung: nurEigen=true (aendern, loeschen, Modelle uebernehmen) verlangt das eigene Konto,
 * sonst reicht eigen oder geteilt (testen). konto null = kein Kontobetrieb -> Bestand-Konto.
 */
export async function pruefeEndpunktKonto(endpunkt_id: string, konto: string | null, nurEigen: boolean): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(endpunkt_id)) fehler('endpunkt_unbekannt', { id: endpunkt_id });
  const k = konto ?? BESTANDS_KONTO;
  const r = await getPool().query<{ eigen: boolean; geteilt: boolean }>(
    `SELECT (e.account_id = $2) AS eigen, EXISTS (SELECT 1 FROM modell_endpunkt_freigaben f WHERE f.endpunkt_id = e.id AND f.art = 'konto'
       AND f.account_id = $2 AND f.entzogen_am IS NULL) AS geteilt FROM modell_endpunkte e WHERE e.id = $1`, [endpunkt_id, k]);
  const z = r.rows[0];
  if (!z || (!z.eigen && !z.geteilt)) fehler('endpunkt_unbekannt', { id: endpunkt_id });
  if (nurEigen && !z!.eigen) fehler('recht_fehlt', { grund: 'Geteilte Endpunkte aendert nur ihr Besitzer.' });
}

/** Sichtbare lokale Ollama-Modelle. API-Agenten brauchen zusätzlich eine aktive Projektfreigabe. */
export async function leseOllamaAliase(project: string | null, identityId?: string): Promise<string[]> {
  const konto = aktuellerAccountZugang()?.accountId ?? (accountsErzwungen() ? null : BESTANDS_KONTO);
  const r = await getPool().query<{ alias: string }>(
    `WITH zugang AS (
       SELECT CASE WHEN $2::text IS NULL THEN $3::uuid ELSE (
         SELECT COALESCE(i.account_id, $3::uuid) FROM agent_identitaeten i WHERE i.id::text=$2 AND i.project=$1 AND i.status='aktiv'
       ) END AS konto
     )
     SELECT m.alias FROM model_registry m JOIN modell_endpunkte e ON e.id=m.endpunkt_id
     JOIN zugang z ON z.konto IS NOT NULL JOIN auth_accounts a ON a.id=z.konto AND NOT a.gesperrt
     WHERE m.provider='ollama-api' AND m.enabled AND e.aktiv AND e.typ='ollama' AND e.art='lan' AND e.herkunft='manuell'
       AND (e.account_id=z.konto OR EXISTS (
         SELECT 1 FROM modell_endpunkt_freigaben f WHERE f.endpunkt_id=e.id AND f.art='konto' AND f.account_id=z.konto AND f.entzogen_am IS NULL
       ))
       AND ($1::text IS NULL OR $1=$4 OR EXISTS (
         SELECT 1 FROM modell_endpunkt_projektfreigaben_aktiv f WHERE f.endpunkt_id=e.id AND f.project=$1
           AND (f.konto_freigabe_id IS NULL OR f.freigebendes_konto_id=z.konto)
       ))`, [project, identityId ?? null, konto, HAUPTAGENT_PROJEKT]);
  return r.rows.map(z => z.alias);
}

export async function pruefeOllamaModell(alias: string, project: string, identityId?: string): Promise<void> {
  await schalterPflicht();
  if (!(await leseOllamaAliase(project, identityId)).includes(alias)) fehler('ollama_endpunkt_freigabe_fehlt', {
    hinweis: 'Unter Anbindungen den Ollama-Endpunkt testen, das lokale Modell übernehmen und den Endpunkt für das Projekt freigeben.',
  });
}

/** NUR fuer die Durchleitung: echte Basis-URL und Schluessel eines Endpunkts. Nie in eine Antwort geben. */
export async function endpunktZiel(endpunkt_id: string): Promise<{ basis: string; key: string | null; zeitlimit_ms: number }> {
  const r = await getPool().query<{ id: string; basis_url: string; chiffre: string | null; schluessel_id: string | null; parameter: Record<string, unknown>; art: 'lan' | 'extern' }>(
    'SELECT id::text, basis_url, chiffre, schluessel_id, parameter, art FROM modell_endpunkte WHERE id = $1 AND aktiv AND herkunft <> \'tray\'', [endpunkt_id]);
  const z = r.rows[0] ?? fehler('endpunkt_aus');
  let key: string | null = null;
  if (z.chiffre) { try { key = entschluesseleAgentToken(z.chiffre, 'modell-endpunkt:' + z.id, z.schluessel_id); } catch { fehler('schluessel_nicht_lesbar'); } }
  const p = wirksameParameter(z.parameter ?? {}, null, z.art);
  const s = typeof p.zeitlimit_s?.wert === 'number' ? p.zeitlimit_s.wert : 600;
  return { basis: z.basis_url.trim().replace(/\/+$/, ''), key, zeitlimit_ms: s * 1000 };
}

/** Last zaehlen (Tagesaggregat je Endpunkt/Modell/Projekt). */
export async function zaehleNutzung(endpunkt_id: string, modell: string, project: string, n: { ok: boolean; dauer_ms: number; tokens_ein?: number; tokens_aus?: number }): Promise<void> {
  await getPool().query(
    `INSERT INTO modell_endpunkt_nutzung (endpunkt_id, modell, project, tag, aufrufe, fehler, tokens_ein, tokens_aus, dauer_ms, letzte_am)
     VALUES ($1, $2, $3, CURRENT_DATE, 1, $4, $5, $6, $7, NOW())
     ON CONFLICT (endpunkt_id, modell, project, tag) DO UPDATE SET aufrufe = modell_endpunkt_nutzung.aufrufe + 1,
       fehler = modell_endpunkt_nutzung.fehler + EXCLUDED.fehler, tokens_ein = modell_endpunkt_nutzung.tokens_ein + EXCLUDED.tokens_ein,
       tokens_aus = modell_endpunkt_nutzung.tokens_aus + EXCLUDED.tokens_aus, dauer_ms = modell_endpunkt_nutzung.dauer_ms + EXCLUDED.dauer_ms, letzte_am = NOW()`,
    [endpunkt_id, (modell || '(ohne Modell)').slice(0, 200), project, n.ok ? 0 : 1, Math.max(0, Math.trunc(n.tokens_ein ?? 0)), Math.max(0, Math.trunc(n.tokens_aus ?? 0)), Math.max(0, Math.trunc(n.dauer_ms))]);
}
