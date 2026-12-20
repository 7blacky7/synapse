/**
 * P22-T82 (W3, Entwurf thought 696ca614, Freigabe F1-F4): Spezialisten ueber die API im Runtime-Container starten statt am PC.
 * specialist(spawn|spawn_batch, ort:'container') auf dem stdio- und dem REST-Weg landet hier: EIN Weg fuer beide.
 *
 * ABLAUF: Schalter spezialisten_container (Produkt-Schalter je Projekt, Standard AUS) -> Runtime aus dem Modell (anthropic ->
 *   claude, openai -> codex) -> Container-Daemon dieser Runtime angemeldet -> Kontingent des Projekts (container_agenten_max,
 *   Standard 0; ein Respawn derselben Identitaet zaehlt nicht doppelt) -> Identitaet: vorhandene unter dem Namen, sonst
 *   agent_vorbereiten (Ausweis mit Erstnutzungsfrist; der Container-Daemon holt ihn ueber agent_start) -> Job 'spawn' mit
 *   identity_id, target_runtime und Projektordner /projects/<p> -> Ergebnis des Daemons. stop/wake/status finden die Runtime
 *   ueber den letzten Spawn-Job (WRAPPER_ZIEL_SQL), der Aufrufer muss den Ort nicht kennen.
 * CONTAINER-AGENT = Identitaet mit lebendem Wrapper (running/idle), deren letzter Spawn-Job eine target_runtime trug.
 * RECHTE: wie agent_vorbereiten - User oder Koordinator DESSELBEN Projekts (auch Legacy-Koordinator). Das Kontingent setzt der
 *   User (admin container_kontingent bzw. Web-UI-Regler). P22-T109 (User 24.10.): mit Produkt-Schalter kontingent_delegiert
 *   (Standard AUS) auch der Koordinator DESSELBEN Projekts oder der Main, wenn der User es entschieden hat - Pflicht user_auftrag
 *   (User-Zitat); gesetzt_von koordinator:<id> | legacy:<name> | main:<id>, grund enthaelt das Zitat. Schalter AUS = nur User.
 * SCHALTER: spezialisten_container AUS -> Fehler spezialisten_container_aus, der PC-Weg bleibt unveraendert (ort fehlt/pc).
 * DEBUG: admin(action:'container_kontingent', kontingent_modus:'status') zeigt Schalter, Kontingent samt Quelle, belegte
 *   Container-Agenten und den Daemon-Stand je Runtime.
 */
import { getPool } from '../db/client.js';
import { leseProfilProduktSchalter, projektAktivFuerSchalter } from './agent-profil-schalter.js';
import { KONTINGENT_UNBEGRENZT_FUNKTION, KONTINGENT_UNBEGRENZT_WERT } from './agenten-anlage-hilfen.js';
import { ProfilVerwaltungFehler, aktuellerW1bAkteur, pflichtText, pruefeProfilVerwalter } from './agent-profil-verwalter.js';
import { MAIN_ROLLE, type AusweisAkteur, type W1bAkteur } from './agent-profil-vertrag.js';
import { rolleFuerAgent } from './agent-rollen.js';
import { WRAPPER_ZIEL_SQL, runtimeProjektPfad } from './runtime-daemon-zugang.js';
import { enqueueSpecialistJob, waitForSpecialistJob, type SpecialistZielRuntime } from './specialist-queue.js';
import { baueSpawnJobArgs, pruefeSpawnEffort } from './specialist-spawn-args.js';
import { istVirtuellesProjekt } from './virtuelle-projekte.js';
import { aktuellerAccountZugang, accountsErzwungen, BESTANDS_ACCOUNT_ID } from './auth-account.js';
import { pruefeRuntimeInstanz, RuntimeInstanzFehler } from './runtime-instanz.js';
import { runtimeInstanzDaemonErreichbar, type RuntimeInstanzSpezialistZiel } from './runtime-instanz-daemon.js';
import { AGY_MODELL_PRAEFIX, AGY_MODELL_SCHLUESSEL, bewerteAnbindung, leseAnbindungSchalter, leseAnbindungZeilen, pruefeCliAnbindung } from './anbindung-freigaben.js';
import type { AgyModell } from './agy-modelle.js';
import { leseOllamaAliase } from './modell-endpunkt-zugriff.js';

export const SPEZIALISTEN_CONTAINER_FUNKTION = 'spezialisten_container' as const;
export const SPAWN_ORTE = ['pc', 'container'] as const;
export type SpawnOrt = typeof SPAWN_ORTE[number];
/** Wartezeit auf den Spawn im Container (CLI-Start + Startpruefung des Wrappers). */
const CONTAINER_SPAWN_WARTE_MS = 120_000;
const FREIGABE_WEG = 'User setzt den Regler in der Web-UI (Einstellungen > Container-Agenten) bzw. admin(action:"container_kontingent", kontingent_modus:"setzen"); Koordinator/Main nur mit Schalter kontingent_delegiert und user_auftrag (User-Zitat).';
export const KONTINGENT_DELEGIERT_FUNKTION = 'kontingent_delegiert' as const;

function fehler(code: string, details?: Record<string, unknown>): never { throw new ProfilVerwaltungFehler(code, details); }

/** ort-Parameter: fehlt -> null (Aufrufer nimmt den Standard 'pc'), unbekannt -> Fehler. */
export function leseSpawnOrt(v: unknown): SpawnOrt | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !(SPAWN_ORTE as readonly string[]).includes(v)) fehler('ort_ungueltig', { erlaubt: SPAWN_ORTE });
  return v as SpawnOrt;
}

/** Antigravity nutzt projektgebunden den gemeinsamen Container. Ohne Projekt werden nur die eigenen Runtime-Driver aufgelöst. */
export async function runtimeFuerModell(model: unknown, project?: string): Promise<SpecialistZielRuntime | null> {
  if (typeof model !== 'string' || !model.trim()) return null;
  const m = model.trim();
  if (m === 'antigravity' || AGY_MODELL_SCHLUESSEL.test(m)) return project ? agyTransport(project) : null;
  const { getModel } = await import('./model-registry.js');
  const e = await getModel(m).catch(() => null);
  if (e?.provider === 'anthropic') return 'claude';
  if (e?.provider === 'openai') return 'codex';
  if (e) return null;
  if (/^claude/.test(m) || ['opus', 'sonnet', 'haiku', 'fable'].includes(m)) return 'claude';
  if (/codex|^gpt-/.test(m)) return 'codex';
  return null;
}

export interface ContainerKontingent { project: string; container_agenten_max: number; quelle: 'standard' | 'gesetzt' | 'unbegrenzt_aktives_projekt'; gesetzt_von: string | null; gesetzt_am: string | null; grund: string | null;
  /** P22-T334 K5: true = aktives Projekt ohne Zeile mit Schalter kontingent_unbegrenzt (container_agenten_max = KONTINGENT_UNBEGRENZT_WERT). */
  unbegrenzt?: boolean;
  debug?: Record<string, unknown> }

/**
 * P22-T334 K5 (User-Entscheidung 09.11.2026): ohne Projektzeile Standard 0; mit Schalter kontingent_unbegrenzt EIN und aktivem Projekt
 * (projects.enabled, P22-T311) unbegrenzt. Die globale Obergrenze P22-T85 bleibt unberuehrt. Lesefehler -> Standard 0 mit debug.
 */
async function standardKontingent(project: string): Promise<ContainerKontingent> {
  const basis: ContainerKontingent = { project, container_agenten_max: 0, quelle: 'standard', gesetzt_von: null, gesetzt_am: null, grund: null };
  try {
    const schalter = await leseProfilProduktSchalter(KONTINGENT_UNBEGRENZT_FUNKTION, project);
    if (!schalter.aktiv) return basis;
    const projektAktiv = await projektAktivFuerSchalter(project);
    const debug = { schalter: KONTINGENT_UNBEGRENZT_FUNKTION, schalter_quelle: schalter.quelle, projekt_aktiv: projektAktiv };
    return projektAktiv === true
      ? { ...basis, container_agenten_max: KONTINGENT_UNBEGRENZT_WERT, quelle: 'unbegrenzt_aktives_projekt', unbegrenzt: true, debug }
      : { ...basis, debug };
  } catch (err) {
    return { ...basis, debug: { schalter: KONTINGENT_UNBEGRENZT_FUNKTION, fehler: err instanceof Error ? err.message.slice(0, 200) : String(err) } };
  }
}

export async function leseContainerKontingent(project: string): Promise<ContainerKontingent> {
  const r = await getPool().query<{ container_agenten_max: number; gesetzt_von: string; gesetzt_am: Date; grund: string }>(
    'SELECT container_agenten_max, gesetzt_von, gesetzt_am, grund FROM projekt_agenten_kontingent WHERE project = $1', [project]);
  const z = r.rows[0];
  return z ? { project, container_agenten_max: Number(z.container_agenten_max), quelle: 'gesetzt', gesetzt_von: z.gesetzt_von, gesetzt_am: z.gesetzt_am.toISOString(), grund: z.grund }
    : await standardKontingent(project);
}

/** Lebende Container-Agenten eines Projekts, optional ohne eine Identitaet (Respawn zaehlt nicht doppelt). */
export async function belegteContainerAgenten(project: string, ohne?: string | null): Promise<Array<{ identity_id: string; agent_name: string | null; runtime: string; status: string }>> {
  const r = await getPool().query<{ identity_id: string; agent_name: string | null; ziel: string; status: string }>(
    `SELECT * FROM (SELECT w.identity_id, w.agent_name, ${WRAPPER_ZIEL_SQL} AS ziel, w.status FROM agent_identitaet_wrapper_status w
        WHERE w.project = $1 AND w.status IN ('running','idle') AND ($2::text IS NULL OR w.identity_id <> $2)) x WHERE x.ziel IS NOT NULL`,
    [project, ohne ?? null]);
  return r.rows.map((z) => ({ identity_id: z.identity_id, agent_name: z.agent_name, runtime: z.ziel, status: z.status }));
}

function akteurAus(args: Record<string, unknown>): AusweisAkteur | null {
  const a: W1bAkteur | null = aktuellerW1bAkteur();
  if (a) return a as AusweisAkteur;
  // Wie admin: ohne Ausweis und ohne User-Eingang gilt der Legacy-Koordinator (Rolle/Namensmuster; prueft pruefeProfilVerwalter).
  const agent = typeof args.agent_id === 'string' ? args.agent_id.trim() : '';
  return agent && rolleFuerAgent(agent).rolle === 'koordinator' ? { art: 'legacy_koordinator', agent_id: agent } as AusweisAkteur : null;
}

async function identitaetFuer(project: string, name: string, model: string, akteur: AusweisAkteur): Promise<{ identity_id: string; neu: boolean }> {
  const r = await getPool().query<{ id: string; status: string }>('SELECT id, status FROM agent_identitaeten WHERE project = $1 AND agent_id = $2', [project, name]);
  if (r.rows[0]) {
    if (r.rows[0].status !== 'aktiv') fehler('identitaet_nicht_aktiv', { name });
    return { identity_id: r.rows[0].id, neu: false };
  }
  const { agentVorbereiten } = await import('./agent-ausweis-dienst.js');
  const a = await agentVorbereiten({ project, name, rolle: 'spezialist', modell: model, startart: 'spezialist',
    grund: 'P22-T82: Spezialist im Runtime-Container (specialist spawn ort container)' }, akteur);
  return { identity_id: a.identity_id, neu: true };
}

// P29-T3 F1: Die Anmeldung gehört dem Worker. Niemals einen Login-Prozess aus dem GET starten.
const AGY_PRUEFCODES = [
  'agy_binary_fehlt', 'agy_anmeldung_fehlt', 'agy_anmeldepruefung_zeitlimit',
  'agy_anmeldepruefung_ausgabe_zu_gross',
];
function agyFehlercode(code: unknown, meldung: unknown): string | null {
  if (code !== 'specialist_exception' || typeof meldung !== 'string') return null;
  return meldung === 'agy_container_bindung_fehlt' || AGY_PRUEFCODES.includes(meldung) ? meldung : null;
}

type LetztePruefung = { stand: string; zeit: string };
async function letzteAgyPruefung(project: string): Promise<LetztePruefung | null> {
  // Jobabschluss als historischer Beleg, keine Freigabe. Weder Auftrag noch freie Meldungen ausgeben.
  const r = await getPool().query<{ stand: string; completed_at: Date }>(
    `SELECT completed_at, CASE WHEN status='done' THEN COALESCE(result->>'error', 'anmeldepruefung_ok') ELSE message END AS stand
       FROM specialist_jobs WHERE project=$1 AND action='spawn'
        AND args->>'cli_id'='agy'
        AND args->>'target_runtime' IN ('claude','codex') AND target_identity_id IS NOT NULL
        AND completed_at IS NOT NULL
        AND ((status='done' AND (result->>'success' IS DISTINCT FROM 'false'
                    OR result->>'error' = ANY($2::text[])
                    OR result->>'error' IN ('runtime_pids_erschoepft','runtime_pid_reserve_fehlt','runtime_pid_status_unbekannt')))
             OR (status='failed' AND error='specialist_exception' AND message=ANY($2::text[])))
       ORDER BY created_at DESC LIMIT 1`, [project, AGY_PRUEFCODES]);
  const z = r.rows[0];
  return z ? { stand: z.stand, zeit: z.completed_at.toISOString() } : null;
}

function zustand(bereit: boolean | null, grund: string | null, letzte_pruefung: LetztePruefung | null = null) {
  return { bereit, grund, letzte_pruefung };
}

/**
 * P29-T12: agy-Bereitschaft im gemeinsamen CLI-Container. Dieselbe Rechnung wie in spawn-optionen (ort_container von 'antigravity'):
 * bereit false = nicht bereit mit Grund, null = wird beim Start geprueft (letzte_pruefung nur als historischer Beleg). sperre = schon bekannter Grund.
 */
export async function leseAgyContainerZustand(project: string, sperre: string | null = null) {
  let grund: string | null = sperre;
  if (!grund) {
    try { await agyTransport(project); }
    catch (e) {
      if (!(e instanceof ProfilVerwaltungFehler)) throw e;
      grund = e.code;
    }
  }
  const stand = await letzteAgyPruefung(project);
  return zustand(grund ? false : null, grund ?? 'pruefung_beim_start', stand);
}

/**
 * P29-T12: nur lesend, Rechte wie leseSpawnOptionen (pruefeProfilVerwalter). Schalter cli_container_gemeinsam und agy-Bereitschaft fuer die
 * Zeile 'synapse-runtime-cli' unter Anbindungen > Container hinzufuegen. Keine Pfade, Tokens oder Anmeldedaten.
 */
export async function leseCliContainerAgy(project: string, akteur: W1bAkteur) {
  await pruefeProfilVerwalter(akteur, project);
  const { leseCliContainerSchalter } = await import('./cli-container-schalter.js');
  const s = await leseCliContainerSchalter(project);
  return { schalter: { an: s.aktiv === true, quelle: s.quelle ?? null }, agy: await leseAgyContainerZustand(project) };
}

/** Nur für autorisierte Verwalter. POST entscheidet nochmals über Modell und Identität. */
export async function leseSpawnOptionen(project: string, akteur: W1bAkteur, agyModelle: readonly AgyModell[] = []) {
  await pruefeProfilVerwalter(akteur, project);
  const { AGENT_NAMENSREGEL } = await import('./agent-ausweis-dienst.js');
  const s = await leseProfilProduktSchalter(SPEZIALISTEN_CONTAINER_FUNKTION, project);
  const grund = !s.aktiv ? 'spezialisten_container_aus' : istVirtuellesProjekt(project) ? 'projekt_virtuell' : null;
  const basis = {
    success: true, schalter_spezialisten_container: { an: s.aktiv, quelle: s.quelle ?? null, grund },
    namensregel: AGENT_NAMENSREGEL,
  };
  const { leseDesktopStartRechner } = await import('./desktop-start-vorbereitung.js');
  const { API_PROVIDER } = await import('./api-agent-einstieg.js');
  const { leseApiLaufSchalter } = await import('./api-agent-lauf-dienst.js');
  const { listModels } = await import('./model-registry.js');
  const { leseCliKatalog, synapseModellId } = await import('./hauptagent-modelle.js');
  const { runtimeDaemonAngemeldet } = await import('./hauptagent-lauf.js');
  const registryLaden = listModels();
  const [registry, claude, codex, api, pc] = await Promise.all([
    registryLaden,
    runtimeDaemonAngemeldet('claude'), runtimeDaemonAngemeldet('codex'), leseApiLaufSchalter(project),
    registryLaden.then((modelle: readonly { provider:string }[]) => leseDesktopStartRechner(project,modelle)),
  ]);
  const { rechner, kontoRechner, rechnerFuer } = pc;
  const pcStand = (provider: string) => rechnerFuer(provider).length ? zustand(true,null) : zustand(false,'desktop_nur_im_tray_einrichten');
  const apiGrund = istVirtuellesProjekt(project) ? 'projekt_virtuell' : api.aktiv ? null : 'api_start_nicht_verfuegbar';
  const sperre = grund;
  const eintraege = new Map<string, { id: string; name: string; effort_stufen: string[];
    ort_container: ReturnType<typeof zustand>; ort_pc: ReturnType<typeof zustand>; rechner: string[] }>();
  const daemon = { claude, codex };
  // API-Worker sind keine CLI-Spezialisten. Keine Zugangsdaten, Preisinformationen oder Job-IDs.
  for (const m of registry) {
    if (!['anthropic', 'openai'].includes(m.provider)) continue;
    const rt = await runtimeFuerModell(m.alias);
    const fehler = sperre ?? (!rt ? 'runtime_unbekannt' : !daemon[rt] ? 'runtime_daemon_nicht_angemeldet' : null);
    eintraege.set(m.alias, { id: m.alias, name: m.alias, effort_stufen: m.effortStufen ?? [],
      ort_container: zustand(!fehler, fehler), ort_pc: pcStand(m.provider), rechner:rechnerFuer(m.provider) });
  }
  // Codex-Slugs stehen häufig nur im Katalog des aktiven Treibers, nicht in model_registry.
  for (const rt of ['claude', 'codex'] as const) {
    if (!daemon[rt] || sperre) continue;
    const k = await leseCliKatalog(rt);
    for (const m of k.modelle) {
      if (!m.sichtbar) continue;
      const id = synapseModellId(rt, m.id);
      if (await runtimeFuerModell(id) !== rt) continue;
      eintraege.set(id, { id, name: m.name, effort_stufen: m.effort_stufen ?? [],
        ort_container: zustand(true, null), ort_pc: pcStand(rt === 'claude' ? 'anthropic' : 'openai'),
        rechner:rechnerFuer(rt === 'claude' ? 'anthropic' : 'openai') });
    }
  }

  // P29-T12: EINE Quelle fuer die agy-Bereitschaft (auch Anbindungen/Container hinzufuegen), siehe leseAgyContainerZustand.
  const agyZustand = await leseAgyContainerZustand(project, sperre);
  const agyGrund: string | null = agyZustand.bereit === false ? agyZustand.grund : null;
  eintraege.set('antigravity', { id: 'antigravity', name: 'Antigravity', effort_stufen: [],
    ort_container: agyZustand,
    ort_pc: pcStand('antigravity'), rechner:rechnerFuer('antigravity') });
  if (agyModelle.length) {
    const freigaben = await leseAnbindungSchalter();
    const zeilen = freigaben.aktiv ? await leseAnbindungZeilen() : [];
    for (const m of agyModelle) {
      const id = AGY_MODELL_PRAEFIX + m.id;
      const freigabe = bewerteAnbindung(zeilen, 'agy', id, true);
      eintraege.set(id, { id, name: m.name, effort_stufen: [],
        ort_container: freigabe.frei ? agyZustand : zustand(false, 'modell_nicht_erlaubt', agyZustand.letzte_pruefung),
        ort_pc: zustand(false, 'agy_nur_cli_container'), rechner: [] });
    }
  }
  const modelle = [...eintraege.values()];
  const ollamaAliase = new Set(registry.some(m => m.provider === 'ollama-api') ? await leseOllamaAliase(project) : []);
  const verfuegbar = modelle.some(m => m.ort_container.bereit !== false);
  return { ...basis, orte: [{ id: 'container', verfuegbar, grund: verfuegbar ? null : sperre ?? agyGrund },
    { id: 'pc', verfuegbar: !!rechner.length, grund: rechner.length ? null : 'kein_pc_daemon' }], modelle, rechner, konto_rechner:kontoRechner,
    api: { verfuegbar: !apiGrund, grund: apiGrund,
      modelle: registry.filter(m => (API_PROVIDER as readonly string[]).includes(m.provider)
        && (m.provider !== 'ollama-api' || ollamaAliase.has(m.alias)))
        .map((m: { provider: string; alias: string }) => ({ id: m.alias, name: m.alias, anbieter: m.provider })) },
  };
}

export interface ContainerSpawnEingabe {
  project: string;
  name: unknown; model: unknown; expertise: unknown; task: unknown;
  channel?: unknown; allowed_tools?: unknown; keep_alive?: unknown; effort?: unknown; cwd?: unknown;
  /** Nur fuer die Akteur-Ermittlung des Legacy-Koordinators (wie admin). */
  agent_id?: unknown;
  runtime_instanz_id?: string;
  runtime_instanz_generation?: number;
  runtime_share_uebergabe_id?: string;
}

/**
 * Ein Spezialist im Runtime-Container. Fachfehler kommen als { success:false, error, message, details } zurueck (wie die
 * uebrigen specialist-Antworten), nie als Wurf. keep_alive Standard true (Container-Agenten sollen weiterleben).
 */
export async function spawneImContainer(e: ContainerSpawnEingabe, authentifiziert?: W1bAkteur, erwarteteRuntime?: SpecialistZielRuntime): Promise<Record<string, unknown>> {
  return spawneImContainerMit(e, null, authentifiziert, erwarteteRuntime);
}

/**
 * P22-T183 (User-Korrektur 26.10.): Rueckfall eines API-Laufs bei erschoepftem Tageslimit auf einen Container-Agenten. NUR serverintern
 * (rest-api api-agent-lauf.ts), nie aus Tool-Argumenten: ohne Akteur-Pruefung, die Identitaet MUSS existieren (derselbe Ausweis, keine
 * neue Identitaet). Schalter spezialisten_container, Kontingent und Runtime-Daemon gelten wie beim Bestand.
 */
export async function spawneRueckfallImContainer(e: ContainerSpawnEingabe): Promise<Record<string, unknown>> {
  return spawneImContainerMit(e, 'system');
}

async function vorhandeneIdentitaet(project: string, name: string): Promise<{ identity_id: string; neu: boolean }> {
  const r = await getPool().query<{ id: string; status: string }>('SELECT id, status FROM agent_identitaeten WHERE project = $1 AND agent_id = $2', [project, name]);
  if (!r.rows[0]) fehler('identitaet_unbekannt', { name });
  if (r.rows[0].status !== 'aktiv') fehler('identitaet_nicht_aktiv', { name });
  return { identity_id: r.rows[0].id, neu: false };
}

// P29-T3: agy ist der Provider. Die vorhandenen Runtime-Kinder desselben
// Containers übernehmen nur den Transport und die bestehende Ausweisbindung.
export async function agyTransport(project: string): Promise<SpecialistZielRuntime> {
  const {leseCliContainerSchalter} = await import('./cli-container-schalter.js');
  const {leseCliKatalogSchalter, CLI_CONTAINER_STANDARD} = await import('./cli-katalog-dienst.js');
  const {getModel} = await import('./model-registry.js');
  const {runtimeDaemonAngemeldet} = await import('./hauptagent-lauf.js');
  const gemeinsam = await leseCliContainerSchalter(project);
  if (!gemeinsam.aktiv) fehler('cli_container_gemeinsam_aus', {quelle: gemeinsam.quelle});
  const katalog = await leseCliKatalogSchalter(project);
  if (!katalog.aktiv) fehler('cli_katalog_aus', {quelle: katalog.quelle});
  const modell = await getModel('antigravity');
  if (modell?.alias !== 'antigravity' || modell.provider !== 'antigravity' || modell.binary !== 'node'
      || modell.runtimePath !== '@synapse/agents-antigravity/runtime') fehler('agy_modell_fehlt');
  // Beide Transportzeilen müssen dieselbe konkrete Instanz bezeichnen.
  // Eine Auswahl auf einem anderen Knoten gleichen Namens zählt nicht.
  const gemeinsamAktiv = await getPool().query(
    `SELECT 1 FROM agent_runtime_instances a
      JOIN agent_runtime_instances b ON b.runtime='codex' AND b.container_name=a.container_name
        AND COALESCE(b.ort,'server')=COALESCE(a.ort,'server') AND COALESCE(b.knoten_id,'')=COALESCE(a.knoten_id,'')
      JOIN cli_container_auswahl w ON w.container_name=a.container_name AND w.ort=COALESCE(a.ort,'server')
        AND w.knoten_id=COALESCE(a.knoten_id,'') AND w.cli_id='agy' AND w.installieren AND w.kanal='image'
      JOIN cli_katalog k ON k.id=w.cli_id AND k.aktiv
      WHERE a.runtime='claude' AND a.container_name=$1`, [CLI_CONTAINER_STANDARD]);
  if (!gemeinsamAktiv.rows.length) fehler('agy_instanz_nicht_aktiv', {container: CLI_CONTAINER_STANDARD});
  for (const transport of ['claude', 'codex'] as const) {
    if (await runtimeDaemonAngemeldet(transport)) return transport;
  }
  return fehler('runtime_daemon_nicht_angemeldet', {container: CLI_CONTAINER_STANDARD});
}

async function spawneImContainerMit(e: ContainerSpawnEingabe, system: 'system' | null, authentifiziert?: W1bAkteur,
  erwarteteRuntime?: SpecialistZielRuntime): Promise<Record<string, unknown>> {
  try {
    const project = pflichtText(e.project, 'project_fehlt', 1, 128);
    if (istVirtuellesProjekt(project)) fehler('projekt_virtuell');
    const schalter = await leseProfilProduktSchalter(SPEZIALISTEN_CONTAINER_FUNKTION, project);
    if (!schalter.aktiv) fehler('spezialisten_container_aus', { project, hinweis: 'Produkt-Schalter spezialisten_container ist im Projekt AUS; ort weglassen startet am PC.' });
    const akteur = system ? null : (authentifiziert ?? akteurAus(e as unknown as Record<string, unknown>));
    if (!system) {
      if (!akteur) fehler('recht_fehlt', { grund: 'Container-Spawn nur durch den User oder einen Koordinator des Projekts' });
      await pruefeProfilVerwalter(akteur, project);
    }
    const gebaut = baueSpawnJobArgs('spawn', e as unknown as Record<string, unknown>, { project, projectPath: runtimeProjektPfad(project), keepAliveStandard: true });
    if (!gebaut.ok) fehler('invalid_spawn_args', { grund: gebaut.fehler });
    // Ein cwd des Aufrufers ist ein PC-Pfad; im Container arbeitet die CLI immer im Projektordner /projects/<p>.
    const args: Record<string, unknown> = { ...gebaut.args };
    delete args.cwd;
    const name = String(args.name);
    const model = String(args.model);
    await pruefeSpawnEffort(args.model, args.effort).catch((err: unknown) => fehler('invalid_effort', { grund: err instanceof Error ? err.message : String(err) }));
    // P29-T28 C4: Sammel-Alias 'antigravity' oder je Modell 'agy/<id>' (Freigabe unter Anbindungen wie bei Claude/Codex).
    const agy = (model === 'antigravity' || AGY_MODELL_SCHLUESSEL.test(model)) && !system;
    if (agy) await pruefeCliAnbindung('agy', model);
    if (agy && args.effort) {
      const anbindung = await leseAnbindungSchalter();
      args.agy_effort_gesperrte_modelle = anbindung.aktiv
        ? (await leseAnbindungZeilen()).filter(z => z.anbieter === 'agy' && !z.frei)
            .map(z => z.modell === '*' ? z.modell : z.modell.slice(4))
        : [];
    }
    const runtime = await runtimeFuerModell(model, agy ? project : undefined);
    if (erwarteteRuntime && runtime !== erwarteteRuntime) fehler('startziel_geaendert');
    if (!runtime) fehler('runtime_unbekannt', { model, hinweis: 'Container gibt es fuer Claude- (claude) und Codex-Modelle (codex).' });
    const { runtimeDaemonAngemeldet } = await import('./hauptagent-lauf.js');
    const cliId = agy ? 'agy' : runtime;
    let instanz: RuntimeInstanzSpezialistZiel | undefined;
    if (e.runtime_instanz_id !== undefined || e.runtime_instanz_generation !== undefined) {
      const konto = aktuellerAccountZugang()?.accountId ?? (!accountsErzwungen() ? BESTANDS_ACCOUNT_ID : null);
      const gen = e.runtime_instanz_generation;
      if (!konto || typeof e.runtime_instanz_id !== 'string' || typeof gen !== 'number' || !Number.isSafeInteger(gen) || gen < 1)
        return fehler('runtime_instanz_ziel_ungueltig');
      const { desktopProjektImKonto } = await import('./desktop-konto.js');
      if (!await desktopProjektImKonto(project,konto)) fehler('projekt_nicht_im_konto');
      instanz = { id:e.runtime_instanz_id,generation:gen,konto,cli:cliId,shareId:e.runtime_share_uebergabe_id };
      const i = await pruefeRuntimeInstanz(konto,'nutzen',instanz);
      if (i?.ort !== 'knoten') fehler('runtime_instanz_freigabe_fehlt');
      if (!await runtimeInstanzDaemonErreichbar(i.id,i.generation,runtime)) fehler('runtime_daemon_nicht_angemeldet', {runtime});
    } else if (!(await runtimeDaemonAngemeldet(runtime))) fehler('runtime_daemon_nicht_angemeldet', { runtime });
    // Belegung bleibt sichtbar. CLI-Abo-Agenten haben keine Anzahlgrenze.
    const vorhanden = await getPool().query<{ id: string }>('SELECT id FROM agent_identitaeten WHERE project = $1 AND agent_id = $2', [project, name]);
    const kontingent = await leseContainerKontingent(project);
    const belegt = await belegteContainerAgenten(project, vorhanden.rows[0]?.id ?? null);
    const ident = akteur ? await identitaetFuer(project, name, model, akteur) : await vorhandeneIdentitaet(project, name);
    if (instanz) {
      const quell = (await getPool().query<{ instanz_id: string | null; generation: number | null }>(
        `SELECT z.instanz_id,z.generation FROM specialist_jobs j LEFT JOIN runtime_instanz_spezialistenjobs z ON z.job_id=j.id
          WHERE j.project=$1 AND j.target_identity_id=$2 AND j.action='spawn' AND j.status IN ('running','done')
          ORDER BY j.created_at DESC LIMIT 1`, [project,ident.identity_id])).rows[0];
      if (quell && !instanz.shareId && quell.instanz_id !== instanz.id)
        fehler('runtime_instanz_share_uebergabe_erforderlich');
    }
    const job = await enqueueSpecialistJob({ project, action: 'spawn', ...(instanz ? { instanz } : {}),
      args: { ...args, identity_id: ident.identity_id, target_runtime: runtime, ...(erwarteteRuntime || instanz ? { startart: 'container_cli' } : {}), cli_id: cliId } });
    const r = await waitForSpecialistJob(job.id, CONTAINER_SPAWN_WARTE_MS);
    const basis = { ort: 'container' as const, runtime, cli_id: cliId, binary: cliId, model, identity_id: ident.identity_id, identitaet_neu: ident.neu, job_id: job.id,
      kontingent: { begrenzt: false, container_agenten_max: kontingent.container_agenten_max, belegt_vorher: belegt.length } };
    if (r.status === 'done') {
      const { werkzeugErgebnis } = await import('./hauptagent-lauf.js');
      const inhalt = werkzeugErgebnis(r.result ?? {}) ?? r.result ?? {};
      return { success: inhalt.success !== false, ...inhalt, ...basis };
    }
    const agyCode = agy ? agyFehlercode(r.error, r.message) : null;
    if (agyCode) return { success: false, status: r.status, error: agyCode, message: agyCode, ...basis };
    return { success: false, status: r.status, error: r.error ?? 'container_spawn_fehlgeschlagen',
      message: r.message ?? 'Spawn im Container nicht bestaetigt (Daemon der Runtime pruefen: admin container_kontingent status).', ...basis };
  } catch (err) {
    if (err instanceof RuntimeInstanzFehler) return { success:false, ort:'container', error:err.code, message:err.code };
    if (err instanceof ProfilVerwaltungFehler) {
      return { success: false, ort: 'container', error: err.code, message: err.code, ...(err.details ? { details: err.details } : {}) };
    }
    return { success: false, ort: 'container', error: 'container_spawn_fehler', message: err instanceof Error ? err.message.slice(0, 300) : String(err) };
  }
}

/** spawn_batch mit ort container: nacheinander (Kontingent zaehlt jeden gestarteten mit). */
export async function spawneBatchImContainer(project: string, specialists: unknown, agent_id?: unknown): Promise<Record<string, unknown>> {
  if (!Array.isArray(specialists) || specialists.length === 0) return { success: false, ort: 'container', error: 'specialists_fehlt' };
  const results: Record<string, unknown>[] = [];
  for (const s of specialists) results.push(await spawneImContainer({ ...(s as Record<string, unknown>), project, agent_id } as ContainerSpawnEingabe));
  const ok = results.filter((r) => r.success === true).length;
  return { success: ok === results.length, ort: 'container', count: ok, results, message: `${ok}/${results.length} Spezialisten im Container gestartet` };
}

// ---------------------------------------------------------------------------------------------
// admin(action:'container_kontingent')
// ---------------------------------------------------------------------------------------------
export const CONTAINER_ADMIN_ACTIONS = ['container_kontingent'] as const;
export const CONTAINER_KONTINGENT_MODI = ['status', 'setzen'] as const;
export const CONTAINER_ADMIN_PARAMETER: Record<string, Record<string, unknown>> = {
  kontingent_modus: { type: 'string', enum: [...CONTAINER_KONTINGENT_MODI], description: 'container_kontingent: status (Standard; User, Koordinator des Projekts, Main) | setzen (User; mit Schalter kontingent_delegiert auch Koordinator/Main mit user_auftrag; container_agenten_max und grund)' },
  container_agenten_max: { type: 'number', description: 'container_kontingent setzen: gespeicherter Projektwert (0..100, Standard 0). CLI-Abo-Agenten sind von der Anzahlgrenze ausgenommen.' },
  // user_auftrag ist bereits ein W1b-Parameter (User-Wortlaut); container_kontingent setzen durch Koordinator/Main braucht ihn (P22-T109).
};

export function istContainerAdminAction(action: string | undefined): boolean {
  return typeof action === 'string' && (CONTAINER_ADMIN_ACTIONS as readonly string[]).includes(action);
}

export async function containerStatus(project: string): Promise<Record<string, unknown>> {
  const { runtimeDaemonAngemeldet } = await import('./hauptagent-lauf.js');
  const [schalter, delegiert, kontingent, belegt, claude, codex] = await Promise.all([
    leseProfilProduktSchalter(SPEZIALISTEN_CONTAINER_FUNKTION, project), leseProfilProduktSchalter(KONTINGENT_DELEGIERT_FUNKTION, project),
    leseContainerKontingent(project), belegteContainerAgenten(project),
    runtimeDaemonAngemeldet('claude'), runtimeDaemonAngemeldet('codex')]);
  return { project, schalter: { aktiv: schalter.aktiv, quelle: schalter.quelle },
    kontingent_delegiert: { aktiv: delegiert.aktiv, quelle: delegiert.quelle, wer_setzt: delegiert.aktiv ? 'user, koordinator des projekts, main (mit user_auftrag)' : 'nur user' },
    kontingent, belegt: belegt.length, agenten: belegt, runtime_daemon: { claude, codex } };
}

/**
 * P22-T109: wer setzt das Kontingent? User immer ('user'). Koordinator DESSELBEN Projekts (auch Legacy) oder aktiver Main nur mit
 * Schalter kontingent_delegiert und dokumentiertem User-Auftrag (Zitat). Rueckgabe: Audit-Kennung fuer gesetzt_von.
 */
async function kontingentSetzer(wer: AusweisAkteur, project: string, userAuftrag: unknown): Promise<{ gesetzt_von: string; zitat: string | null }> {
  if (wer.art === 'user') return { gesetzt_von: 'user', zitat: null };
  const delegiert = await leseProfilProduktSchalter(KONTINGENT_DELEGIERT_FUNKTION, project);
  if (!delegiert.aktiv) fehler('recht_fehlt', { grund: 'Kontingent setzt nur der User (Schalter kontingent_delegiert AUS)', freigabe_weg: FREIGABE_WEG });
  const zitat = pflichtText(userAuftrag, 'user_auftrag_fehlt');
  if (wer.art === 'identitaet' && wer.principal.rolle === MAIN_ROLLE) {
    const r = await getPool().query("SELECT 1 FROM agent_identitaeten WHERE id=$1 AND status='aktiv' AND rolle=$2", [wer.principal.identity_id, MAIN_ROLLE]);
    if (!r.rows[0]) fehler('recht_fehlt');
    return { gesetzt_von: 'main:' + wer.principal.identity_id, zitat };
  }
  const v = await pruefeProfilVerwalter(wer, project);
  return { gesetzt_von: v.wer.startsWith('legacy:') ? v.wer : 'koordinator:' + v.wer, zitat };
}

export async function fuehreContainerAdminAus(action: string, args: Record<string, unknown>, akteur: W1bAkteur | AusweisAkteur | null): Promise<Record<string, unknown>> {
  try {
    if (!akteur) fehler('recht_fehlt');
    const wer = akteur as AusweisAkteur;
    const project = pflichtText(args.project ?? (wer.art === 'identitaet' ? wer.principal.project : undefined), 'project_fehlt', 1, 128);
    const modus = typeof args.kontingent_modus === 'string' ? args.kontingent_modus : 'status';
    if (!(CONTAINER_KONTINGENT_MODI as readonly string[]).includes(modus)) fehler('modus_unbekannt', { erlaubt: CONTAINER_KONTINGENT_MODI });
    if (modus === 'status') {
      if (!(wer.art === 'identitaet' && wer.principal.rolle === MAIN_ROLLE)) await pruefeProfilVerwalter(wer, project);
      return { success: true, action, modus, ...(await containerStatus(project)) };
    }
    // F3 (20.10.) + P22-T109 (User 24.10.): User immer; Koordinator/Main nur mit Schalter kontingent_delegiert und User-Auftrag.
    const setzer = await kontingentSetzer(wer, project, args.user_auftrag);
    const max = Number(args.container_agenten_max);
    if (!Number.isInteger(max) || max < 0 || max > 100) fehler('container_agenten_max_ungueltig', { min: 0, max: 100 });
    const grundText = pflichtText(args.grund, 'grund_fehlt');
    const grund = setzer.zitat ? (grundText + ' | User-Auftrag: ' + setzer.zitat).slice(0, 2000) : grundText;
    await getPool().query(
      `INSERT INTO projekt_agenten_kontingent (project, container_agenten_max, gesetzt_von, gesetzt_am, grund) VALUES ($1,$2,$4,NOW(),$3)
       ON CONFLICT (project) DO UPDATE SET container_agenten_max = EXCLUDED.container_agenten_max, gesetzt_von = EXCLUDED.gesetzt_von,
         gesetzt_am = EXCLUDED.gesetzt_am, grund = EXCLUDED.grund`, [project, max, grund, setzer.gesetzt_von]);
    return { success: true, action, modus, ...(await containerStatus(project)) };
  } catch (err) {
    if (err instanceof ProfilVerwaltungFehler) return { success: false, action, error: err.code, ...(err.details ? { details: err.details } : {}) };
    return { success: false, action, error: 'container_kontingent_fehler' };
  }
}
