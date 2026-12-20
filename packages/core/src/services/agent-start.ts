import { randomUUID } from 'node:crypto';
import { getPool } from '../db/client.js';
import { aktuellerAccountZugang } from './auth-account.js';
import { desktopVorbereiten, desktopNichtBereit, desktopZurAusfuehrung, initialisiereDesktopKontext, leseDesktopKontext, type DesktopVorbereitung } from './desktop-start-vorbereitung.js';
import { aktuellerW1bAkteur, pflichtText, ProfilVerwaltungFehler, profilTransaktion, pruefeProfilVerwalter } from './agent-profil-verwalter.js';
import type { W1bAkteur } from './agent-profil-vertrag.js';
import { agentVorbereiten, AGENT_NAMENSREGEL } from './agent-ausweis-dienst.js';
import { runtimeFuerModell, spawneImContainer } from './agent-container.js';
import { apiProviderFuerModell, spawneAlsApiLauf } from './api-agent-einstieg.js';
import { pruefeOllamaModell } from './modell-endpunkt-zugriff.js';
import { EndpunktFehler } from './modell-endpunkte.js';
import { daemonDesktopZiel } from './daemon-zielhost.js';
import { AGY_MODELL_SCHLUESSEL } from './anbindung-freigaben.js';
import { getModel } from './model-registry.js';
import { personaBeimErstellen, pruefePersonaOption, type PersonaOption } from './persona-generator.js';
import { normalisiereSpawnEintrag, pruefeSpawnEffort, SPAWN_BATCH_MAX, type SpawnArgs } from './specialist-spawn-args.js';
import { enqueueDesktopKontoJob, enqueueSpecialistJob, waitForSpecialistJob, type SpecialistZielRuntime } from './specialist-queue.js';

import { bereitePurgeVor, fuehreBestaetigtenPurgeAus, protokollierePurge, pruefePurgeSchalter, PURGE_DATEN, PURGE_HINWEIS, type PurgeZiel } from './specialist-purge.js';
import { schwaerzeToolLogText } from './tool-args-schwaerzen.js';

export const AGENT_STARTARTEN = ['desktop_cli','container_cli','api_agent'] as const;
type Startart = typeof AGENT_STARTARTEN[number];
type Roh = Record<string, unknown>;
type PersonaWunsch = PersonaOption & { user_auftrag?: string };
type Start = { startart: Startart; ziel: string; args: SpawnArgs; persona?: PersonaWunsch; persona_name?: string; desktop?: DesktopVorbereitung };
type Bestaetigung = { projekt: string; agents: Array<Start | PurgeZiel>; bestaetigt_am: Date };
type Kontext = { akteur?: W1bAkteur; userSitzung?: string; keepAliveStandard?: boolean; nurDesktop?: boolean; purgeName?: string };

const FALL_SKILL = 'fall-agent-start-startart';
const HINWEIS = 'Kläre beim User, ob die CLI auf seinem PC oder ein Agent im Projekt (Container oder API, Web-UI) gemeint ist. Persona ist optional.';
const KURZ_FELDER = new Set(['action','id','grund','project','agent_id','token','agent_kennung']);

const felder = {
  startart: { type: 'string', enum: [...AGENT_STARTARTEN] },
  persona_name: { type: 'string', description: 'Vorhandene Persona-Vorlage im Projekt oder global.' },
  persona: { type: 'object', additionalProperties: false, required: ['beschreibung'], properties: {
    beschreibung: { type: 'string' }, aufgabe: { type: 'string' }, user_auftrag: { type: 'string' },
    kostentraeger_identity_id: { type: 'string' },
  } },
};

export const AGENT_START_PROPERTIES = {
  ...felder,
  id: { type: 'string', description: 'Bestätigungs-ID für bestaetigen.' },
  grund: { type: 'string', description: 'Begründung zur Bestätigung, mindestens 10 Zeichen.' },
  agents: { type: 'array', minItems: 1, maxItems: SPAWN_BATCH_MAX, items: {
    type: 'object', required: ['startart','name','model','expertise','task'],
    properties: { ...felder, name: { type: 'string' }, model: { type: 'string' },
      expertise: { type: 'string' }, task: { type: 'string' }, hostname: { type: 'string' },
      channel: { type: 'string' }, cwd: { type: 'string' }, effort: { type: 'string' },
      keep_alive: { type: 'boolean' }, allowed_tools: { type: 'array', items: { type: 'string' } },
      heartbeat_enabled: { type: 'boolean' }, heartbeat_interval_ms: { type: ['number', 'null'] },
    },
  } },
};
export const istAgentStartAktion = (aktion: unknown): boolean =>
  aktion === 'spawn' || aktion === 'spawn_batch' || aktion === 'bestaetigen' || aktion === 'purge';

function fehler(code: string): never { throw new ProfilVerwaltungFehler(code); }

function objekt(v: unknown): Roh {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fehler('agent_ungueltig');
  return v as Roh;
}

function aufrufer(akteur: W1bAkteur, userSitzung: string | undefined): string {
  const konto = aktuellerAccountZugang()?.accountId ?? '';
  if (akteur.art === 'identitaet' && akteur.principal.lauf_id) {
    return JSON.stringify([konto, akteur.principal.identity_id, akteur.principal.lauf_id]);
  }
  if (akteur.art === 'user' && (userSitzung || konto)) return JSON.stringify([konto, userSitzung ?? 'user']);
  return fehler('start_aufrufer_nicht_authentifiziert');
}

async function lesePersona(r: Roh, project: string, akteur: W1bAkteur): Promise<{ persona?: PersonaWunsch; persona_name?: string }> {
  if (r.persona === undefined && r.persona_name === undefined) return {};
  if (r.persona !== undefined && r.persona_name !== undefined) fehler('persona_option_ungueltig');
  if (r.persona_name !== undefined) {
    const name = pflichtText(r.persona_name,'persona_name_ungueltig',1,128);
    const v = await getPool().query<{ id: string; aktuelle_version: number }>(
      `SELECT id, aktuelle_version FROM agent_persona_vorlagen
       WHERE name=$1 AND (project=$2 OR scope='global') ORDER BY (scope='global') LIMIT 1`, [name,project]);
    if (!v.rows[0]) fehler('vorlage_unbekannt');
    return { persona: { vorlage_id: v.rows[0].id, version: Number(v.rows[0].aktuelle_version) }, persona_name: name };
  }
  const p = objekt(r.persona);
  const persona = { beschreibung: pflichtText(p.beschreibung,'beschreibung_fehlt',5,4000),
    aufgabe: typeof p.aufgabe === 'string' ? p.aufgabe : undefined,
    kostentraeger_identity_id: typeof p.kostentraeger_identity_id === 'string' ? p.kostentraeger_identity_id : undefined,
    user_auftrag: typeof p.user_auftrag === 'string' ? p.user_auftrag : undefined };
  await pruefePersonaOption(persona, project, akteur, persona.user_auftrag);
  return { persona };
}

async function ermittleZiel(startart: Startart, model: string, project: string, hostname?: unknown): Promise<{ ziel: string; pfad: string; konto?: string; kontoTray?: boolean }> {
  if (startart === 'api_agent') {
    const provider = await apiProviderFuerModell(model);
    if (!provider) fehler('api_modell_erforderlich');
    if (provider === 'ollama-api') await pruefeOllamaModell(model, project).catch((err: unknown) => {
      if (err instanceof EndpunktFehler) throw new ProfilVerwaltungFehler(err.code, err.details);
      throw err;
    });
    return { ziel: provider, pfad: '/projects/' + project };
  }
  if (await apiProviderFuerModell(model)) fehler('cli_modell_erforderlich');
  if (startart === 'desktop_cli') {
    if (typeof hostname !== 'string' || !hostname.trim()) fehler('hostname_fehlt');
    const ziel = await daemonDesktopZiel(project,hostname);
    if (!ziel) fehler('kein_pc_daemon');
    return { ziel: ziel.hostname, pfad: ziel.path ?? '/virtual/desktop-konto', konto:'konto' in ziel ? ziel.konto : undefined, kontoTray:'kontoTray' in ziel };
  }
  const runtime = await runtimeFuerModell(model, project);
  if (!runtime) fehler('runtime_unbekannt');
  return { ziel: runtime, pfad: '/projects/' + project };
}

async function vorbereiten(r: Roh, project: string, akteur: W1bAkteur, keepAliveStandard: boolean): Promise<Start> {
  const art = r.startart as Startart;
  if (!AGENT_STARTARTEN.includes(art)) fehler('startart_erforderlich');
  if (r.ort !== undefined || r.target_runtime !== undefined || r.target_hostname !== undefined
    || (art !== 'desktop_cli' && (r.hostname !== undefined || r.cwd !== undefined))) fehler('startart_ziel_widerspruch');
  const model = pflichtText(r.model,'modell_fehlt',1,256);
  const registriert = await getModel(model);
  const alias = registriert?.alias;
  if (!alias && !AGY_MODELL_SCHLUESSEL.test(model)) fehler('modell_unbekannt');
  const { ziel, pfad, konto, kontoTray } = await ermittleZiel(art, alias ?? model, project, r.hostname);
  if (konto && r.cwd !== undefined) fehler('desktop_start_cwd_ohne_projekt');
  const eintrag = normalisiereSpawnEintrag({ ...r, model: alias ?? model }, { project, projectPath: pfad, keepAliveStandard });
  if (!eintrag.ok) throw new ProfilVerwaltungFehler('invalid_spawn_args',{ grund: eintrag.fehler });
  const a = eintrag.args;
  if (a.name.length > AGENT_NAMENSREGEL.max_laenge || a.name.toLowerCase() === 'user' || /[#/\\\x00-\x1f]/.test(a.name))
    fehler('name_ungueltig');
  if (art === 'api_agent' && a.effort !== undefined) fehler('api_effort_nicht_unterstuetzt');
  if (art !== 'api_agent') {
    a.effort ??= registriert?.defaultEffort ?? undefined;
    await pruefeSpawnEffort(a.model,a.effort);
  }
  await vorhandeneIdentitaet(project,a.name);
  const desktop = art === 'desktop_cli' ? await desktopVorbereiten(project,ziel,registriert?.provider ?? '',a.name,r,akteur.art === 'identitaet' || kontoTray === true,konto) : undefined;
  return { startart: art, ziel, args: a, ...await lesePersona(r, project, akteur), ...(desktop ? { desktop } : {}) };
}

function zusammenfassung(s: Start): Roh {
  return { name:s.args.name, startart:s.startart, ort:s.startart === 'api_agent' ? 'synapse-api' : s.ziel,
    ...(s.startart === 'api_agent' ? { anbieter:s.ziel } : {}), model:s.args.model, effort:s.args.effort ?? null,
    kennung:s.args.name, persona:s.persona_name ?? (s.persona ? 'generieren' : null),
    ...(s.desktop ? { desktop_grund:desktopNichtBereit(s.desktop), desktop_ohne_projekt:!!s.desktop.konto,
      desktop_angebot_id:s.desktop.angebotId ?? null, desktop_cli:s.desktop.pruefung.cli,
      desktop_cli_grund:s.desktop.pruefung.grund, desktop_installation_anbietbar:s.desktop.pruefung.installation_anbietbar } : {}) };
}

async function vorhandeneIdentitaet(project: string, name: string): Promise<string | undefined> {
  const r = await getPool().query<{id:string;status:string;account_id:string|null}>(
    'SELECT id,status,account_id FROM agent_identitaeten WHERE project=$1 AND agent_id=$2',[project,name]);
  const i = r.rows[0];
  const konto = aktuellerAccountZugang()?.accountId;
  if (konto && i && i.account_id !== konto) fehler('recht_fehlt');
  if (i && i.status !== 'aktiv') fehler('identitaet_nicht_aktiv');
  return i?.id;
}

async function starte(s: Start, akteur: W1bAkteur, grund: string): Promise<Roh> {
  const { project } = s.args;
  const neu = await ermittleZiel(s.startart,s.args.model,project,s.startart === 'desktop_cli' ? s.ziel : undefined);
  if (neu.ziel !== s.ziel || neu.pfad !== s.args.project_path || neu.konto !== s.desktop?.konto) fehler('startziel_geaendert');
  const desktop = s.desktop ? await desktopZurAusfuehrung(project,s.ziel,s.desktop) : null;
  if (desktop) s.desktop = desktop;
  const blockiert = desktop && desktopNichtBereit(desktop);
  if (blockiert) return { success:false, error:blockiert,
    status:blockiert === 'desktop_nur_im_tray_einrichten' ? 'zurueckgestellt'
      : ['desktop_plattform_gewaehlt','desktop_spaeter_gewaehlt'].includes(blockiert) ? 'abgelehnt' : 'fehlgeschlagen',
    kontext_gesichert:false };
  if (s.startart === 'desktop_cli' && !desktop) fehler('desktop_vorschau_veraltet');
  let id = await vorhandeneIdentitaet(project,s.args.name);
  if (!id && (s.startart === 'desktop_cli' || s.persona)) {
    const rolle = s.startart === 'container_cli' ? 'spezialist' : 'subagent';
    const a = await agentVorbereiten({ project, name:s.args.name, rolle, modell:s.args.model, startart:'spezialist', grund }, akteur);
    id = a.identity_id;
  }
  if (desktop && id) await initialisiereDesktopKontext(project,s.ziel,s.args.name,id,desktop.konto);
  if (s.persona && id) {
    const auftrag = s.persona.user_auftrag ?? grund;
    await pruefePersonaOption(s.persona, project, akteur, auftrag);
    const p = await personaBeimErstellen({ ...s.persona, project, identity_id:id },akteur,auftrag);
    if (p.an !== true) return { success:false, error:'persona_start_fehlgeschlagen', persona:p };
  }
  if (s.startart === 'api_agent') return await spawneAlsApiLauf(s.args,akteur,s.ziel)
    ?? { success:false, error:'api_start_nicht_verfuegbar' };
  if (s.startart === 'container_cli') return spawneImContainer(s.args,akteur,s.ziel as SpecialistZielRuntime);
  const cliModell = await getModel(s.args.model);
  const startActorIdentityId = akteur.art === 'identitaet' ? akteur.principal.identity_id : null;
  const args = { ...s.args, identity_id:id, startart:s.startart, start_akteur_belegt:true,
    desktop_launcher:'native-v1', desktop_cli:desktop?.pruefung.cli, desktop_model:cliModell?.fullId ?? s.args.model };
  const job = desktop?.konto ? await enqueueDesktopKontoJob({project,action:'spawn',host:s.ziel,accountId:desktop.konto,
    identityId:id,startActorIdentityId,args:{...args,project_path:undefined,cwd:undefined}})
    : await enqueueSpecialistJob({project,action:'spawn',hostname:s.ziel,args,startActorIdentityId});
  const r = await waitForSpecialistJob(job.id, desktop?.pruefung.cli === 'agy' ? 120_000 : 60_000);
  if (r.status === 'done') {
    return { ...r.result, success:r.result?.success === true, job_id:job.id, identity_id:id, kontext_gesichert:id ? (await leseDesktopKontext(id)).aktiv : false };
  }
  const schritt = typeof r.result?.naechster_schritt === 'string' ? r.result.naechster_schritt : undefined;
  const message = schritt && typeof r.message === 'string' ? r.message : desktop?.pruefung.cli === 'agy' && r.error?.startsWith('desktop_agy_') &&
    typeof r.result?.message === 'string' ? r.result.message : undefined;
  return { success:false, error:r.error ?? 'desktop_start_unbestaetigt', job_id:job.id, status:r.status,
    ...(message ? { message } : {}), ...(schritt ? { naechster_schritt: schritt } : {}) };
}

function fachfehler(error: unknown): Roh {
  const e = error as { code?: string; message?: string; details?: unknown };
  return { success:false, error:e.code ?? 'agent_start_fehler',
    ...(e.details ? { details:e.details } : {}), ...(e.message ? { message:e.message.slice(0,250) } : {}) };
}

export async function fuehreAgentenStartAus(e: Roh, kontext: Kontext = {}): Promise<Roh> {
  try {
    const akteur = kontext.akteur ?? aktuellerW1bAkteur();
    if (!akteur) fehler('recht_fehlt');
    const wer = aufrufer(akteur,kontext.userSitzung);
    const db = getPool();
    if (e.action === 'bestaetigen') {
      if (Object.keys(e).some(k => !KURZ_FELDER.has(k))) fehler('bestaetigung_enthaelt_startdaten');
      const id = pflichtText(e.id,'bestaetigung_id_fehlt',36,36);
      if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) fehler('bestaetigung_ungueltig');
      const grund = pflichtText(e.grund,'grund_ungueltig',10,1000);
      const project = typeof e.project === 'string' ? e.project : null;
      const offen = await db.query<Pick<Bestaetigung,'projekt' | 'agents'>>(
        `SELECT projekt,agents FROM agenten_start_bestaetigungen
          WHERE id=$1 AND aufrufer=$2 AND ($3::text IS NULL OR projekt=$3) AND bestaetigt_am IS NULL AND gueltig_bis>NOW() AND agents IS NOT NULL
            AND (NOT $4 OR (jsonb_array_length(agents)>0 AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(agents) s WHERE s->>'startart' IS DISTINCT FROM 'desktop_cli'
            )))`, [id,wer,project,kontext.nurDesktop === true]);
      if (!offen.rows[0]) fehler('bestaetigung_unbekannt_oder_abgelaufen');
      const vorschau = offen.rows[0];
      const ziele = vorschau.agents.filter((s): s is PurgeZiel => s.startart === 'purge');
      const purge = ziele.length > 0;
      if (kontext.purgeName !== undefined && (!purge || ziele.length !== 1 || ziele[0].anfrage_name !== kontext.purgeName)) {
        fehler('bestaetigung_unbekannt_oder_abgelaufen');
      }
      await pruefeProfilVerwalter(akteur, vorschau.projekt);
      const debug = purge ? await pruefePurgeSchalter(vorschau.projekt) : undefined;
      if (debug && !debug.aktiv) return { success:false, error:'specialist_purge_aus', debug };
      const auditGrund = purge ? schwaerzeToolLogText(grund) ?? grund : grund;
      const einloesen = async (tx: Pick<typeof db,'query'>) => (await tx.query<Bestaetigung>(
        `WITH offen AS (
           SELECT id,agents FROM agenten_start_bestaetigungen WHERE id=$1 AND aufrufer=$2
             AND projekt=$3 AND bestaetigt_am IS NULL AND gueltig_bis>NOW() FOR UPDATE
         )
         UPDATE agenten_start_bestaetigungen b SET bestaetigt_am=NOW(), grund=$4, agents=NULL
         FROM offen WHERE b.id=offen.id RETURNING b.projekt, offen.agents, b.bestaetigt_am`, [id,wer,vorschau.projekt,auditGrund])).rows[0];
      if (purge) {
        const info = await profilTransaktion(async c => {
          const auftrag = await einloesen(c);
          if (!auftrag) fehler('bestaetigung_unbekannt_oder_abgelaufen');
          return protokollierePurge(c, auftrag.projekt, ziele, akteur, id, auditGrund, auftrag.bestaetigt_am);
        });
        return { ...await fuehreBestaetigtenPurgeAus(vorschau.projekt, ziele, auditGrund, info), debug };
      }
      const auftrag = await einloesen(db);
      if (!auftrag) fehler('bestaetigung_unbekannt_oder_abgelaufen');
      const results: Roh[] = [];
      for (const s of auftrag.agents) {
        if (s.startart === 'purge') fehler('bestaetigung_ungueltig');
        try {
          const ergebnis = await starte(s,akteur,grund);
          if (ergebnis.success === true && typeof ergebnis.identity_id === 'string') {
            await db.query(`UPDATE agent_identitaeten SET agent_startart=$2, start_ort=$3, start_ziel=$4,
              start_ort_quelle='agenten_start', start_ort_am=NOW(), start_ort_art=NULL WHERE id=$1 AND project=$5`,
              [ergebnis.identity_id,s.startart,s.startart==='desktop_cli'?'daemon':s.startart==='container_cli'?'container':null,
                s.startart==='api_agent'?'synapse-api':s.ziel,auftrag.projekt]).catch(() => { ergebnis.warnung = 'startort_nicht_gespeichert'; });
          }
          results.push({ ...ergebnis, ...zusammenfassung(s) });
        } catch (error) {
          results.push({ ...fachfehler(error), ...zusammenfassung(s) });
        }
      }
      return { success:results.every(r => r.success === true), bestaetigung_id:id, results };
    }
    const project = pflichtText(e.project,'project_fehlt',1,128);
    await pruefeProfilVerwalter(akteur,project);
    if (!(await db.query('SELECT 1 FROM projects WHERE name=$1 AND enabled LIMIT 1',[project])).rows[0]) fehler('projekt_nicht_aktiv');
    const purge = e.action === 'purge';
    const debug = purge ? await pruefePurgeSchalter(project) : undefined;
    if (debug && !debug.aktiv) return { success:false, error:'specialist_purge_aus', debug };
    if (purge && kontext.nurDesktop) fehler('aktion_ungueltig');
    const ziele = purge ? await bereitePurgeVor(project,e,SPAWN_BATCH_MAX) : [];
    const roh = purge ? [] : e.agents ?? (e.action === 'spawn_batch' ? e.specialists : [e]);
    if (!Array.isArray(roh) || (!purge && roh.length < 1) || roh.length > SPAWN_BATCH_MAX) fehler('agents_anzahl_ungueltig');
    if (kontext.nurDesktop && roh.some(v => objekt(v).startart !== 'desktop_cli')) fehler('desktop_startart_erforderlich');
    const starts: Start[] = [];
    const namen = new Set<string>();
    for (let i=0;i<roh.length;i++) {
      try {
        const s = await vorbereiten(objekt(roh[i]),project,akteur,kontext.keepAliveStandard ?? false);
        if (namen.has(s.args.name)) fehler('agent_name_doppelt');
        namen.add(s.args.name);
        starts.push(s);
      } catch (error) {
        return { ...fachfehler(error), index:i, fall_skill:FALL_SKILL, hinweis:HINWEIS };
      }
    }
    const id = randomUUID();
    const r = await db.query<{gueltig_bis:Date}>(
      `WITH abgelaufen AS (
         UPDATE agenten_start_bestaetigungen SET agents=NULL WHERE agents IS NOT NULL AND gueltig_bis<=NOW()
       )
       INSERT INTO agenten_start_bestaetigungen(id,projekt,aufrufer,agents,gueltig_bis)
       VALUES($1,$2,$3,$4::jsonb,NOW()+interval '10 minutes') RETURNING gueltig_bis`, [id,project,wer,JSON.stringify(purge ? ziele : starts)]);
    if (purge) return { success:false, gestartet:false, stufe:'rueckfrage', bestaetigung_id:id, gueltig_bis:r.rows[0].gueltig_bis,
      agenten:ziele.map(z => z.args), geloescht_wuerden:PURGE_DATEN, hinweis:PURGE_HINWEIS, debug,
      bestaetigen:{ action:'bestaetigen',id,grund:'<mindestens 10 Zeichen>' } };
    return { success:true, gestartet:false, stufe:'rueckfrage', bestaetigung_id:id, gueltig_bis:r.rows[0].gueltig_bis,
      agents:starts.map(zusammenfassung), fall_skill:FALL_SKILL, hinweis:HINWEIS,
      hinweise:[...new Set(starts.flatMap(s => s.desktop?.angebotId
        ? ['Das offene Angebot am Zielrechner im Tray prüfen.']
        : s.startart === 'desktop_cli' ? [] : ['Wenn der User ausdrücklich seinen Rechner meinte, kläre Desktop-CLI samt Host.'])),
        ...(starts.some(s => s.persona?.beschreibung) ? ['Persona wird erst nach Bestätigung generiert. Dafür kann ein Modellaufruf berechnet werden.'] : [])],
      bestaetigen:{ action:'bestaetigen',id,grund:'<mindestens 10 Zeichen>' } };
  } catch (error) {
    return { ...fachfehler(error), fall_skill:FALL_SKILL };
  }
}
