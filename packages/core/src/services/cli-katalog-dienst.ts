/**
 * MODUL: cli-katalog-dienst.ts (P29-T3 S1/S2, CLI-Katalog)
 * ZWECK: Katalog der Coding-Agent-CLIs (Tabelle cli_katalog) und Auswahl je Runtime-Container (cli_container_auswahl).
 *        Die DB liefert nur Parameter/Anzeige; installiert wird ausschliesslich ueber die feste Allow-List im Daemon
 *        (cli-katalog-allowlist.ts). SCHALTER cli_katalog (Produkt-Schalter, Standard AUS, nur ausdruecklich), Notbremse Env
 *        SYNAPSE_CLI_KATALOG=0. Debug: jede Antwort nennt Quelle/Status; Lesefehler -> Schalter AUS.
 * BEFUELLUNG: KATALOG_SEEDS (Quellenbeleg B=im Code belegt, W=Webquelle, K=Modellwissen; Status 'ungeprueft' bis zum Probelauf).
 *        Seeds ueberschreiben nie bestehende Zeilen (ON CONFLICT DO NOTHING).
 */
import { getPool } from '../db/client.js';

export const CLI_KATALOG_FUNKTION = 'cli_katalog' as const;

export class CliKatalogFehler extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'CliKatalogFehler'; }
}

export async function leseCliKatalogSchalter(project: string | null = null): Promise<{ aktiv: boolean; quelle: string | null }> {
  try {
    if (process.env.SYNAPSE_CLI_KATALOG === '0') return { aktiv: false, quelle: 'env' };
    const { leseProfilProduktSchalter } = await import('./agent-profil-schalter.js');
    const s = await leseProfilProduktSchalter(CLI_KATALOG_FUNKTION, project);
    return { aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle ?? null };
  } catch { return { aktiv: false, quelle: null }; }
}

export interface KatalogSeed {
  id: string; anzeige: string; installer_art: 'npm' | 'nativ' | 'keiner'; paket: string | null; bin_name: string;
  headless_hinweis: string | null; auth_arten: string[]; lizenz: string | null;
  lizenz_klasse: 'offen' | 'eingeschraenkt' | 'proprietaer' | 'unbekannt';
  treiber_stufe: 'treiber' | 'adapter' | 'stufe_a' | 'stufe_b' | 'stufe_c' | 'keiner';
  quelle_url: string | null; hinweis: string | null; quelle_beleg: 'B' | 'W' | 'K';
  status: 'ungeprueft' | 'auslaufend';
}

const S = (s: KatalogSeed): KatalogSeed => s;
/** Konzept thought 0c6c27ac, Tabelle 1. Versionen werden NICHT eingetragen, sondern zur Installationszeit aufgeloest. */
export const KATALOG_SEEDS: readonly KatalogSeed[] = [
  S({ id: 'claude', anzeige: 'Claude Code', installer_art: 'nativ', paket: '@anthropic-ai/claude-code', bin_name: 'claude', headless_hinweis: '-p, stream-json', auth_arten: ['konto'], lizenz: 'proprietaer', lizenz_klasse: 'proprietaer', treiber_stufe: 'treiber', quelle_url: null, hinweis: 'Bestand: Bundle/Autoupdate im Runtime-Daemon, nicht ueber die Auswahl verwaltet.', quelle_beleg: 'B', status: 'ungeprueft' }),
  S({ id: 'codex', anzeige: 'Codex CLI', installer_art: 'npm', paket: '@openai/codex', bin_name: 'codex', headless_hinweis: 'exec / app-server', auth_arten: ['konto'], lizenz: 'Apache-2.0', lizenz_klasse: 'offen', treiber_stufe: 'treiber', quelle_url: null, hinweis: 'Bestand: Bundle/Autoupdate im Runtime-Daemon.', quelle_beleg: 'B', status: 'ungeprueft' }),
  S({ id: 'agy', anzeige: 'Antigravity (agy)', installer_art: 'keiner', paket: null, bin_name: 'agy', headless_hinweis: '-p, --output-format stream-json, --input-format stream-json, --continue, acp', auth_arten: ['konto'], lizenz: 'proprietaer', lizenz_klasse: 'proprietaer', treiber_stufe: 'stufe_a', quelle_url: 'https://antigravity.google/docs/cli/install', hinweis: 'Einzelbinary ~273 MB (lokal 1.5.14). Konto-Login im OS-Keyring: im Container ungeklaert (Probelauf mit D-Bus/Keyring). Skript-Installer noch nicht freigegeben.', quelle_beleg: 'B', status: 'ungeprueft' }),
  S({ id: 'opencode', anzeige: 'OpenCode', installer_art: 'npm', paket: 'opencode-ai', bin_name: 'opencode', headless_hinweis: 'run, serve (HTTP)', auth_arten: ['schluessel', 'konto'], lizenz: 'MIT', lizenz_klasse: 'offen', treiber_stufe: 'stufe_a', quelle_url: 'https://opencode.ai', hinweis: 'Webquellen nennen eine v2 (unbestaetigt). Modelle nicht mehr gratis (User 25.10.). Schluessel nur ueber den Tresor als Env.', quelle_beleg: 'W', status: 'ungeprueft' }),
  S({ id: 'kimi', anzeige: 'Kimi Code', installer_art: 'npm', paket: '@moonshot-ai/kimi-code', bin_name: 'kimi', headless_hinweis: '-p, --output-format stream-json; kimi login (Device-Code)', auth_arten: ['device', 'schluessel'], lizenz: null, lizenz_klasse: 'unbekannt', treiber_stufe: 'stufe_a', quelle_url: 'https://github.com/MoonshotAI/kimi-code', hinweis: 'Nachfolger des archivierten kimi-cli. Paket-/Binaername aus Webquellen, per Probelauf pruefen.', quelle_beleg: 'W', status: 'ungeprueft' }),
  S({ id: 'qwen', anzeige: 'Qwen Code', installer_art: 'npm', paket: '@qwen-code/qwen-code', bin_name: 'qwen', headless_hinweis: '-p', auth_arten: ['schluessel'], lizenz: 'Apache-2.0', lizenz_klasse: 'offen', treiber_stufe: 'stufe_b', quelle_url: null, hinweis: 'Qwen-OAuth-Gratistier seit 15.04.2026 eingestellt.', quelle_beleg: 'W', status: 'ungeprueft' }),
  S({ id: 'aider', anzeige: 'Aider', installer_art: 'keiner', paket: null, bin_name: 'aider', headless_hinweis: '--message', auth_arten: ['schluessel'], lizenz: 'Apache-2.0', lizenz_klasse: 'offen', treiber_stufe: 'stufe_c', quelle_url: null, hinweis: 'Python (uv/pipx), Installer noch nicht freigegeben. Pflege laut Webquelle nachlassend.', quelle_beleg: 'W', status: 'ungeprueft' }),
  S({ id: 'goose', anzeige: 'Goose', installer_art: 'keiner', paket: null, bin_name: 'goose', headless_hinweis: null, auth_arten: ['schluessel'], lizenz: 'Apache-2.0', lizenz_klasse: 'offen', treiber_stufe: 'stufe_c', quelle_url: 'https://github.com/aaif-goose/goose', hinweis: 'Skript-Installer noch nicht freigegeben; Repo von block/ nach aaif-goose/ umgezogen.', quelle_beleg: 'W', status: 'ungeprueft' }),
  S({ id: 'crush', anzeige: 'Crush (Charm)', installer_art: 'npm', paket: '@charmland/crush', bin_name: 'crush', headless_hinweis: null, auth_arten: ['schluessel'], lizenz: 'FSL-1.1-MIT', lizenz_klasse: 'eingeschraenkt', treiber_stufe: 'stufe_c', quelle_url: null, hinweis: 'Quelloffen mit Einschraenkung (nach 2 Jahren MIT); headless nicht belegt.', quelle_beleg: 'W', status: 'ungeprueft' }),
  S({ id: 'copilot', anzeige: 'GitHub Copilot CLI', installer_art: 'npm', paket: '@github/copilot', bin_name: 'copilot', headless_hinweis: '-p; login --device-code', auth_arten: ['konto', 'device', 'schluessel'], lizenz: null, lizenz_klasse: 'proprietaer', treiber_stufe: 'stufe_b', quelle_url: null, hinweis: 'Paketname ungeprueft (Modellwissen). CI: Env COPILOT_GITHUB_TOKEN (PAT).', quelle_beleg: 'K', status: 'ungeprueft' }),
  S({ id: 'cursor', anzeige: 'Cursor CLI', installer_art: 'keiner', paket: null, bin_name: 'cursor-agent', headless_hinweis: 'agent -p', auth_arten: ['konto', 'schluessel'], lizenz: null, lizenz_klasse: 'proprietaer', treiber_stufe: 'stufe_b', quelle_url: null, hinweis: 'Skript-Installer noch nicht freigegeben. CI: Env CURSOR_API_KEY.', quelle_beleg: 'W', status: 'ungeprueft' }),
  S({ id: 'amp', anzeige: 'Amp', installer_art: 'npm', paket: '@sourcegraph/amp', bin_name: 'amp', headless_hinweis: 'amp -x', auth_arten: ['schluessel'], lizenz: null, lizenz_klasse: 'proprietaer', treiber_stufe: 'stufe_b', quelle_url: null, hinweis: 'Paketname ungeprueft (Modellwissen).', quelle_beleg: 'K', status: 'ungeprueft' }),
  S({ id: 'droid', anzeige: 'Factory Droid', installer_art: 'keiner', paket: null, bin_name: 'droid', headless_hinweis: 'droid exec --output-format json', auth_arten: ['konto'], lizenz: null, lizenz_klasse: 'proprietaer', treiber_stufe: 'stufe_b', quelle_url: null, hinweis: 'Skript-Installer noch nicht freigegeben.', quelle_beleg: 'W', status: 'ungeprueft' }),
];

export const CONTAINER_NAME_MUSTER = /^synapse-runtime-[a-z0-9][a-z0-9-]{0,40}$/;
export const CLI_CONTAINER_STANDARD = 'synapse-runtime-cli';
const EXAKTE_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const DIST_TAG = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

/** Version oder dist-tag; null = Kanal 'latest'. Wirft CliKatalogFehler('ziel_ungueltig'). */
export function pruefeVersionsZiel(ziel: unknown): string | null {
  if (ziel === null || ziel === undefined || ziel === '') return null;
  if (typeof ziel !== 'string' || !(EXAKTE_VERSION.test(ziel.trim()) || DIST_TAG.test(ziel.trim()))) throw new CliKatalogFehler('ziel_ungueltig', 'Version muss exakt (x.y.z) oder ein dist-tag sein');
  return ziel.trim();
}

/** P29-T19: aus dem Katalog genommene CLIs (User 14.12.2026: Gemini CLI gibt es nicht mehr). Seeds legen nie nach (ON CONFLICT DO NOTHING). */
export const KATALOG_ENTFERNT: readonly string[] = ['gemini'];

export async function stelleKatalogSicher(): Promise<{ eingefuegt: number }> {
  const r = await getPool().query(
    `INSERT INTO cli_katalog (id, anzeige, installer_art, paket, bin_name, headless_hinweis, auth_arten, lizenz, lizenz_klasse, treiber_stufe, quelle_url, hinweis, quelle_beleg, status)
     SELECT t.id, t.anzeige, t.installer_art, t.paket, t.bin_name, t.headless_hinweis, ARRAY(SELECT jsonb_array_elements_text(t.auth_arten)), t.lizenz, t.lizenz_klasse, t.treiber_stufe, t.quelle_url, t.hinweis, t.quelle_beleg, t.status
       FROM jsonb_to_recordset($1::jsonb) AS t(id text, anzeige text, installer_art text, paket text, bin_name text, headless_hinweis text, auth_arten jsonb, lizenz text, lizenz_klasse text, treiber_stufe text, quelle_url text, hinweis text, quelle_beleg text, status text)
     ON CONFLICT (id) DO NOTHING`, [JSON.stringify(KATALOG_SEEDS)]);
  // P29-T19: die Zeile in der DB wird nur DEAKTIVIERT, nie geloescht: listeKatalog zeigt sie nicht mehr, setzeAuswahl lehnt sie mit cli_unbekannt ab;
  // vorhandene cli_container_auswahl-Zeilen bleiben unberuehrt (Altbestand, kein Fehler beim Lesen/Anzeigen).
  await getPool().query('UPDATE cli_katalog SET aktiv = false, updated_at = NOW() WHERE id = ANY($1::text[]) AND aktiv', [KATALOG_ENTFERNT]);
  return { eingefuegt: r.rowCount ?? 0 };
}

export interface KatalogZeile {
  id: string; anzeige: string; installer_art: string; paket: string | null; bin_name: string; headless_hinweis: string | null;
  auth_arten: string[]; lizenz: string | null; lizenz_klasse: string; treiber_stufe: string; quelle_url: string | null; hinweis: string | null;
  quelle_beleg: string; status: string; geprueft_am: string | null; aktiv: boolean;
  /** Hinweis fuer die UI: proprietaer -> Lizenz-/Kontohinweis anzeigen, Nutzung entscheidet der User (Entscheidung 44566 Punkt 3). */
  lizenz_hinweis: string | null;
  installierbar: boolean;
}

const SPALTEN = 'id, anzeige, installer_art, paket, bin_name, headless_hinweis, auth_arten, lizenz, lizenz_klasse, treiber_stufe, quelle_url, hinweis, quelle_beleg, status, geprueft_am, aktiv';

function zuZeile(r: Record<string, unknown>): KatalogZeile {
  const klasse = String(r.lizenz_klasse);
  return {
    id: String(r.id), anzeige: String(r.anzeige), installer_art: String(r.installer_art), paket: (r.paket as string | null) ?? null,
    bin_name: String(r.bin_name), headless_hinweis: (r.headless_hinweis as string | null) ?? null, auth_arten: (r.auth_arten as string[]) ?? [],
    lizenz: (r.lizenz as string | null) ?? null, lizenz_klasse: klasse, treiber_stufe: String(r.treiber_stufe), quelle_url: (r.quelle_url as string | null) ?? null,
    hinweis: (r.hinweis as string | null) ?? null, quelle_beleg: String(r.quelle_beleg), status: String(r.status),
    geprueft_am: r.geprueft_am ? new Date(r.geprueft_am as string | Date).toISOString() : null, aktiv: r.aktiv === true,
    lizenz_hinweis: klasse === 'proprietaer' ? 'Proprietaere CLI: Lizenz und Konto/Abo muessen fuer die Nutzung auf einem Server-Container vom User geklaert sein.'
      : klasse === 'eingeschraenkt' ? 'Quelloffen mit Einschraenkung (siehe Lizenz).' : klasse === 'unbekannt' ? 'Lizenz nicht belegt.' : null,
    installierbar: r.installer_art === 'npm',
  };
}

export async function listeKatalog(): Promise<KatalogZeile[]> {
  const r = await getPool().query(`SELECT ${SPALTEN} FROM cli_katalog WHERE aktiv ORDER BY id`);
  return r.rows.map((z: Record<string, unknown>) => zuZeile(z));
}

/** Instanz eines Runtime-Containers (P29-T3 Y1, Plan 91bd311d): Server = ort 'server' + knoten_id '', Tray-Knoten = ort 'knoten' + embedding_knoten.node_id. */
export interface InstanzRef { ort: 'server' | 'knoten'; knoten_id: string; container: string }

export interface AuswahlZeile {
  ort: 'server' | 'knoten'; knoten_id: string; container_name: string; cli_id: string; installieren: boolean; version_wunsch: string | null; kanal: string; autoupdate: boolean;
  zuletzt_ergebnis: unknown; zuletzt_am: string | null; geaendert_von: string | null;
  /** Besitzer (P31, thought 8f6ece1b): Vorbereitung, NULL = nicht gesetzt; Freigaben folgen in einer eigenen Tabelle. */
  besitzer: string | null;
}

const KNOTEN_ID_MUSTER = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,119}$/;
const AUSWAHL_SPALTEN = 'ort, knoten_id, container_name, cli_id, installieren, version_wunsch, kanal, autoupdate, zuletzt_ergebnis, zuletzt_am, geaendert_von, besitzer';
const ERGEBNIS_MAX_ZEICHEN = 20000;

function zuAuswahl(z: Record<string, unknown>): AuswahlZeile {
  return {
    ort: z.ort === 'knoten' ? 'knoten' : 'server', knoten_id: String(z.knoten_id ?? ''), container_name: String(z.container_name), cli_id: String(z.cli_id),
    installieren: z.installieren === true, version_wunsch: (z.version_wunsch as string | null) ?? null, kanal: String(z.kanal), autoupdate: z.autoupdate === true,
    zuletzt_ergebnis: z.zuletzt_ergebnis ?? null, zuletzt_am: z.zuletzt_am ? new Date(z.zuletzt_am as string | Date).toISOString() : null,
    geaendert_von: (z.geaendert_von as string | null) ?? null, besitzer: (z.besitzer as string | null) ?? null,
  };
}

export function pruefeContainerNamenMuster(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !CONTAINER_NAME_MUSTER.test(name)) throw new CliKatalogFehler('container_ungueltig', 'Containername muss synapse-runtime-<name> sein');
}

/**
 * Instanz aus Containername (+ optional ort/knoten_id) oder aus einem Objekt {container, ort, knoten_id} bilden und pruefen.
 * Ohne Angabe von ort und knoten_id gilt der Server (Alias fuer aeltere Clients). knoten_id ohne ort 'knoten' ist ein Fehler (kein stiller Rueckfall).
 */
export function normalisiereInstanz(e: unknown, opt: { ort?: unknown; knoten_id?: unknown } = {}): InstanzRef {
  const roh = (typeof e === 'object' && e !== null ? e : { container: e, ort: opt.ort, knoten_id: opt.knoten_id }) as { container?: unknown; ort?: unknown; knoten_id?: unknown };
  const container = roh.container;
  pruefeContainerNamenMuster(container);
  const knoten = roh.knoten_id === undefined || roh.knoten_id === null ? '' : roh.knoten_id;
  if (typeof knoten !== 'string') throw new CliKatalogFehler('instanz_ungueltig', 'knoten_id muss Text sein');
  const ortRoh = roh.ort === undefined || roh.ort === null || roh.ort === '' ? null : roh.ort;
  if (ortRoh === null) {
    if (knoten !== '') throw new CliKatalogFehler('instanz_ungueltig', 'knoten_id braucht ort "knoten"');
    return { ort: 'server', knoten_id: '', container };
  }
  if (ortRoh === 'server') {
    if (knoten !== '') throw new CliKatalogFehler('instanz_ungueltig', 'Eine Server-Instanz hat keine knoten_id');
    return { ort: 'server', knoten_id: '', container };
  }
  if (ortRoh === 'knoten') {
    if (!KNOTEN_ID_MUSTER.test(knoten)) throw new CliKatalogFehler('instanz_ungueltig', 'Eine Knoten-Instanz braucht eine gueltige knoten_id (max. 120 Zeichen)');
    return { ort: 'knoten', knoten_id: knoten, container };
  }
  throw new CliKatalogFehler('instanz_ungueltig', 'ort muss "server" oder "knoten" sein');
}

export const gleicheInstanz = (a: InstanzRef, b: InstanzRef): boolean => a.ort === b.ort && a.knoten_id === b.knoten_id && a.container === b.container;

/** Opus-Auflage A3: unbekannte angefragte Instanz = Fehler instanz_unbekannt; nur OHNE Angabe gilt die erste (Server-Standard). */
export function waehleInstanz(instanzen: readonly InstanzRef[], angefragt: InstanzRef | null): InstanzRef {
  if (!angefragt) {
    const standard = instanzen[0];
    if (!standard) throw new CliKatalogFehler('instanz_unbekannt', 'Keine Instanz bekannt');
    return standard;
  }
  const treffer = instanzen.find((i) => gleicheInstanz(i, angefragt));
  if (!treffer) throw new CliKatalogFehler('instanz_unbekannt', `Instanz "${angefragt.container}" (${angefragt.ort}${angefragt.knoten_id ? ' ' + angefragt.knoten_id : ''}) ist nicht bekannt`);
  return treffer;
}

export async function leseAuswahl(container: unknown, opt: { ort?: unknown; knoten_id?: unknown } = {}): Promise<AuswahlZeile[]> {
  const i = normalisiereInstanz(container, opt);
  const r = await getPool().query(
    `SELECT ${AUSWAHL_SPALTEN} FROM cli_container_auswahl WHERE ort = $1 AND knoten_id = $2 AND container_name = $3 ORDER BY cli_id`, [i.ort, i.knoten_id, i.container]);
  return r.rows.map((z: Record<string, unknown>) => zuAuswahl(z));
}

/**
 * Instanz muss bekannt sein. Server: der gemeinsame CLI-Container oder eine Runtime-Zeile mit ort 'server'. Knoten: Runtime-Zeile mit ort 'knoten' + knoten_id,
 * oder der gemeinsame CLI-Container auf einem registrierten Knoten (embedding_knoten.node_id). Vergleiche nur mit COALESCE(knoten_id, '') (Opus-Auflage A2).
 * Hinweis A2: agent_runtime_instances ist KEINE Instanzliste (PK runtime); eine eigene Instanztabelle folgt vor Y2/Y4.
 */
export async function pruefeInstanzBekannt(e: unknown, opt: { ort?: unknown; knoten_id?: unknown } = {}): Promise<InstanzRef> {
  const i = normalisiereInstanz(e, opt);
  const pool = getPool();
  if (i.ort === 'server') {
    if (i.container === CLI_CONTAINER_STANDARD) return i;
    const r = await pool.query("SELECT 1 FROM agent_runtime_instances WHERE container_name = $1 AND COALESCE(ort, 'server') = 'server' AND COALESCE(knoten_id, '') = '' LIMIT 1", [i.container]);
    if (!r.rows.length) throw new CliKatalogFehler('instanz_unbekannt', `Container "${i.container}" ist weder der CLI-Container noch eine konfigurierte Runtime`);
    return i;
  }
  const z = await pool.query("SELECT 1 FROM agent_runtime_instances WHERE container_name = $1 AND ort = 'knoten' AND COALESCE(knoten_id, '') = $2 LIMIT 1", [i.container, i.knoten_id]);
  if (z.rows.length) return i;
  if (i.container === CLI_CONTAINER_STANDARD) {
    const k = await pool.query('SELECT 1 FROM embedding_knoten WHERE node_id = $1 LIMIT 1', [i.knoten_id]);
    if (k.rows.length) return i;
  }
  throw new CliKatalogFehler('instanz_unbekannt', `Knoten-Instanz "${i.container}" auf "${i.knoten_id}" ist nicht bekannt`);
}

/** Kompatibilitaet: nur Containername, immer Server-Instanz. */
export async function pruefeContainerBekannt(name: unknown): Promise<string> {
  return (await pruefeInstanzBekannt(name)).container;
}

export interface AuswahlWunsch { installieren?: boolean; version_wunsch?: unknown; kanal?: unknown; autoupdate?: boolean }

export async function setzeAuswahl(container: unknown, cliId: unknown, w: AuswahlWunsch, akteur: string, opt: { ort?: unknown; knoten_id?: unknown } = {}): Promise<AuswahlZeile> {
  const instanz = await pruefeInstanzBekannt(container, opt);
  if (typeof cliId !== 'string') throw new CliKatalogFehler('cli_ungueltig', 'cli_id fehlt');
  const k = await getPool().query('SELECT id, installer_art, aktiv FROM cli_katalog WHERE id = $1', [cliId]);
  const eintrag = k.rows[0] as { id: string; installer_art: string; aktiv: boolean } | undefined;
  if (!eintrag || !eintrag.aktiv) throw new CliKatalogFehler('cli_unbekannt', `CLI "${cliId}" ist nicht im Katalog`);
  const installieren = w.installieren !== false;
  // P29-T3: Nur die bereits im gemeinsamen Image enthaltene CLI freischalten.
  // Kein Installer und kein Auto-Update. Die alte npm-Sperre bleibt bestehen.
  const imageAuswahl = cliId === 'agy' && instanz.container === CLI_CONTAINER_STANDARD &&
    w.kanal === 'image' && w.installieren === true && !w.version_wunsch && !w.autoupdate;
  if (installieren && eintrag.installer_art !== 'npm' && !imageAuswahl) {
    throw new CliKatalogFehler('nicht_installierbar', `"${cliId}" ist ueber die Allow-List noch nicht installierbar (installer_art ${eintrag.installer_art})`);
  }
  const version = pruefeVersionsZiel(w.version_wunsch);
  const kanal = w.kanal === undefined || w.kanal === null || w.kanal === '' ? 'latest' : pruefeVersionsZiel(w.kanal) ?? 'latest';
  const r = await getPool().query(
    `INSERT INTO cli_container_auswahl (ort, knoten_id, container_name, cli_id, installieren, version_wunsch, kanal, autoupdate, geaendert_von)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (ort, knoten_id, container_name, cli_id) DO UPDATE SET installieren=EXCLUDED.installieren, version_wunsch=EXCLUDED.version_wunsch, kanal=EXCLUDED.kanal,
       autoupdate=EXCLUDED.autoupdate, geaendert_von=EXCLUDED.geaendert_von, updated_at=NOW()
     RETURNING ${AUSWAHL_SPALTEN}`,
    [instanz.ort, instanz.knoten_id, instanz.container, cliId, installieren, version, kanal, w.autoupdate === true, akteur.slice(0, 120)]);
  return zuAuswahl(r.rows[0] as Record<string, unknown>);
}

/**
 * Speichert das letzte Aktionsergebnis der Instanz. Ein Ergebnis ueber 20000 Zeichen wird NICHT mitten im JSON abgeschnitten (frueher ungueltiges JSON, UPDATE scheiterte),
 * sondern als gueltiges Objekt {abgeschnitten, laenge, anfang} abgelegt. Rueckgabe: true, wenn eine Zeile aktualisiert wurde.
 */
export async function speichereInstallErgebnis(container: unknown, cliId: string, ergebnis: unknown, opt: { ort?: unknown; knoten_id?: unknown } = {}): Promise<boolean> {
  const i = normalisiereInstanz(container, opt);
  const roh = JSON.stringify(ergebnis ?? null) ?? 'null';
  const wert = roh.length > ERGEBNIS_MAX_ZEICHEN ? JSON.stringify({ abgeschnitten: true, laenge: roh.length, anfang: roh.slice(0, ERGEBNIS_MAX_ZEICHEN - 1000) }) : roh;
  const r = await getPool().query(
    'UPDATE cli_container_auswahl SET zuletzt_ergebnis = $5::jsonb, zuletzt_am = NOW(), updated_at = NOW() WHERE ort = $1 AND knoten_id = $2 AND container_name = $3 AND cli_id = $4',
    [i.ort, i.knoten_id, i.container, cliId, wert]);
  return (r.rowCount ?? 0) > 0;
}
