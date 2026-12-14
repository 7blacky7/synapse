/**
 * P29-T17 (Plan A, ahorn GO): Kontingent je CLI im gemeinsamen Container (synapse-runtime-cli), NUR LESEND und nie geschaetzt.
 * QUELLE Codex: Sitzungsdateien /root/.codex/sessions/<jahr>/<monat>/<tag>/rollout-*.jsonl enthalten je Antwort ein Objekt 'rate_limits'
 *   (primary/secondary mit used_percent, window_minutes, resets_at; limit_id, plan_type, rate_limit_reached_type; belegt durch eine echte Zeile,
 *   Koordinator 14.12.2026, thought f02b0e51). Ausgewaehlt und ausgelesen wird IM Container durch eine feste node-Vorlage (kein Nutzertext): sie nimmt
 *   die juengsten Dateien, liest je Datei nur die letzten 256 KB, geht rueckwaerts bis zur ersten Zeile mit "rate_limits" und gibt NUR
 *   { timestamp, rate_limits: { limit_id, plan_type, rate_limit_reached_type, primary, secondary } } aus (Zahlen und kurze Texte; keine
 *   credits, kein balance, kein Gespraechsinhalt, keine Pfade). Die uebrige Zeile verlaesst den Container nie (ihre Form ist nicht belegt).
 *   Dieser Parser prueft die Ausgabe danach noch einmal (Typen, Grenzen, Plausibilitaet, Messzeit) und kennt keinen Rohtext der Zeile.
 * CLAUDE: Prozent nur ueber die Mod in einer laufenden Sitzung (Teil D, NICHT gebaut, Entscheidung beim User) -> 'nicht_verfuegbar'.
 * AGY: vom Anbieter nichts geliefert -> 'nicht_verfuegbar'.
 * SCHALTER cli_kontingent_anzeige (Produkt-Schalter, global/projekt, Standard AUS, nur ausdruecklich). AUS = keine Probe, status 'funktion_aus'.
 * DEBUG: jede Antwort traegt Quelle, Messzeit, Grund und debug (ausgabe_bytes, exit_code, dauer_ms, fehler). Keine Zahl ohne Messzeit.
 */
export const CLI_KONTINGENT_FUNKTION = 'cli_kontingent_anzeige' as const;
/** Zwischenspeicher der Probe; 'Erneut pruefen' (neu) liest live. */
export const KONTINGENT_CACHE_MS = 60_000;
/** Ab diesem Alter der Messung gilt der Stand als 'veraltet' (letzter Lauf, nicht jetzt). */
export const KONTINGENT_VERALTET_MS = 24 * 60 * 60_000;
export const KONTINGENT_ZEITLIMIT_MS = 15_000;
/** Zweite Schranke: laengere Ausgabe wird nicht geparst. */
export const KONTINGENT_AUSGABE_MAX = 16 * 1024;
export const CODEX_SITZUNGEN_VERZEICHNIS = '/root/.codex/sessions';

export type KontingentStatus = 'gemessen' | 'veraltet' | 'unbekannt' | 'nicht_verfuegbar';
export interface KontingentFenster {
  /** Aus window_minutes abgeleitet (300 = '5 h', 10080 = 'Woche'), nie geraten. */
  label: string;
  fenster_minuten: number;
  /** 0..100, eine Nachkommastelle. */
  prozent: number;
  reset_am: string | null;
  /** true = der Reset liegt vor jetzt: die Messung gilt fuer dieses Fenster nicht mehr. */
  abgelaufen: boolean;
}
export interface KontingentEintrag {
  status: KontingentStatus;
  quelle: string | null;
  grund: string | null;
  plan: string | null;
  gemessen_am: string | null;
  fenster: KontingentFenster[];
  /** null = unbekannt (keine Messung); false = der Anbieter liefert kein Fenster bis 24 h. */
  tag_geliefert: boolean | null;
  /** rate_limit_reached_type als kurzer Text (Whitelist [a-z_], max 40), nicht ausgewertet. */
  erreicht_text: string | null;
  debug?: { ausgabe_bytes: number; exit_code: number | null; dauer_ms: number | null; fehler: string | null };
}
export interface KontingentMeta { exitCode?: number | null; dauerMs?: number; fehler?: string }

export async function leseCliKontingentSchalter(project: string | null = null): Promise<{ aktiv: boolean; quelle: string | null }> {
  try {
    const { leseProfilProduktSchalter } = await import('./agent-profil-schalter.js');
    const s = await leseProfilProduktSchalter(CLI_KONTINGENT_FUNKTION, project);
    return { aktiv: s.aktiv && !s.letzter_fehler, quelle: s.quelle ?? null };
  } catch { return { aktiv: false, quelle: null }; }
}

export function kontingentCacheGueltig(zeit: number, jetzt: number, neu: boolean): boolean {
  return !neu && jetzt >= zeit && jetzt - zeit < KONTINGENT_CACHE_MS;
}

/**
 * Feste Vorlage fuer docker exec (Env leer lassen, das Container-Env gilt): node -e <Skript>. Das Skript enthaelt KEINEN Nutzertext.
 * Ausgabe: genau eine JSON-Zeile oder '{}', wenn keine Datei/Zeile gefunden wurde.
 */
const codexAuszugSkript = (wurzel: string): string => String.raw`const fs=require('fs');
const W=${JSON.stringify(wurzel)};
const ls=d=>{try{return fs.readdirSync(d).sort().reverse()}catch(e){return []}};
const num=x=>typeof x==='number'&&isFinite(x)?x:null;
const txt=x=>typeof x==='string'?x.slice(0,40):null;
const fen=w=>w&&typeof w==='object'?{used_percent:num(w.used_percent),window_minutes:num(w.window_minutes),resets_at:num(w.resets_at)}:null;
const dateien=[];
outer:for(const y of ls(W))for(const m of ls(W+'/'+y))for(const d of ls(W+'/'+y+'/'+m)){
const dir=W+'/'+y+'/'+m+'/'+d;
for(const f of ls(dir))if(/^rollout-.*\.jsonl$/.test(f)){try{dateien.push({p:dir+'/'+f,t:fs.statSync(dir+'/'+f).mtimeMs})}catch(e){}}
if(dateien.length>=5)break outer}
dateien.sort((a,b)=>b.t-a.t);
for(const f of dateien.slice(0,5)){
let buf;try{const fd=fs.openSync(f.p,'r');const st=fs.fstatSync(fd);const n=Math.min(st.size,262144);buf=Buffer.alloc(n);fs.readSync(fd,buf,0,n,st.size-n);fs.closeSync(fd)}catch(e){continue}
const z=buf.toString('utf8').split('\n');
for(let i=z.length-1;i>=0;i--){
if(z[i].indexOf('"rate_limits"')<0)continue;
let o;try{o=JSON.parse(z[i])}catch(e){continue}
const r=(o&&o.payload&&o.payload.rate_limits)||(o&&o.rate_limits);
if(!r||typeof r!=='object')continue;
process.stdout.write(JSON.stringify({timestamp:txt(o.timestamp),rate_limits:{limit_id:txt(r.limit_id),plan_type:txt(r.plan_type),rate_limit_reached_type:txt(r.rate_limit_reached_type),primary:fen(r.primary),secondary:fen(r.secondary)}}));
process.exit(0)}}
process.stdout.write('{}');`;

/** `wurzel` nur fuer Tests (Temp-Verzeichnis); der Standard ist der feste Pfad im Container. */
export function baueCodexKontingentBefehl(wurzel: string = CODEX_SITZUNGEN_VERZEICHNIS): string[] {
  return ['node', '-e', codexAuszugSkript(wurzel)];
}

const FENSTER_MAX_MIN = 525_600;
const zahl = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const kurzText = (x: unknown, form: RegExp): string | null => (typeof x === 'string' && form.test(x) ? x : null);

/** Beschriftung aus der Fensterlaenge: 300 -> '5 h', 1440 -> 'Tag', 10080 -> 'Woche', sonst 'N h' bzw. 'N min'. */
export function fensterLabel(minuten: number): string {
  if (minuten % 10080 === 0) return minuten === 10080 ? 'Woche' : `${minuten / 10080} Wochen`;
  if (minuten % 1440 === 0) return minuten === 1440 ? 'Tag' : `${minuten / 1440} Tage`;
  if (minuten % 60 === 0) return `${minuten / 60} h`;
  return `${minuten} min`;
}

/** resets_at: Epoch in Sekunden (Codex), bei Werten ab 1e12 Millisekunden. */
export function resetEpochZuMs(v: number): number { return v < 1e12 ? v * 1000 : v; }

function parseFenster(w: unknown, jetzt: number): KontingentFenster | null {
  if (!w || typeof w !== 'object') return null;
  const o = w as Record<string, unknown>;
  const p = zahl(o.used_percent), m = zahl(o.window_minutes), r = zahl(o.resets_at);
  if (p === null || p < 0 || p > 100 || m === null || !Number.isInteger(m) || m < 1 || m > FENSTER_MAX_MIN) return null;
  let resetMs: number | null = null;
  if (r !== null && r > 0) {
    const ms = resetEpochZuMs(r);
    // Unplausibel: der Reset liegt weiter als ein volles Fenster in der Zukunft -> Fenster verwerfen, nichts raten.
    if (ms > jetzt + m * 60_000 * 1.01) return null;
    resetMs = ms;
  }
  return { label: fensterLabel(m), fenster_minuten: m, prozent: Math.round(p * 10) / 10, reset_am: resetMs === null ? null : new Date(resetMs).toISOString(), abgelaufen: resetMs !== null && resetMs < jetzt };
}

function leer(status: KontingentStatus, grund: string, debug: KontingentEintrag['debug']): KontingentEintrag {
  return { status, quelle: 'sitzungsdatei', grund, plan: null, gemessen_am: null, fenster: [], tag_geliefert: null, erreicht_text: null, debug };
}

/** Ausgabe der Vorlage pruefen und in die Antwortform bringen. Wirft nie. Ohne Messzeit nie eine Zahl. */
export function parseCodexKontingent(stdout: string, jetzt: number = Date.now(), meta: KontingentMeta = {}): KontingentEintrag {
  const debug = { ausgabe_bytes: stdout.length, exit_code: meta.exitCode ?? null, dauer_ms: meta.dauerMs ?? null, fehler: meta.fehler ?? null };
  if (meta.fehler) return leer('unbekannt', 'lesen_fehlgeschlagen', debug);
  if (stdout.length > KONTINGENT_AUSGABE_MAX) return leer('unbekannt', 'ausgabe_zu_gross', debug);
  const text = stdout.trim();
  if (!text) return leer('unbekannt', meta.exitCode ? 'lesen_fehlgeschlagen' : 'keine_ausgabe', debug);
  let roh: unknown;
  try { roh = JSON.parse(text); } catch { return leer('unbekannt', 'ausgabe_ungueltig', debug); }
  if (!roh || typeof roh !== 'object' || Array.isArray(roh)) return leer('unbekannt', 'ausgabe_ungueltig', debug);
  const o = roh as Record<string, unknown>;
  const rl = o.rate_limits;
  if (!rl || typeof rl !== 'object' || Array.isArray(rl)) return leer('unbekannt', 'noch_kein_lauf', debug);
  const r = rl as Record<string, unknown>;
  const ts = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN;
  // Keine Zahl ohne Messzeit; eine Messzeit in der Zukunft (> 5 Min) ist unplausibel.
  if (!Number.isFinite(ts) || ts > jetzt + 5 * 60_000) return leer('unbekannt', 'messzeit_fehlt', debug);
  const fenster = [parseFenster(r.primary, jetzt), parseFenster(r.secondary, jetzt)]
    .filter((f): f is KontingentFenster => f !== null).sort((a, b) => a.fenster_minuten - b.fenster_minuten);
  const plan = kurzText(r.plan_type, /^[A-Za-z0-9_-]{1,20}$/);
  const erreicht = kurzText(r.rate_limit_reached_type, /^[a-z_]{1,40}$/);
  if (!fenster.length) return { ...leer('unbekannt', 'kein_fenster', debug), plan, gemessen_am: new Date(ts).toISOString(), erreicht_text: erreicht };
  const veraltet = jetzt - ts > KONTINGENT_VERALTET_MS || fenster.every((f) => f.abgelaufen);
  return {
    status: veraltet ? 'veraltet' : 'gemessen', quelle: 'sitzungsdatei', grund: null, plan, gemessen_am: new Date(ts).toISOString(), fenster,
    tag_geliefert: fenster.some((f) => f.fenster_minuten <= 1440), erreicht_text: erreicht, debug,
  };
}

/**
 * P29-T20 (User-Idee 14.12.2026, Koordinator): Claude-Kontingent im Container per 'claude -p /usage' (feste Vorlage, kein Nutzertext).
 * Belege Koordinator 14.12.2026: '--output-format json' zeigt total_cost_usd 0, input/output_tokens 0, num_turns 0 (kein Modellaufruf); keine
 * Synapse-Anmeldung, -Sitzung oder tool_calls (P1); .credentials.json unveraendert, auth status loggedIn (P2). Je Aufruf entsteht aber eine
 * Sitzungsdatei unter /root/.claude/projects/<cwd>/ -> eigenes Arbeitsverzeichnis, dessen Sitzungsordner nach jedem Aufruf geloescht wird
 * (nur dieser feste Ordner); der Exit-Code der CLI bleibt. Gelesen werden NUR Prozent und Reset der Wochenzeilen, keine Konto-Daten.
 */
export const CLAUDE_USAGE_ARBEITSORDNER = '/tmp/synapse-usage';
export function baueClaudeKontingentBefehl(): string[] {
  const sitzungen = '/root/.claude/projects/' + CLAUDE_USAGE_ARBEITSORDNER.replace(/[^A-Za-z0-9]/g, '-');
  return ['sh', '-c', `mkdir -p ${CLAUDE_USAGE_ARBEITSORDNER} && cd ${CLAUDE_USAGE_ARBEITSORDNER} && claude -p /usage; rc=$?; rm -rf ${sitzungen}; exit $rc`];
}
const MONATE: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
/** 'Dec 19, 5am' bzw. 'Dec 19, 5:30pm' (UTC) -> ms; Jahr aus jetzt, liegt das Datum mehr als 1 Tag zurueck, das naechste Jahr. null = nicht lesbar. */
export function claudeResetZuMs(text: string, jetzt: number): number | null {
  const m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(text.trim());
  if (!m) return null;
  const monat = MONATE[m[1].toLowerCase()];
  const tag = Number(m[2]), std12 = Number(m[3]), min = m[4] ? Number(m[4]) : 0;
  if (monat === undefined || tag < 1 || tag > 31 || std12 < 1 || std12 > 12 || min > 59) return null;
  const std = (std12 % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0);
  const jahr = new Date(jetzt).getUTCFullYear();
  let ms = Date.UTC(jahr, monat, tag, std, min);
  if (ms < jetzt - 24 * 60 * 60_000) ms = Date.UTC(jahr + 1, monat, tag, std, min);
  return ms;
}
/** Ausgabe von 'claude -p /usage' pruefen. Wirft nie. Messzeit = jetzt (Live-Abfrage). Nur Wochenzeilen; 'all models' zuerst, weitere Modelle mit Namen im Label. */
export function parseClaudeKontingent(stdout: string, jetzt: number = Date.now(), meta: KontingentMeta = {}): KontingentEintrag {
  const debug = { ausgabe_bytes: stdout.length, exit_code: meta.exitCode ?? null, dauer_ms: meta.dauerMs ?? null, fehler: meta.fehler ?? null };
  const ohne = (status: KontingentStatus, grund: string): KontingentEintrag => ({ ...leer(status, grund, debug), quelle: 'usage_befehl' });
  if (meta.fehler) return ohne('unbekannt', 'lesen_fehlgeschlagen');
  if (stdout.length > KONTINGENT_AUSGABE_MAX) return ohne('unbekannt', 'ausgabe_zu_gross');
  if (!stdout.trim()) return ohne('unbekannt', meta.exitCode ? 'lesen_fehlgeschlagen' : 'keine_ausgabe');
  const fenster: KontingentFenster[] = [];
  const zeile = /Current week \(([^)]{1,40})\):\s*(\d{1,3}(?:\.\d+)?)\s*%\s*used[^\n]*?resets\s+([^(\n]{3,40}?)\s*\(UTC\)/gi;
  for (const m of stdout.matchAll(zeile)) {
    const name = m[1].trim(), p = Number(m[2]);
    if (!Number.isFinite(p) || p < 0 || p > 100) continue;
    const alle = /^all models$/i.test(name);
    if (!alle && !/^[A-Za-z0-9 .-]{1,20}$/.test(name)) continue;
    const label = alle ? fensterLabel(10080) : fensterLabel(10080) + ' (' + name + ')';
    if (fenster.some((f) => f.label === label)) continue;
    let reset = claudeResetZuMs(m[3], jetzt);
    // Unplausibel: Reset weiter als eine Woche in der Zukunft -> ohne Reset, nichts raten.
    if (reset !== null && reset > jetzt + 10080 * 60_000 * 1.01) reset = null;
    const f: KontingentFenster = { label, fenster_minuten: 10080, prozent: Math.round(p * 10) / 10, reset_am: reset === null ? null : new Date(reset).toISOString(), abgelaufen: reset !== null && reset < jetzt };
    if (alle) fenster.unshift(f); else fenster.push(f);
    if (fenster.length >= 4) break;
  }
  if (!fenster.some((f) => f.label === fensterLabel(10080))) return ohne('unbekannt', 'kein_fenster');
  const plan = /using your subscription/i.test(stdout) ? 'abo' : null;
  return { status: 'gemessen', quelle: 'usage_befehl', grund: null, plan, gemessen_am: new Date(jetzt).toISOString(), fenster, tag_geliefert: false, erreicht_text: null, debug };
}
/** Gemessene Woche (all models) in die Form der gespeicherten Mod-Messung (kind seven_day); null = nichts zu speichern. */
export function claudeUsageAlsModMessung(e: KontingentEintrag): { gemessen_ms: number; fenster: Array<{ kind: 'seven_day'; prozent: number; reset_am: string | null }> } | null {
  if (e.status !== 'gemessen' || !e.gemessen_am) return null;
  const woche = e.fenster.find((f) => f.label === fensterLabel(10080));
  const ms = Date.parse(e.gemessen_am);
  if (!woche || !Number.isFinite(ms)) return null;
  return { gemessen_ms: ms, fenster: [{ kind: 'seven_day', prozent: woche.prozent, reset_am: woche.reset_am }] };
}
/**
 * Taktregel (User-Vorgabe 14.12.2026): bedingung 'aus' = nie; 'immer' = nach Abstand; 'aktiver_agent' (Standard) = nach Abstand UND nur, wenn
 * ein Agent im Container in den letzten aktivMin Minuten aktiv war (sonst gilt Synapse als nicht aktiv: keine Abfrage). Klick 'Erneut pruefen' ist davon frei.
 */
export function claudeUsageFaellig(o: { bedingung: string; abstandMin: number; aktivMin: number; letzteMessungMs: number | null; letzteAktivitaetMs: number | null; jetzt: number;
  /** F1 ahorn: letzter VERSUCH (auch fehlgeschlagen) dieses Prozesses; der Abstand gilt ab dem juengeren von Messung und Versuch (Backoff). */
  letzterVersuchMs?: number | null }): boolean {
  if (o.bedingung === 'aus') return false;
  const zuletzt = Math.max(o.letzteMessungMs ?? -Infinity, o.letzterVersuchMs ?? -Infinity);
  if (Number.isFinite(zuletzt) && o.jetzt - zuletzt < o.abstandMin * 60_000) return false;
  if (o.bedingung === 'immer') return true;
  return o.letzteAktivitaetMs !== null && o.jetzt - o.letzteAktivitaetMs <= o.aktivMin * 60_000;
}

/**
 * P29-T24 (User-Wunsch 14.12.2026): Antigravity-Kontingent per 'agy usage' im Container. Beleg Koordinator: ohne TTY 4 TAB-getrennte Zeilen
 * '<Gruppe>\t<Fenster> Limit Remaining\t<N>%\t<ISO-Reset oder leer>' (Gemini Models / Claude and GPT models; Weekly / Five Hour), EXIT 0, ca. 3-4 s.
 * Werte sind REMAINING: verbraucht = 100 - Wert. Gleiche Env-Whitelist wie die Statusprobe (agy-status.ts). Je Aufruf entsteht eine Logdatei
 * $HOME/.gemini/antigravity-cli/log/cli-<zeit>.log: nur die waehrend DIESES Aufrufs neu entstandenen cli-*.log werden geloescht (Zeitmarke).
 * Grenze (Entscheidung Koordinator 14.12.2026, vertretbar): startet genau in diesen ca. 3-4 s ein anderer agy-Prozess, wird dessen Log mitgeloescht; es sind nur Logs.
 * TOKEN (P2-analog, Beleg Koordinator 14.12.2026): agy login --status vor und nach 'agy usage' jeweils 'Signed in (Google OAuth)'; die Token-Datei
 * antigravity-oauth-token-unified blieb bei Folgeaufrufen unveraendert (Zeit und Groesse). Neu geschrieben wurde sie nur einmal beim ersten Aufruf
 * nach laengerer Pause, also ein gewoehnlicher Refresh, wie ihn jeder agy-Aufruf ohnehin ausloest. Laufende agy-Agenten bzw. Login-Terminal waren
 * dabei nicht aktiv (nicht geprueft).
 */
export function baueAgyKontingentBefehl(): string[] {
  const env = AGY_USAGE_ENV.map((k) => '${' + k + ':+"' + k + '=$' + k + '"}').join(' ');
  return ['/bin/sh', '-c', 'm=$(mktemp) || exit 1; /usr/bin/env -i ' + env + ' /usr/local/bin/agy usage; rc=$?; '
    + 'find "${HOME:-/root}/.gemini/antigravity-cli/log" -maxdepth 1 -type f -name "cli-*.log" -newer "$m" -delete 2>/dev/null; rm -f "$m"; exit $rc'];
}
const AGY_USAGE_ENV = ['HOME', 'PATH', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'] as const;
const AGY_GRUPPEN: Record<string, string> = { 'gemini models': 'Gemini', 'claude and gpt models': 'Claude/GPT' };
/** Ausgabe von 'agy usage' (TAB-Form) pruefen. Wirft nie. Messzeit = jetzt. Verbrauch = 100 - Remaining. Nur bekannte Gruppen und Fenster. */
export function parseAgyKontingent(stdout: string, jetzt: number = Date.now(), meta: KontingentMeta = {}): KontingentEintrag {
  const debug = { ausgabe_bytes: stdout.length, exit_code: meta.exitCode ?? null, dauer_ms: meta.dauerMs ?? null, fehler: meta.fehler ?? null };
  const ohne = (status: KontingentStatus, grund: string): KontingentEintrag => ({ ...leer(status, grund, debug), quelle: 'usage_befehl' });
  if (meta.fehler) return ohne('unbekannt', 'lesen_fehlgeschlagen');
  if (stdout.length > KONTINGENT_AUSGABE_MAX) return ohne('unbekannt', 'ausgabe_zu_gross');
  if (!stdout.trim()) return ohne('unbekannt', meta.exitCode ? 'lesen_fehlgeschlagen' : 'keine_ausgabe');
  const fenster: KontingentFenster[] = [];
  for (const roh of stdout.split('\n').slice(0, 20)) {
    const t = roh.split('\t').map((s) => s.trim());
    if (t.length < 3) continue;
    const gruppe = AGY_GRUPPEN[t[0].toLowerCase()];
    const minuten = /^weekly limit remaining$/i.test(t[1]) ? 10080 : /^five hour limit remaining$/i.test(t[1]) ? 300 : 0;
    const m = /^(\d{1,3}(?:\.\d+)?)%$/.exec(t[2]);
    if (!gruppe || !minuten || !m) continue;
    const rest = Number(m[1]);
    if (!Number.isFinite(rest) || rest < 0 || rest > 100) continue;
    const label = fensterLabel(minuten) + ' (' + gruppe + ')';
    if (fenster.some((f) => f.label === label)) continue;
    let reset: number | null = t[3] && t[3].length <= 40 ? Date.parse(t[3]) : NaN;
    if (!Number.isFinite(reset) || (reset as number) > jetzt + minuten * 60_000 * 1.01) reset = null;
    fenster.push({ label, fenster_minuten: minuten, prozent: Math.round((100 - rest) * 10) / 10, reset_am: reset === null ? null : new Date(reset).toISOString(), abgelaufen: reset !== null && reset < jetzt });
  }
  if (!fenster.length) return ohne('unbekannt', 'kein_fenster');
  fenster.sort((a, b) => (a.label.includes('Gemini') === b.label.includes('Gemini') ? b.fenster_minuten - a.fenster_minuten : a.label.includes('Gemini') ? -1 : 1));
  return { status: 'gemessen', quelle: 'usage_befehl', grund: null, plan: null, gemessen_am: new Date(jetzt).toISOString(), fenster, tag_geliefert: fenster.some((f) => f.fenster_minuten <= 1440), erreicht_text: null, debug };
}

export interface KontingentAntwort {
  schalter: { an: boolean; quelle: string | null };
  status: 'funktion_aus' | 'aktiv';
  geprueft_am?: string | null;
  claude?: KontingentEintrag;
  codex?: KontingentEintrag;
  agy?: KontingentEintrag;
}

const nichtVerfuegbar = (grund: string): KontingentEintrag => ({ status: 'nicht_verfuegbar', quelle: null, grund, plan: null, gemessen_am: null, fenster: [], tag_geliefert: null, erreicht_text: null });

/** Baustein fuer GET /api/projects/:name/cli-container-zustand (Feld kontingent). Schalter AUS = nur der Schalterstand, keine Probe. */
export function baueKontingentAntwort(e: { schalter: { aktiv: boolean; quelle: string | null }; codex: KontingentEintrag | null; /** P29-T24: Antigravity aus 'agy usage'; fehlt = wie bisher nicht geliefert. */ agy?: KontingentEintrag | null; /** P29-T17 Teil D2: gespeicherte Messung der Claude-Mod; null/fehlt = wie bisher nicht_verfuegbar. */ claude?: KontingentEintrag | null; geprueftAm: string | null; containerLaeuft: boolean }): KontingentAntwort {
  const schalter = { an: e.schalter.aktiv, quelle: e.schalter.quelle };
  if (!e.schalter.aktiv) return { schalter, status: 'funktion_aus' };
  return {
    schalter, status: 'aktiv', geprueft_am: e.geprueftAm,
    claude: e.claude ?? nichtVerfuegbar('nur_ueber_mod_in_laufender_sitzung'),
    codex: e.codex ?? { ...nichtVerfuegbar(e.containerLaeuft ? 'nicht_gelesen' : 'container_laeuft_nicht'), status: 'unbekannt', quelle: 'sitzungsdatei' },
    agy: e.agy ?? nichtVerfuegbar('vom_anbieter_nicht_geliefert'),
  };
}
