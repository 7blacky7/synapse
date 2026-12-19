import { getPool } from '../db/client.js';
import { aktuellerAccountZugang } from './auth-account.js';
import type { W1bAkteur } from './agent-profil-vertrag.js';
import { ProfilVerwaltungFehler, pruefeProfilVerwalter } from './agent-profil-verwalter.js';
import { desktopKontoAusAufruf, desktopProjektImKonto, listeDesktopKontoDaemons } from './desktop-konto.js';
import { daemonProjektZiel } from './daemon-zielhost.js';
import { listModels } from './model-registry.js';
import { istVirtuellesProjekt } from './virtuelle-projekte.js';
import { enqueueDesktopKontoJob, enqueueSpecialistJob, waitForSpecialistJob } from './specialist-queue.js';

export const DESKTOP_ENTSCHEIDUNGEN = ['lokal','plattform','spaeter'] as const;
type Entscheidung = typeof DESKTOP_ENTSCHEIDUNGEN[number];
export const DESKTOP_ANGEBOT_ENTSCHEIDUNGEN = [...DESKTOP_ENTSCHEIDUNGEN, 'verwerfen'] as const;
type AngebotEntscheidung = typeof DESKTOP_ANGEBOT_ENTSCHEIDUNGEN[number];
type Cli = 'claude' | 'codex' | 'agy';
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
  angebotId?: string;
  konto?: string;
}

const PROVIDER: Readonly<Partial<Record<string, Cli>>> = { anthropic:'claude', openai:'codex', antigravity:'agy' };
const text = (v: unknown): string | null => typeof v === 'string' ? v.slice(0,1000) : null;

function praefKonto(): string { return aktuellerAccountZugang()?.accountId ?? 'legacy'; }

async function desktopCliPruefen(project: string, hostname: string, cli: Cli, konto?: string): Promise<DesktopPruefung> {
  // Gespeicherte Startvorschauen können noch eine entfernte CLI enthalten.
  if (!Object.values(PROVIDER).includes(cli)) throw new ProfilVerwaltungFehler('desktop_cli_unbekannt');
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

function desktopAngebotMoeglich(p: DesktopPruefung, entscheidung: Entscheidung | null): boolean {
  return p.desktop_aktion_erlaubt && entscheidung !== 'plattform' && mussEinrichten(p) && p.installation_anbietbar;
}

/** Alte Einrichtungsangebote schließen, ohne eine Tray-Freigabe zu speichern. */
async function schliesseUeberholtesDesktopAngebot(konto: string, project: string, hostname: string, cli: Cli) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // Wie der Tray-POST sperren. Erst danach den aktuellen Stand seiner Installationsjobs lesen.
    const { rows } = await client.query<{id:string}>(
      `SELECT id FROM desktop_cli_angebote WHERE konto=$1 AND projekt=$2 AND hostname=$3 AND cli=$4
         AND verbraucht_am IS NULL FOR UPDATE`, [konto,project,hostname,cli]);
    if (rows[0]) {
      await client.query(
        `UPDATE desktop_cli_angebote a SET verbraucht_am=NOW(), entscheidung='verwerfen', grund='desktop_cli_bereits_startbereit'
         WHERE a.id=$1 AND NOT EXISTS (
           SELECT 1 FROM specialist_jobs j WHERE j.action='desktop_cli_installieren'
             AND j.args->>'angebot_id'=a.id::text AND j.args->>'desktop_angebot_bis_abschluss'='true'
             AND j.status IN ('pending','running')
         )`, [rows[0].id]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function desktopVorbereiten(project: string, hostname: string, provider: string, name: string, r: Roh, trayAngebot: boolean, konto?: string): Promise<DesktopVorbereitung> {
  const cli = Object.hasOwn(PROVIDER,provider) ? PROVIDER[provider] : undefined;
  if (!cli) throw new ProfilVerwaltungFehler('desktop_cli_unbekannt');
  if (r.desktop_entscheidung !== undefined || r.desktop_installieren !== undefined || r.desktop_kontext !== undefined)
    throw new ProfilVerwaltungFehler('desktop_nur_im_tray_einrichten');
  const [pruefung, praef] = await Promise.all([desktopCliPruefen(project,hostname,cli,konto),lesePraeferenz(project,hostname,konto)]);
  const entscheidung = praef?.entscheidung ?? null;
  let angebotId: string | undefined;
  if (!cliFehler(pruefung)) {
    await schliesseUeberholtesDesktopAngebot(konto ?? praefKonto(),project,hostname,cli);
  } else if ((trayAngebot || !!konto) && desktopAngebotMoeglich(pruefung,entscheidung)) {
    const ergebnis = await getPool().query<{id:string}>(
      `INSERT INTO desktop_cli_angebote(konto,projekt,hostname,cli,name,pruefung)
       VALUES($1,$2,$3,$4,$5,$6::jsonb)
       ON CONFLICT(konto,projekt,hostname,cli) WHERE verbraucht_am IS NULL
       DO UPDATE SET pruefung=EXCLUDED.pruefung RETURNING id`,
      [konto ?? praefKonto(),project,hostname,cli,name,JSON.stringify(pruefung)]);
    angebotId = ergebnis.rows[0]?.id;
  }
  return { pruefung, entscheidung, angebotId, ...(konto ? {konto} : {}) };
}

export function desktopNichtBereit(d: DesktopVorbereitung): string | null {
  if (d.entscheidung === 'plattform') return 'desktop_plattform_gewaehlt';
  const cliGrund = cliFehler(d.pruefung);
  if (d.pruefung.vorhanden === null) return cliGrund ?? 'cli_pruefung_nicht_verfuegbar';
  if (!d.pruefung.desktop_aktion_erlaubt) return d.pruefung.desktop_grund ?? 'desktop_zustand_unbekannt';
  if (cliGrund && d.angebotId) return 'desktop_nur_im_tray_einrichten';
  if (d.entscheidung === 'spaeter') return 'desktop_spaeter_gewaehlt';
  if (cliGrund && !mussEinrichten(d.pruefung)) return cliGrund;
  if (cliGrund && !d.pruefung.installation_anbietbar) return 'desktop_cli_einrichtung_unverfuegbar';
  return cliGrund ? 'desktop_angebot_fehlt' : null;
}

export async function desktopZurAusfuehrung(project: string, hostname: string, d: DesktopVorbereitung): Promise<DesktopVorbereitung> {
  const [pruefung,praef] = await Promise.all([desktopCliPruefen(project,hostname,d.pruefung.cli,d.konto),lesePraeferenz(project,hostname,d.konto)]);
  const entscheidung = praef?.entscheidung ?? null;
  let angebotId: string | undefined;
  if (!cliFehler(pruefung)) {
    await schliesseUeberholtesDesktopAngebot(d.konto ?? praefKonto(),project,hostname,pruefung.cli);
  } else if (desktopAngebotMoeglich(pruefung,entscheidung)) {
    const r = await getPool().query<{id:string}>(
      `SELECT id FROM desktop_cli_angebote WHERE konto=$1 AND projekt=$2 AND hostname=$3 AND cli=$4
        AND verbraucht_am IS NULL AND ($5::uuid IS NULL OR id=$5)`,
      [d.konto ?? praefKonto(),project,hostname,pruefung.cli,d.angebotId ?? null]);
    angebotId = r.rows[0]?.id;
  }
  return { pruefung, entscheidung, angebotId, konto:d.konto };
}

export async function desktopCliFuerProjekt(project: string, hostname: string, providers: readonly string[]): Promise<string[]> {
  if ((await lesePraeferenz(project,hostname))?.entscheidung !== 'lokal') return [];
  const bereit = await Promise.all(providers.map(async provider => {
    const cli = Object.hasOwn(PROVIDER,provider) ? PROVIDER[provider] : undefined;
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
  const rechnerFuer = (p: string) => !Object.hasOwn(PROVIDER,p) ? [] : [...new Set([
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

type TrayAngebot = { angebot_id:string; project:string; name:string; pruefung:DesktopPruefung; installations_job_id?:string | null };
type TrayHost = { accountId?:string | null; host:string; daemonId:string };

export async function leseDesktopCliAngebote(d: TrayHost) {
  const r = await getPool().query<TrayAngebot>(
    `SELECT a.id AS angebot_id,a.projekt AS project,a.name,a.pruefung, (
       SELECT j.id FROM specialist_jobs j
       WHERE j.action='desktop_cli_installieren' AND j.args->>'angebot_id'=a.id::text
         AND j.args->>'desktop_angebot_bis_abschluss'='true' AND j.status IN ('pending','running')
       ORDER BY j.created_at DESC LIMIT 1
     ) AS installations_job_id FROM desktop_cli_angebote a
     WHERE a.konto=$1 AND a.hostname=$2 AND a.verbraucht_am IS NULL AND a.cli<>'gemini'
       AND ((a.pruefung->>'desktop_ohne_projekt' = 'true' AND $3) OR EXISTS (SELECT 1 FROM projects p WHERE p.name=a.projekt AND p.hostname=a.hostname AND p.enabled AND p.path NOT LIKE '/virtual/%'))
     ORDER BY a.erstellt_am, a.id`, [d.accountId ?? 'legacy',d.host,!!d.accountId]);
  return r.rows.map(({pruefung,installations_job_id,...a}: TrayAngebot) => ({
    ...a, installation_ausstehend:!!installations_job_id, ...(installations_job_id ? {installations_job_id} : {}),
    desktop_ohne_projekt:pruefung.desktop_ohne_projekt === true, cli:pruefung.cli, version:pruefung.version, pfad:pruefung.pfad, shim:pruefung.shim,
    grund:pruefung.grund ?? 'projekt_freigabe_fehlt', methode:pruefung.methode,
  }));
}

/** Sperrt das Angebot, damit wiederholte Tray-POSTs denselben Installationsauftrag finden. */
export async function entscheideDesktopCliAngebot(d: TrayHost, id: string, entscheidung: AngebotEntscheidung, kontext: boolean, grund: string) {
  const konto = d.accountId ?? 'legacy';
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const ergebnis = await (async () => {
      const r = await client.query<TrayAngebot>(
        `SELECT id AS angebot_id,projekt AS project,name,pruefung FROM desktop_cli_angebote
         WHERE id=$1 AND konto=$2 AND hostname=$3 AND verbraucht_am IS NULL AND cli<>'gemini' FOR UPDATE`, [id,konto,d.host]);
      const angebot = r.rows[0];
      if (!angebot) return { success:false, error:'desktop_angebot_unbekannt' };
      const auftraege = await client.query<{id:string}>(
        `SELECT id FROM specialist_jobs WHERE action='desktop_cli_installieren'
         AND args->>'angebot_id'=$1 AND args->>'desktop_angebot_bis_abschluss'='true'
         AND status IN ('pending','running') ORDER BY created_at DESC LIMIT 1`, [id]);
      const offenerAuftrag = auftraege.rows[0];
      if (offenerAuftrag) return entscheidung === 'lokal'
        ? { success:true, entscheidung, job_id:offenerAuftrag.id, installation_ausstehend:true }
        : { success:false, error:'desktop_einrichtung_ausstehend' };

      const ohneProjekt = angebot.pruefung.desktop_ohne_projekt === true && !!d.accountId;
      const pfad = ohneProjekt ? null : (await client.query<{path:string}>(
        "SELECT path FROM projects WHERE name=$1 AND hostname=$2 AND enabled AND path NOT LIKE '/virtual/%' LIMIT 1",
        [angebot.project,d.host])).rows[0]?.path;
      if (!pfad && !ohneProjekt) return { success:false, error:'projekt_nicht_auf_diesem_host' };

      const installieren = entscheidung === 'lokal' && mussEinrichten(angebot.pruefung);
      if (installieren) {
        if (!angebot.pruefung.installation_anbietbar) return { success:false, error:'desktop_cli_einrichtung_unverfuegbar' };
        const { rows } = await client.query<{id:string}>(
          `WITH einwilligung AS (
             UPDATE desktop_cli_angebote SET grund=$2, kontext_aktiv=$3 WHERE id=$1 RETURNING projekt
           )
           INSERT INTO specialist_jobs(project,action,args,desktop_konto_id)
            SELECT projekt,'desktop_cli_installieren',$4::jsonb,$5 FROM einwilligung RETURNING id`,
          [id,grund,kontext,JSON.stringify({
            angebot_id:id, desktop_angebot_bis_abschluss:true, project:angebot.project, cli:angebot.pruefung.cli, target_hostname:d.host,
            ...(ohneProjekt ? {desktop_ohne_projekt:true} : {project_path:pfad}),
          }),ohneProjekt ? d.accountId : null]);
        return { success:true, entscheidung, kontext_aktiv:kontext, job_id:rows[0].id, installation_ausstehend:true };
      }

      await client.query(
        `WITH wahl AS (
           UPDATE desktop_cli_angebote SET verbraucht_am=NOW(), entscheidung=$2, grund=$3, kontext_aktiv=$4
            WHERE id=$1 RETURNING projekt,konto,hostname,name
         ), praef AS (
           INSERT INTO desktop_cli_praeferenzen(konto,projekt,hostname,entscheidung)
            SELECT konto,projekt,hostname,$2 FROM wahl WHERE $2<>'verwerfen'
           ON CONFLICT(konto,projekt,hostname) DO UPDATE SET entscheidung=EXCLUDED.entscheidung,geaendert_am=NOW()
         )
         INSERT INTO desktop_cli_kontext(identity_id,aktiv)
          SELECT i.id,$4 FROM wahl w JOIN agent_identitaeten i ON i.project=w.projekt AND i.agent_id=w.name
           AND COALESCE(i.account_id::text,'legacy')=w.konto
           WHERE i.start_ort='daemon' AND i.start_ziel=w.hostname AND i.status='aktiv' AND $2='lokal'
         ON CONFLICT(identity_id) DO UPDATE SET aktiv=EXCLUDED.aktiv,
           seit=CASE WHEN desktop_cli_kontext.aktiv=EXCLUDED.aktiv THEN desktop_cli_kontext.seit ELSE NOW() END`,
        [id,entscheidung,grund,kontext]);
      return { success:true, entscheidung, kontext_aktiv:kontext };
    })();
    await client.query('COMMIT');
    return ergebnis;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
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
