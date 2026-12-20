/**
 * P22-T334 (Befund 383be560, Freigabe Koordinator 09.11.2026): Hilfen beim Anlegen/Starten von Agenten aus Chats.
 *
 * K4 SPAWN-ORT (Schalter spawn_ort_ableiten): specialist spawn/spawn_batch OHNE ort nimmt nicht mehr pauschal 'pc':
 *   1. vorhandene Ziel-Identitaet (gleicher Name im Projekt, aktiv) mit start_ort container|daemon -> container|pc (ziel_startort),
 *   2. sonst Startort des Aufrufers (Fremdprojekt-Identitaet bzw. Principal; container -> container, aufrufer_startort),
 *   3. sonst 'pc' (standard).
 *   'container' nur, wenn jedes Modell dort unterstützt wird. Bei agy prüft der tatsächliche Container-Start die Bereitschaft.
 *   Ist 'pc' gewaehlt und fuer das Projekt kein PC-Daemon verbunden (daemon_heartbeats, DAEMON_HEARTBEAT_ALIVE_SEC), weist der
 *   REST-Weg sofort mit pc_daemon_nicht_verbunden ab statt einen Job einzureihen, der nach 30 s verfaellt. Die Antwort nennt
 *   ort, ort_quelle und ort_debug. Ein ausdrueckliches ort bleibt unveraendert. AUS/Lesefehler = Bestand.
 * K6 AGENTENVERWALTUNG (Schalter agentenverwaltung_stand): Fehlantworten von specialist spawn/spawn_batch und admin
 *   agent_vorbereiten tragen den Stand ALLER Schalter des Pakets (agenten_ausweis ueber den Ausweis-Kern, profilverwaltung,
 *   spezialisten_container, kontingent_delegiert, runtime_agenten_steuerung, plattform_agent_modellwechsel), die fehlenden auf
 *   einmal. Der Standard EIN in aktiven Projekten kommt unveraendert aus P22-T311 (Katalog, keiner davon ist Ausnahme).
 * K10 AUFRUF-HILFEN (Schalter aufruf_hilfen): Projektname ohne Gross-/Kleinschreibung aufloesen (genau ein Treffer in projects,
 *   sonst unveraendert; gelesen global, das Projekt ist ja noch unklar) mit Hinweis; Fehlantworten der Aktionen oben tragen einen
 *   Beispielaufruf (Feld beispiel).
 * Alle drei: Produkt-Schalter je Projekt/global, Standard AUS bis Abnahme (NICHT_FREIGEGEBEN, NUR_AUSDRUECKLICH). Keine Funktion wirft.
 */
import { getPool } from '../db/client.js';
import {
  leseAusweisKern, leseProfilProduktSchalter, leseProfilProduktSchalterGepuffert, projektAktivFuerSchalter, schalterKatalogEintrag,
  type ProfilProduktFunktion,
} from './agent-profil-schalter.js';
import { aktuellerAgentAufruf } from './agent-bezug.js';
import { DAEMON_HEARTBEAT_ALIVE_SEC, getDaemonHeartbeat, isDaemonAliveForProject } from './daemon-heartbeat.js';
import { istVirtuellesProjekt } from './virtuelle-projekte.js';

export const SPAWN_ORT_ABLEITEN_FUNKTION = 'spawn_ort_ableiten' as const;
export const AGENTENVERWALTUNG_STAND_FUNKTION = 'agentenverwaltung_stand' as const;
export const AUFRUF_HILFEN_FUNKTION = 'aufruf_hilfen' as const;
/** K5: aktive Projekte ohne Kontingentzeile -> unbegrenztes Container-Kontingent (gelesen in agent-container.ts). */
export const KONTINGENT_UNBEGRENZT_FUNKTION = 'kontingent_unbegrenzt' as const;
/** K5: Zahl fuer "unbegrenzt" (immer zusammen mit unbegrenzt:true); die globale Obergrenze P22-T85 bleibt davon unberuehrt. */
export const KONTINGENT_UNBEGRENZT_WERT = Number.MAX_SAFE_INTEGER;
/** K7: Koordinatoren duerfen API-Modelle nutzen (Weg: API-Laufwahl, Freigabe/Budget je Projekt bleiben). */
export const API_RUNTIME_KOORDINATOREN_FUNKTION = 'api_runtime_koordinatoren' as const;
export const API_LAUFWAHL_ROUTE = 'POST /api/main-agent/api/laeufe/starten' as const;
/** K6: das Agentenverwaltungs-Paket (Standard EIN in aktiven Projekten ueber P22-T311). */
export const AGENTENVERWALTUNG_PAKET = ['agenten_ausweis', 'profilverwaltung', 'spezialisten_container', 'kontingent_delegiert',
  'runtime_agenten_steuerung', 'plattform_agent_modellwechsel'] as const;
/** K10: Beispielaufrufe je tool.action fuer Fehlantworten. */
export const AUFRUF_BEISPIELE: Readonly<Record<string, string>> = {
  'specialist.spawn': 'specialist(action:"spawn", project:"<projekt>", name:"<name>", model:"sonnet", expertise:"<Fachgebiet>", task:"<Auftrag>", ort:"container")',
  'specialist.spawn_batch': 'specialist(action:"spawn_batch", project:"<projekt>", ort:"container", specialists:[{name:"<name>", model:"sonnet", expertise:"<Fachgebiet>", task:"<Auftrag>"}])',
  'admin.agent_vorbereiten': 'admin(action:"agent_vorbereiten", project:"<projekt>", agent_name:"<name>", rolle:"spezialist", startart:"spezialist", grund:"<warum, mindestens 10 Zeichen>")',
};
const HILFE_AKTIONEN = new Set(Object.keys(AUFRUF_BEISPIELE));

async function schalterAn(funktion: string, project: string | null): Promise<boolean> {
  try { return (await leseProfilProduktSchalter(funktion as ProfilProduktFunktion, project)).aktiv === true; } catch { return false; }
}

// ---------------------------------------------------------------------------------------------
// K4 Spawn-Ort
// ---------------------------------------------------------------------------------------------
export type SpawnOrtQuelle = 'ziel_startort' | 'aufrufer_startort' | 'standard';
export interface SpawnOrtWahl { ort: 'container' | 'pc'; quelle: SpawnOrtQuelle; debug: Record<string, unknown> }

async function startOrt(sql: string, werte: unknown[]): Promise<string | null> {
  const r = await getPool().query<{ start_ort: string | null }>(sql, werte);
  return r.rows[0]?.start_ort ?? null;
}

/** null = Schalter AUS oder Lesefehler (Bestand: Standard 'pc' ohne Pruefung). */
export async function waehleSpawnOrt(e: { project: string; action: string; name?: unknown; model?: unknown; specialists?: unknown }): Promise<SpawnOrtWahl | null> {
  try {
    if (!e.project || !(await schalterAn(SPAWN_ORT_ABLEITEN_FUNKTION, e.project))) return null;
    const debug: Record<string, unknown> = { schalter: SPAWN_ORT_ABLEITEN_FUNKTION };
    let ort: SpawnOrtWahl['ort'] = 'pc';
    let quelle: SpawnOrtQuelle = 'standard';
    if (e.action === 'spawn' && typeof e.name === 'string' && e.name.trim()) {
      const z = await startOrt("SELECT start_ort FROM agent_identitaeten WHERE project = $1 AND agent_id = $2 AND status = 'aktiv' LIMIT 1",
        [e.project, e.name.trim()]);
      debug.ziel_startort = z;
      if (z === 'container' || z === 'daemon') { ort = z === 'container' ? 'container' : 'pc'; quelle = 'ziel_startort'; }
    }
    if (quelle === 'standard') {
      const k = aktuellerAgentAufruf();
      const p = k?.principal;
      const id = k?.fremdprojekt?.identity_id ?? (p && p.art === 'identity' ? p.identity_id : null);
      debug.aufrufer_identity_id = id;
      if (id) {
        const a = await startOrt('SELECT start_ort FROM agent_identitaeten WHERE id = $1', [id]);
        debug.aufrufer_startort = a;
        if (a === 'container') { ort = 'container'; quelle = 'aufrufer_startort'; }
      }
    }
    if (ort === 'container') {
      const { runtimeFuerModell } = await import('./agent-container.js');
      const { AGY_MODELL_SCHLUESSEL } = await import('./anbindung-freigaben.js');
      const modelle = e.action === 'spawn_batch'
        ? (Array.isArray(e.specialists) ? e.specialists.map((s) => (s && typeof s === 'object' ? (s as Record<string, unknown>).model : undefined)) : [])
        : [e.model];
      const ohne: unknown[] = [];
      for (const m of modelle) {
        const modell = typeof m === 'string' ? m.trim() : null;
        if (modell && (modell === 'antigravity' || AGY_MODELL_SCHLUESSEL.test(modell))) continue;
        if (!(await runtimeFuerModell(modell))) ohne.push(modell);
      }
      if (modelle.length === 0 || ohne.length > 0) {
        debug.container_verworfen = { grund: 'modell_ohne_container_runtime', modelle: ohne, vorher: quelle };
        ort = 'pc';
        quelle = 'standard';
      }
    }
    return { ort, quelle, debug };
  } catch {
    return null;
  }
}

/** REST-Weg mit gewaehltem 'pc': ohne verbundenen PC-Daemon sofort abweisen (sonst null). */
export async function pcDaemonAbweisung(project: string, wahl: SpawnOrtWahl, action: string): Promise<Record<string, unknown> | null> {
  try {
    if (await isDaemonAliveForProject(project)) return null;
    const hb = await getDaemonHeartbeat(project).catch(() => null);
    const zuletzt = hb?.last_seen instanceof Date ? hb.last_seen.toISOString() : null;
    return {
      success: false, error: 'pc_daemon_nicht_verbunden', ort: 'pc', ort_quelle: wahl.quelle,
      message: `Fuer das Projekt "${project}" ist kein PC-Daemon verbunden (letztes Lebenszeichen: ${zuletzt ?? 'keins'}). `
        + `Ein Start am PC wuerde nach 30 s verfallen; nichts wurde gestartet. Im Runtime-Container starten: ort:"container" `
        + `(Schalter spezialisten_container und Kontingent: admin(action:"container_kontingent", project:"${project}")).`,
      beispiel: AUFRUF_BEISPIELE['specialist.' + action] ?? AUFRUF_BEISPIELE['specialist.spawn'],
      ort_debug: { ...wahl.debug, pc_daemon: { verbunden: false, hostname: hb?.hostname ?? null, last_seen: zuletzt, fenster_s: DAEMON_HEARTBEAT_ALIVE_SEC } },
    };
  } catch {
    return null;
  }
}

/** Antwort (auch MCP-Huelle {content:[{type:'text',text}]}) um ort, ort_quelle und ort_debug ergaenzen. */
export async function mitSpawnOrt(antwort: unknown, wahl: SpawnOrtWahl): Promise<Record<string, unknown>> {
  const roh = (antwort && typeof antwort === 'object' ? antwort : {}) as Record<string, unknown>;
  let inhalt: Record<string, unknown> = roh;
  try {
    const { werkzeugErgebnis } = await import('./hauptagent-lauf.js');
    inhalt = werkzeugErgebnis(roh) ?? roh;
  } catch { /* Huelle bleibt */ }
  return { ...inhalt, ort: inhalt.ort ?? wahl.ort, ort_quelle: wahl.quelle, ort_debug: wahl.debug };
}

// ---------------------------------------------------------------------------------------------
// K6 Stand der Agentenverwaltung
// ---------------------------------------------------------------------------------------------
export async function agentenverwaltungStand(project: string): Promise<Record<string, unknown>> {
  const schalter: Array<Record<string, unknown>> = [];
  for (const f of AGENTENVERWALTUNG_PAKET) {
    const katalog = schalterKatalogEintrag(f);
    try {
      if (f === 'agenten_ausweis') {
        const s = await leseAusweisKern(project);
        schalter.push({ funktion: f, aktiv: s.aktiv, quelle: s.quelle, letzter_fehler: s.letzter_fehler,
          standard_aktive_projekte: katalog.standard_aktive_projekte });
      } else {
        const s = await leseProfilProduktSchalter(f as ProfilProduktFunktion, project);
        schalter.push({ funktion: f, aktiv: s.aktiv, quelle: s.quelle, wert_quelle: s.wert_quelle ?? null, letzter_fehler: s.letzter_fehler ?? null,
          standard_aktive_projekte: katalog.standard_aktive_projekte });
      }
    } catch {
      schalter.push({ funktion: f, aktiv: false, quelle: 'nicht_lesbar', standard_aktive_projekte: katalog.standard_aktive_projekte });
    }
  }
  const fehlend = schalter.filter((s) => s.aktiv !== true).map((s) => String(s.funktion));
  const projektAktiv = await projektAktivFuerSchalter(project).catch(() => null);
  const hinweis = fehlend.length === 0 ? 'Alle Schalter der Agentenverwaltung sind EIN.'
    : `Fehlende Schalter (alle auf einmal): ${fehlend.join(', ')}. `
      + (projektAktiv === true ? '' : 'Das Projekt ist nicht aktiv; in aktiven Projekten gelten sie ohne Zeile als EIN (P22-T311). ')
      + `Setzen (User/Koordinator): admin(action:"profil_schalter_setzen", project:"${project}", profil_scope:"projekt", profil_funktion:"<name>", aktiv:true, grund:"<Grund>").`;
  return { project, vollstaendig: fehlend.length === 0, fehlend, projekt_aktiv: projektAktiv, schalter, hinweis };
}

/** K6 + K10: Fehlantwort (success:false) von specialist spawn/spawn_batch bzw. admin agent_vorbereiten ergaenzen. Erfolg unveraendert. */
export async function ergaenzeFehlerHilfen(antwort: Record<string, unknown>, e: { tool: string; action: string; project: unknown }): Promise<Record<string, unknown>> {
  const schluessel = e.tool + '.' + e.action;
  if (!antwort || antwort.success !== false || !HILFE_AKTIONEN.has(schluessel)) return antwort;
  const project = typeof e.project === 'string' && e.project.trim() ? e.project.trim() : null;
  const aus: Record<string, unknown> = { ...antwort };
  try {
    // P22-T287 (07e01c38): Zusaetze der EIGENEN Fehlantwort je Kennung - Regel je Agent fuer den Aufrufer vor projekt/global.
    const { zielRegelFuer } = await import('./ziel-aufrufer-regel.js');
    const fuerAufrufer = async (f: string) => (await zielRegelFuer(f, project)) ?? await schalterAn(f, project);
    if (aus.beispiel === undefined && await fuerAufrufer(AUFRUF_HILFEN_FUNKTION)) aus.beispiel = AUFRUF_BEISPIELE[schluessel];
    if (project && await fuerAufrufer(AGENTENVERWALTUNG_STAND_FUNKTION)) aus.agentenverwaltung = await agentenverwaltungStand(project);
  } catch { /* Hilfen sind Beiwerk, die Fehlantwort bleibt */ }
  return aus;
}

// ---------------------------------------------------------------------------------------------
// K7 API-Modelle fuer Koordinatoren
// ---------------------------------------------------------------------------------------------
function feldVon(o: unknown, ...pfad: string[]): unknown {
  let v: unknown = o;
  for (const p of pfad) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[p] : undefined;
  return v;
}

/**
 * K7 (Schalter api_runtime_koordinatoren): runtime_modellwechsel eines KOORDINATORS auf eine API-Runtime bekommt statt
 * api_runtime_nicht_verfuegbar den Weg ueber die API-Laufwahl (Rolle koordinator ist dort seit P22-T179/T202 zugelassen) und die
 * offenen Blocker wie apiAuswahlStand (Schalter, Budget, Freigabe je Identitaet). null = Schalter AUS bzw. keine Koordinatorrolle (Bestand).
 */
export async function apiKoordinatorWeg(z: { identity_id: string; project: string; rolle: string; agent_id?: string | null },
  modell: string | null, runtime: string): Promise<Record<string, unknown> | null> {
  if (z.rolle !== 'koordinator') return null;
  if (!(await schalterAn(API_RUNTIME_KOORDINATOREN_FUNKTION, z.project))) return null;
  const blocker: string[] = [];
  const debug: Record<string, unknown> = { schalter: API_RUNTIME_KOORDINATOREN_FUNKTION, rolle: z.rolle, runtime };
  try {
    const C = await import('../index.js');
    const [auswahl, lauf, api, agentSchalter, budget, agenten] = await Promise.all([
      C.leseApiAuswahlSchalter(z.project), C.leseApiLaufSchalter(z.project), C.leseApiSchalter(), C.leseApiAgentenSchalter(z.project),
      C.leseApiBudget(), C.apiAgentenStand(z.project)]);
    if (feldVon(auswahl, 'aktiv') !== true) blocker.push('funktion_aus:api_agenten_auswahl');
    if (feldVon(lauf, 'aktiv') !== true) blocker.push('api_lauf_aus');
    if (!(feldVon(api, 'api', 'aktiv') === true && feldVon(agentSchalter, 'aktiv') === true)) blocker.push('funktion_aus:api_agenten');
    if (feldVon(budget, 'gesetzt') !== true) blocker.push('budget_fehlt');
    else if (feldVon(budget, 'erschoepft') === true) blocker.push('budget_erschoepft');
    const freigaben = feldVon(agenten, 'freigaben');
    const freigabe = Array.isArray(freigaben) ? freigaben.find((f) => feldVon(f, 'identity_id') === z.identity_id) : undefined;
    // P30-T2: mit anbindungen_freigaben sperrt nur ein ausdrueckliches Verbot.
    if ((await C.leseAnbindungSchalter()).aktiv) { if (feldVon(freigabe, 'aktiv') === false) blocker.push('api_agent_gesperrt'); }
    else if (feldVon(freigabe, 'aktiv') !== true) blocker.push('api_freigabe_fehlt');
    debug.freigabe_modelle = feldVon(freigabe, 'modelle') ?? null;
  } catch (err) {
    debug.stand_fehler = err instanceof Error ? err.message.slice(0, 200) : String(err);
  }
  return {
    success: false, error: 'api_lauf_ueber_laufwahl', identity_id: z.identity_id, agent: z.agent_id ?? null, project: z.project, runtime, modell,
    message: 'Koordinatoren duerfen API-Modelle nutzen (User-Entscheidung 09.11.2026). Ein API-Modell laeuft nicht als CLI-Runtime-Wechsel, '
      + 'sondern als API-Lauf ueber die Laufwahl: im Web-UI-Agentenfenster im Modell-Chip ein API-Modell waehlen bzw. ' + API_LAUFWAHL_ROUTE
      + ' mit identity_id, modell (API-Alias), grund, auftrag, kosten_bestaetigt:true, wechsel_bestaetigt:true. Freigabe und Budget je Projekt gelten wie bei anderen API-Agenten.'
      + (blocker.length ? ' Vorher noch offen: ' + blocker.join(', ') + '.' : ''),
    blocker,
    laufwahl: { route: API_LAUFWAHL_ROUTE, felder: { identity_id: z.identity_id, modell: '<API-Alias aus GET /api/main-agent/api/laeufe/auswahl>', grund: '<mind. 10 Zeichen>',
      auftrag: '<Auftrag>', kosten_bestaetigt: true, wechsel_bestaetigt: true }, stand: 'GET /api/main-agent/api/laeufe/auswahl?identity_id=' + z.identity_id },
    debug,
  };
}

// ---------------------------------------------------------------------------------------------
// K10 Projektname ohne Gross-/Kleinschreibung
// ---------------------------------------------------------------------------------------------
export interface ProjektnameAufloesung { project: string; eingabe: string; hinweis: string }

/** Genau ein Projekt gleichen Namens ohne Gross-/Kleinschreibung -> Aufloesung; sonst (auch exakt vorhanden) null. */
export async function loeseProjektnameAuf(roh: unknown): Promise<ProjektnameAufloesung | null> {
  if (typeof roh !== 'string') return null;
  const eingabe = roh.trim();
  if (!eingabe || eingabe === '*' || istVirtuellesProjekt(eingabe)) return null;
  try {
    if (!(await leseProfilProduktSchalterGepuffert(AUFRUF_HILFEN_FUNKTION as ProfilProduktFunktion, null, null)).aktiv) return null;
    const r = await getPool().query<{ name: string }>('SELECT DISTINCT name FROM projects WHERE lower(name) = lower($1)', [eingabe]);
    const namen = r.rows.map((z) => z.name);
    if (namen.length !== 1 || namen[0] === eingabe) return null;
    return { project: namen[0], eingabe,
      hinweis: `Projektname "${eingabe}" als "${namen[0]}" aufgeloest (Gross-/Kleinschreibung; Schalter ${AUFRUF_HILFEN_FUNKTION}).` };
  } catch {
    return null;
  }
}
