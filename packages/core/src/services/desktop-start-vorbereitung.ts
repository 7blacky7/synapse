import { getPool } from '../db/client.js';
import { aktuellerAccountZugang } from './auth-account.js';
import type { W1bAkteur } from './agent-profil-vertrag.js';
import { ProfilVerwaltungFehler, pruefeProfilVerwalter } from './agent-profil-verwalter.js';
import { desktopKontoAbrufFrisch, desktopKontoAusAufruf, desktopProjektImKonto, listeDesktopKontoDaemons } from './desktop-konto.js';
import { daemonProjektZiel } from './daemon-zielhost.js';
import { listModels } from './model-registry.js';
import { istVirtuellesProjekt } from './virtuelle-projekte.js';
import { enqueueDesktopKontoJob, enqueueSpecialistJob, waitForSpecialistJob } from './specialist-queue.js';

export const DESKTOP_ENTSCHEIDUNGEN = ['lokal','plattform','spaeter'] as const;
type Entscheidung = typeof DESKTOP_ENTSCHEIDUNGEN[number];
export const DESKTOP_ANGEBOT_ENTSCHEIDUNGEN = [...DESKTOP_ENTSCHEIDUNGEN, 'verwerfen'] as const;
type AngebotEntscheidung = typeof DESKTOP_ANGEBOT_ENTSCHEIDUNGEN[number];
type Cli = 'claude' | 'codex' | 'agy' | 'gemini';
type Roh = Record<string, unknown>;

export interface DesktopPruefung {
  desktop_ohne_projekt?: boolean;
  cli: Cli; vorhanden: boolean | null; version: string | null; pfad: string | null; shim: boolean;
  desktop_aktion_erlaubt: boolean; installation_anbietbar: boolean;
  grund: string | null; desktop_grund: string | null; methode: string | null;
}

export interface DesktopVorbereitung {
  pruefung: DesktopPruefung;
  entscheidung: Entscheidung | null;
  konto?: string;
}

const PROVIDER: Readonly<Record<string, Cli>> = { anthropic:'claude', openai:'codex', antigravity:'agy', google:'gemini' };
const text = (v: unknown): string | null => typeof v === 'string' ? v.slice(0,1000) : null;

function praefKonto(): string { return aktuellerAccountZugang()?.accountId ?? 'legacy'; }

async function desktopCliPruefen(project: string, hostname: string, cli: Cli, konto?: string): Promise<DesktopPruefung> {
  const job = konto ? await enqueueDesktopKontoJob({project,host:hostname,accountId:konto,action:'desktop_cli_pruefen',args:{cli}})
    : await enqueueSpecialistJob({ project, hostname, action:'desktop_cli_pruefen', args:{ cli, target_hostname:hostname } });
  const r = await waitForSpecialistJob(job.id, 12_000);
  const d = r.status === 'done' && r.result?.success === true ? r.result : {};
  return {
    ...(konto ? {desktop_ohne_projekt:true} : {}), cli, vorhanden: typeof d.vorhanden === 'boolean' ? d.vorhanden : null,
    version: text(d.version), pfad: text(d.pfad), shim:d.shim === true, desktop_aktion_erlaubt:d.desktop_aktion_erlaubt === true,
    installation_anbietbar:d.installation_anbietbar === true, grund:text(d.grund) ?? (d.vorhanden === undefined ? 'cli_pruefung_nicht_verfuegbar' : null),
    desktop_grund:text(d.desktop_grund), methode:text(d.methode),
  };
}

function cliFehler(p: DesktopPruefung): string | null {
  if (p.vorhanden !== true) return p.grund ?? (p.vorhanden === false ? 'cli_fehlt' : 'cli_pruefung_nicht_verfuegbar');
  if (!p.version || p.grund === 'cli_zu_alt') return p.grund ?? 'cli_version_unbestaetigt';
  return p.shim ? null : 'cli_shim_fehlt';
}

function mussEinrichten(p: DesktopPruefung): boolean {
  return ['cli_fehlt','cli_shim_fehlt','cli_zu_alt'].includes(cliFehler(p) ?? '');
}

async function lesePraeferenz(project: string, hostname: string, konto?: string) {
  const r = await getPool().query<{entscheidung: Entscheidung}>(
    'SELECT entscheidung FROM desktop_cli_praeferenzen WHERE konto=$1 AND projekt=$2 AND hostname=$3',
    [konto ?? praefKonto(),project,hostname]);
  return r.rows[0];
}

export async function desktopVorbereiten(project: string, hostname: string, provider: string, name: string, r: Roh, trayAngebot: boolean, konto?: string): Promise<DesktopVorbereitung> {
  const cli = PROVIDER[provider];
  if (!cli) throw new ProfilVerwaltungFehler('desktop_cli_unbekannt');
  if (r.desktop_entscheidung !== undefined || r.desktop_installieren !== undefined || r.desktop_kontext !== undefined)
    throw new ProfilVerwaltungFehler('desktop_nur_im_tray_einrichten');
  const [pruefung, praef] = await Promise.all([desktopCliPruefen(project,hostname,cli,konto),lesePraeferenz(project,hostname,konto)]);
  const entscheidung = praef?.entscheidung ?? null;
  const einrichtung = mussEinrichten(pruefung) && pruefung.installation_anbietbar;
  const nurFreigabe = !cliFehler(pruefung) && entscheidung === null;
  if ((trayAngebot || !!konto) && pruefung.desktop_aktion_erlaubt && entscheidung !== 'plattform' && (einrichtung || nurFreigabe)) {
    await getPool().query(
      `INSERT INTO desktop_cli_angebote(konto,projekt,hostname,cli,name,pruefung)
       VALUES($1,$2,$3,$4,$5,$6::jsonb)
       ON CONFLICT(konto,projekt,hostname,cli) WHERE verbraucht_am IS NULL
       DO UPDATE SET pruefung=EXCLUDED.pruefung`,
      [konto ?? praefKonto(),project,hostname,cli,name,JSON.stringify(pruefung)]);
  }
  return { pruefung, entscheidung, ...(konto ? {konto} : {}) };
}

export function desktopNichtBereit(d: DesktopVorbereitung): string | null {
  if (d.entscheidung === 'plattform') return 'desktop_plattform_gewaehlt';
  if (d.entscheidung === 'spaeter') return 'desktop_zurueckgestellt';
  if (!d.pruefung.desktop_aktion_erlaubt) return d.pruefung.desktop_grund ?? 'desktop_zustand_unbekannt';
  if (d.entscheidung === null || cliFehler(d.pruefung)) return 'desktop_nur_im_tray_einrichten';
  return null;
}

export async function desktopZurAusfuehrung(project: string, hostname: string, d: DesktopVorbereitung): Promise<DesktopVorbereitung> {
  const [pruefung,praef] = await Promise.all([desktopCliPruefen(project,hostname,d.pruefung.cli,d.konto),lesePraeferenz(project,hostname,d.konto)]);
  return { pruefung, entscheidung:praef?.entscheidung ?? null, konto:d.konto };
}

export async function desktopCliFuerProjekt(project: string, hostname: string, providers: readonly string[]): Promise<string[]> {
  if ((await lesePraeferenz(project,hostname))?.entscheidung !== 'lokal') return [];
  const bereit = await Promise.all(providers.map(async provider => {
    const cli = PROVIDER[provider];
    if (!cli) return null;
    const p = await desktopCliPruefen(project,hostname,cli).catch(() => null);
    return p && !cliFehler(p) ? provider : null;
  }));
  return bereit.filter((p): p is string => p !== null);
}

/** Gemeinsame Rechnerliste für die Desktop-Auswahl im eigenen Dialog und im bestehenden Startdialog. */
export async function leseDesktopStartRechner(project: string, modelle: readonly { provider: string }[]) {
  const konto = desktopKontoAusAufruf();
  const [hostZeilen, kontoRechner]: [{ rows: { hostname: string }[] }, string[]] = await Promise.all([
    getPool().query<{ hostname: string }>("SELECT DISTINCT hostname FROM projects WHERE name=$1 AND enabled AND path NOT LIKE '/virtual/%' ORDER BY hostname", [project]),
    (async () => konto && await desktopProjektImKonto(project,konto)
      ? (await listeDesktopKontoDaemons() as { desktop_konto: boolean; hostname: string }[]).filter(pc => pc.desktop_konto).map(pc => pc.hostname) : [])(),
  ]);
  const provider = [...new Set(modelle.map(m => m.provider).filter(p => Object.hasOwn(PROVIDER,p)))];
  const projektRechner = await Promise.all(hostZeilen.rows.map(async ({ hostname }) => {
    const ziel = await daemonProjektZiel(project, { hostname, heartbeatPruefen:true }).catch(() => null);
    return { hostname, provider:ziel ? await desktopCliFuerProjekt(project,hostname,provider) : [] };
  }));
  const rechnerFuer = (p: string) => [...new Set([
    ...projektRechner.filter(pc => pc.provider.includes(p)).map(pc => pc.hostname), ...kontoRechner,
  ])];
  const rechner = [...new Set([...projektRechner.filter(pc => pc.provider.length).map(pc => pc.hostname), ...kontoRechner])];
  return { rechner, kontoRechner, rechnerFuer };
}

export async function leseDesktopStartOptionen(project: string, akteur: W1bAkteur) {
  await pruefeProfilVerwalter(akteur,project);
  if (istVirtuellesProjekt(project)) throw new ProfilVerwaltungFehler('projekt_virtuell');
  const aktiv = await getPool().query('SELECT 1 FROM projects WHERE name=$1 AND enabled LIMIT 1',[project]);
  if (!aktiv.rows.length) throw new ProfilVerwaltungFehler('projekt_nicht_aktiv');
  const [{ AGENT_NAMENSREGEL }, registry] = await Promise.all([import('./agent-ausweis-dienst.js'), listModels()]);
  const { rechner, kontoRechner, rechnerFuer } = await leseDesktopStartRechner(project,registry);
  const modelle = registry.filter(m => Object.hasOwn(PROVIDER,m.provider)).map(m => ({
    id:m.alias, name:m.alias, effort_stufen:m.effortStufen ?? [], rechner:rechnerFuer(m.provider),
  }));
  const verfuegbar = modelle.some(m => m.rechner.length > 0);
  return {
    success:true, startart:'desktop_cli', namensregel:AGENT_NAMENSREGEL, modelle, rechner, konto_rechner:kontoRechner,
    verfuegbar, grund:verfuegbar ? null : modelle.length ? 'kein_pc_daemon' : 'desktop_cli_modell_fehlt',
  };
}

type TrayAngebot = { angebot_id:string; project:string; name:string; pruefung:DesktopPruefung };
type TrayHost = { accountId?:string | null; host:string; daemonId:string };

export async function leseDesktopCliAngebote(d: TrayHost) {
  const r = await getPool().query<TrayAngebot>(
    `SELECT a.id AS angebot_id,a.projekt AS project,a.name,a.pruefung FROM desktop_cli_angebote a
     WHERE a.konto=$1 AND a.hostname=$2 AND a.verbraucht_am IS NULL
       AND ((a.pruefung->>'desktop_ohne_projekt' = 'true' AND $3) OR EXISTS (SELECT 1 FROM projects p WHERE p.name=a.projekt AND p.hostname=a.hostname AND p.enabled AND p.path NOT LIKE '/virtual/%'))
     ORDER BY a.erstellt_am, a.id`, [d.accountId ?? 'legacy',d.host,!!d.accountId]);
  return r.rows.map(({pruefung,...a}) => ({
    ...a, desktop_ohne_projekt:pruefung.desktop_ohne_projekt === true, cli:pruefung.cli, version:pruefung.version, pfad:pruefung.pfad, shim:pruefung.shim,
    grund:pruefung.grund ?? 'projekt_freigabe_fehlt', methode:pruefung.methode,
  }));
}

/** Entscheidung, Audit und gegebenenfalls Installation werden atomar gespeichert. */
export async function entscheideDesktopCliAngebot(d: TrayHost, id: string, entscheidung: AngebotEntscheidung, kontext: boolean, grund: string) {
  const konto = d.accountId ?? 'legacy';
  const pool = getPool();
  const r = await pool.query<TrayAngebot>(
    `SELECT id AS angebot_id,projekt AS project,name,pruefung FROM desktop_cli_angebote
     WHERE id=$1 AND konto=$2 AND hostname=$3 AND verbraucht_am IS NULL`,[id,konto,d.host]);
  const angebot = r.rows[0];
  if (!angebot) return { success:false, error:'desktop_angebot_unbekannt' };
  const installieren = entscheidung === 'lokal' && mussEinrichten(angebot.pruefung) && angebot.pruefung.installation_anbietbar;
  const zuordnung = await pool.query<{path:string}>(
    "SELECT path FROM projects WHERE name=$1 AND hostname=$2 AND enabled AND path NOT LIKE '/virtual/%' LIMIT 1",[angebot.project,d.host]);
  const pfad = zuordnung.rows[0]?.path;
  const ohneProjekt = angebot.pruefung.desktop_ohne_projekt === true && !!d.accountId;
  if (!pfad && !ohneProjekt) return { success:false, error:'projekt_nicht_auf_diesem_host' };
  if (installieren && ohneProjekt && d.accountId && !await desktopKontoAbrufFrisch(d.accountId,d.host)) {
    return { success:false, error:'kein_pc_daemon' };
  }
  const ergebnis = await pool.query<{ job_id:string | null }>(
    `WITH wahl AS (
       UPDATE desktop_cli_angebote SET verbraucht_am=NOW(), entscheidung=$4, grund=$5, kontext_aktiv=$6
        WHERE id=$1 AND konto=$2 AND hostname=$3 AND verbraucht_am IS NULL AND pruefung=$8::jsonb
       RETURNING projekt,konto,hostname,name
     ), praef AS (
       INSERT INTO desktop_cli_praeferenzen(konto,projekt,hostname,entscheidung)
        SELECT konto,projekt,hostname,$4 FROM wahl WHERE $4<>'verwerfen'
       ON CONFLICT(konto,projekt,hostname) DO UPDATE SET entscheidung=EXCLUDED.entscheidung,geaendert_am=NOW()
     ), kontext AS (
       INSERT INTO desktop_cli_kontext(identity_id,aktiv)
        SELECT i.id,$6 FROM wahl w JOIN agent_identitaeten i ON i.project=w.projekt AND i.agent_id=w.name
         AND COALESCE(i.account_id::text,'legacy')=w.konto
         WHERE i.start_ort='daemon' AND i.start_ziel=w.hostname AND i.status='aktiv' AND $4='lokal'
       ON CONFLICT(identity_id) DO UPDATE SET aktiv=EXCLUDED.aktiv,
         seit=CASE WHEN desktop_cli_kontext.aktiv=EXCLUDED.aktiv THEN desktop_cli_kontext.seit ELSE NOW() END
     ), job AS (
       INSERT INTO specialist_jobs(project,action,args,desktop_konto_id)
        SELECT projekt,'desktop_cli_installieren',$7::jsonb,$9 FROM wahl WHERE $7::jsonb IS NOT NULL
       RETURNING id
     ) SELECT (SELECT id FROM job) AS job_id FROM wahl`,
    [id,konto,d.host,entscheidung,grund,kontext,installieren ? JSON.stringify({
      angebot_id:id, project:angebot.project, cli:angebot.pruefung.cli, target_hostname:d.host,
      ...(ohneProjekt ? {desktop_ohne_projekt:true} : {project_path:pfad}),
    }) : null,JSON.stringify(angebot.pruefung),ohneProjekt ? d.accountId : null]);
  if (!ergebnis.rows[0]) return { success:false, error:'desktop_angebot_unbekannt' };
  const {job_id} = ergebnis.rows[0];
  return {success:true,entscheidung,kontext_aktiv:kontext,...(job_id ? {job_id} : {})};
}

export async function initialisiereDesktopKontext(project: string, hostname: string, name: string, identityId: string, konto?: string): Promise<void> {
  await getPool().query(
    `INSERT INTO desktop_cli_kontext(identity_id,aktiv)
       SELECT $4,COALESCE((SELECT kontext_aktiv FROM desktop_cli_angebote WHERE konto=$1 AND projekt=$2 AND hostname=$3
         AND name=$5 AND entscheidung='lokal' ORDER BY verbraucht_am DESC LIMIT 1),FALSE)
     ON CONFLICT(identity_id) DO NOTHING`,[konto ?? praefKonto(),project,hostname,identityId,name]);
}

export async function schreibeDesktopKontext(identityId: string, aktiv: boolean): Promise<void> {
  await getPool().query(
    `INSERT INTO desktop_cli_kontext(identity_id,aktiv) VALUES($1,$2)
     ON CONFLICT(identity_id) DO UPDATE SET aktiv=EXCLUDED.aktiv,
       seit=CASE WHEN desktop_cli_kontext.aktiv=EXCLUDED.aktiv THEN desktop_cli_kontext.seit ELSE NOW() END`,[identityId,aktiv]);
}

/** Erlaubnis zum CLI-Transfer. Nicht durch Desktop-Start verwaltete Kennungen folgen dem bestehenden Tray-Schalter. */
export async function leseDesktopKontext(identityId: string): Promise<{ aktiv: boolean; seit: string | null; verwaltet: boolean }> {
  try {
    const r = await getPool().query<{aktiv:boolean;seit:Date}>('SELECT aktiv,seit FROM desktop_cli_kontext WHERE identity_id=$1',[identityId]);
    const d = r.rows[0];
    return d ? { aktiv:d.aktiv,seit:d.seit.toISOString(),verwaltet:true } : { aktiv:true,seit:null,verwaltet:false };
  } catch (e) {
    if ((e as {code?:string}).code === '42P01') return { aktiv:true,seit:null,verwaltet:false };
    return { aktiv:false,seit:null,verwaltet:true };
  }
}

export function zeitSeitKontextfreigabe(zeit: unknown, seit: string | null): boolean {
  return seit === null || (typeof zeit === 'string' && Date.parse(zeit) >= Date.parse(seit));
}

export async function setzeDesktopKontext(project: string, identityId: string, aktiv: boolean, akteur: W1bAkteur): Promise<void> {
  if (akteur.art !== 'user') throw new ProfilVerwaltungFehler('desktop_entscheidung_user');
  await pruefeProfilVerwalter(akteur,project);
  const konto = aktuellerAccountZugang()?.accountId ?? null;
  const r = await getPool().query("SELECT 1 FROM agent_identitaeten WHERE project=$1 AND id=$2 AND status='aktiv' AND ($3::uuid IS NULL OR account_id=$3)",
    [project,identityId,konto]);
  if (!r.rows[0]) throw new ProfilVerwaltungFehler('identitaet_unbekannt');
  await schreibeDesktopKontext(identityId,aktiv);
}
