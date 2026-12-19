/**
 * P22-T13 Paket D: REST-Vertrag der Profilverwaltung fuer die aktive Web-UI (nur API, kein UI-Bau).
 * Basis: /api/projects/:project/agent-profile
 *
 * AKTEUR: Web-UI-Sitzung des Users (AuthTokenRow kind=session, scope=null, wie project-restore/user-post) ->
 * User, und NUR dann wird mitUserHerkunft('web-ui-chat') gesetzt. Koordinatoren melden sich mit ihrem persoenlichen
 * Ausweis im Header x-synapse-agent-token (zusaetzlich zu einem gueltigen Bearer); sie sind NIE User. Access-/OAuth-
 * Tokens, Tray- und andere Sitzungen sind ohne Ausweis abgelehnt. Die User-Herkunft kommt nie aus Body/Query.
 * ALLE Routen rufen denselben Core-Dispatcher wie admin (fuehreW1bAdminAus): Rechte, Produkt-Schalter und Fehlercodes
 * sind identisch. Antworten sind Cache-Control: no-store (token-/web-ui-koordinator-token enthalten den echten Token).
 *
 *   GET  /schalter                          profil_schalter_status
 *   PUT  /schalter                          profil_schalter_setzen {profil_funktion, aktiv, grund, ebene?}
 *   GET  /uebersicht                        profil_uebersicht (tokenfrei)
 *   GET  /schattenprofile?zustand=          schattenprofil_liste
 *   POST /schattenprofile/:id/korrigieren   {erwartete_revision, korrektur, grund}
 *   POST /schattenprofile/:id/bestaetigen   {erwartete_revision, korrektur?, typ_id?, user_zustimmung?, grund}
 *   POST /schattenprofile/:id/ablehnen      {erwartete_revision, grund}
 *   GET  /typen | POST /typen {profil_scope?, typ_schluessel, typ_inhalt, grund}
 *   POST /typen/:typ_id/revisionen          {erwartete_revision, typ_inhalt, grund}
 *   GET  /typen/:typ_id/revisionen/:revision   (revision = Zahl oder 'aktuell')
 *   GET  /profile/:identity_id/historie
 *   GET  /identitaeten/:identity_id         profil_lesen (P22-T68, tokenfreies Detail)
 *   POST /identitaeten/:identity_id/deaktivieren | /reaktivieren   {grund} (P22-T68)
 *   POST /identitaeten/:identity_id/umbenennen    {neuer_name, grund, user_auftrag?} (P22-T173)
 *   POST /profile/:identity_id/aendern      {erwartete_revision, profil_patch, typ_id?, grund, user_auftrag?}
 *   POST /profile/:identity_id/rollback     {ziel_revision, erwartete_revision, grund}
 *   GET  /persona?ziel_identity_id=         persona_liste (+ aktuelle Zuweisung)
 *   POST /persona                           {profil_scope?, persona_name, persona_inhalt, user_auftrag?}
 *   POST /persona/generieren                persona_generieren {persona_beschreibung, persona_aufgabe?, persona_vorschau?, ziel_identity_id?,
 *                                           persona_zuweisen?, persona_kostentraeger_id?, persona_name?, user_auftrag?} (P22-T312)
 *   GET  /persona/:vorlage_id/versionen
 *   POST /persona/:vorlage_id/versionen     {persona_inhalt, user_auftrag?}
 *   PUT  /profile/:identity_id/persona      {persona_vorlage_id, persona_version, user_auftrag?}
 *   POST /profile/:identity_id/persona/entfernen   {grund}
 *   POST /profile/:identity_id/token-abruf  {anlass}   (alt; gleich wie GET .../token?anlass=)
 *   POST /vorbereiten                       agent_vorbereiten {agent_name | ziel_identity_id, rolle?, typ_id?, profil_patch?, startart?, grund, user_auftrag?}
 *   GET  /profile/:identity_id/token?anlass=   token_abrufen (Ausweis offen lesen, nur User/Koordinator)
 *   DELETE /profile/:identity_id/token      token_loeschen {grund}
 *   GET  /tasks/:task_id/bindung            task_bindung_lesen (offen|identitaet|team)
 *   PUT  /tasks/:task_id/bindung            {bindung_art: identitaet|team, bindung_identity_ids[], grund?}
 *   POST /tasks/:task_id/bindung/aendern    {bindung_art, bindung_identity_ids[], grund} (P22-T139: bindung_art offen ohne IDs = loesen wie entblocken)
 *   POST /tasks/:task_id/bindung/entblocken {grund}
 *   GET  /web-ui-koordinator-token?identity_id=    nur User
 *   GET  /ausweis-fristen                   ausweis_fristen modus status (P22-T45: Wert + Quelle je Frist)
 *   PUT  /ausweis-fristen                   ausweis_fristen {modus? setzen|entfernen, ebene?, schatten_stunden?, erstnutzung_minuten?, visum_minuten?, arbeitsfreigabe_stunden?, anmeldung_plaene_minuten?, files_plan_stunden?, frist_namen?, grund}
 *   GET  /container-kontingent              container_kontingent status (P22-T109)
 *   PUT  /container-kontingent              container_kontingent setzen {container_agenten_max, grund, user_auftrag?}
 *   GET  /ausweis-visa                      ausweis_visa (P22-T44: Agenten anderer Projekte mit Visum/Arbeitsfreigabe hier)
 *   POST /ausweis-visa/:identity_id/arbeitsfreigabe   arbeitsfreigabe_erteilen {grund}
 *   POST /ausweis-visa/:identity_id/entziehen         arbeitsfreigabe_entziehen {grund}
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  agentPrincipalAusAnmeldung, fuehreW1bAdminAus, leseAgentBezugModus, mitUserHerkunft, pruefeAgentToken, w1bFehlerStatus, getPool, leseProfilProduktSchalter, type W1bAkteur,
} from '@synapse/core';
import { accountsErzwungen } from '@synapse/core';
import { validateToken } from '../services/auth.js';
import { istInteraktiverInstanzAdmin } from '../services/account-autorisation.js';
import {reverseErkenntnisseRoutes} from './reverse-erkenntnisse.js';

export interface AgentProfilRoutesDeps { validateToken?: typeof validateToken }

export class RouteFehler extends Error { constructor(public readonly code: string, public readonly status: number) { super(code); } }

type Quelle = (req: FastifyRequest) => Record<string, unknown>;
const params = (req: FastifyRequest): Record<string, string> => (req.params ?? {}) as Record<string, string>;
const query = (req: FastifyRequest): Record<string, unknown> => (req.query ?? {}) as Record<string, unknown>;
const body = (req: FastifyRequest): Record<string, unknown> => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;

interface RouteDef { methode: 'GET' | 'POST' | 'PUT' | 'DELETE'; pfad: string; action: string; quelle: Quelle }

const ROUTEN: RouteDef[] = [
  { methode: 'GET', pfad: '/agentennetzwerk', action: 'agentennetzwerk', quelle: () => ({}) },
  { methode: 'PUT', pfad: '/agentennetzwerk', action: 'agentennetzwerk', quelle: req => ({ ...body(req), netzwerk_modus: 'einstellen' }) },
  { methode: 'GET', pfad: '/schalter', action: 'profil_schalter_status', quelle: () => ({}) },
  { methode: 'PUT', pfad: '/schalter', action: 'profil_schalter_setzen', quelle: body },
  { methode: 'GET', pfad: '/uebersicht', action: 'profil_uebersicht', quelle: () => ({}) },
  { methode: 'GET', pfad: '/schattenprofile', action: 'schattenprofil_liste', quelle: req => ({ zustand: query(req).zustand }) },
  { methode: 'POST', pfad: '/schattenprofile/:id/korrigieren', action: 'schattenprofil_korrigieren', quelle: req => ({ ...body(req), schattenprofil_id: params(req).id }) },
  { methode: 'POST', pfad: '/schattenprofile/:id/bestaetigen', action: 'schattenprofil_bestaetigen', quelle: req => ({ ...body(req), schattenprofil_id: params(req).id }) },
  { methode: 'POST', pfad: '/schattenprofile/:id/ablehnen', action: 'schattenprofil_ablehnen', quelle: req => ({ ...body(req), schattenprofil_id: params(req).id }) },
  { methode: 'GET', pfad: '/typen', action: 'typ_liste', quelle: () => ({}) },
  { methode: 'POST', pfad: '/typen', action: 'typ_anlegen', quelle: body },
  { methode: 'POST', pfad: '/typen/:typ_id/revisionen', action: 'typ_aendern', quelle: req => ({ ...body(req), typ_id: params(req).typ_id }) },
  { methode: 'GET', pfad: '/typen/:typ_id/revisionen/:revision', action: 'typ_revision_lesen',
    quelle: req => ({ typ_id: params(req).typ_id, ...(/^\d+$/.test(params(req).revision ?? '') ? { typ_revision: Number(params(req).revision) } : {}) }) },
  { methode: 'GET', pfad: '/profile/:identity_id/historie', action: 'profil_historie', quelle: req => ({ ziel_identity_id: params(req).identity_id }) },
  // P22-T287 T9a: Produkt-Schalter JE IDENTITAET (Web-UI/User). GET = wirksamer Stand dieser Identitaet samt Zielregeln; PUT Body
  //   {profil_funktion, aktiv, grund} setzt eine Regel ebene identitaet, {profil_funktion, modus:'entfernen', grund} entfernt sie (= erben).
  //   Rechte, Mechanik schalter_identitaet, Positivliste, 404 identitaet_unbekannt und Audit wie admin profil_schalter_* (fuehreW1bAdminAus).
  { methode: 'GET', pfad: '/profile/:identity_id/schalter', action: 'profil_schalter_status',
    quelle: req => ({ ziel_ebene: 'identitaet', ziel_identity_id: params(req).identity_id }) },
  { methode: 'PUT', pfad: '/profile/:identity_id/schalter', action: 'profil_schalter_setzen',
    quelle: req => ({ ...body(req), ziel_ebene: 'identitaet', ziel_identity_id: params(req).identity_id }) },
  // P22-T68: Web-UI-Ausweisverwaltung (Detail, Deaktivieren, Reaktivieren); Rechte wie alle Routen hier ueber fuehreW1bAdminAus.
  { methode: 'GET', pfad: '/identitaeten/:identity_id', action: 'profil_lesen', quelle: req => ({ ziel_identity_id: params(req).identity_id }) },
  { methode: 'POST', pfad: '/identitaeten/:identity_id/deaktivieren', action: 'identitaet_deaktivieren', quelle: req => ({ ...body(req), ziel_identity_id: params(req).identity_id }) },
  { methode: 'POST', pfad: '/identitaeten/:identity_id/reaktivieren', action: 'identitaet_reaktivieren', quelle: req => ({ ...body(req), ziel_identity_id: params(req).identity_id }) },
  // P22-T173: Identitaet umbenennen (Ausweis bleibt, alter Name wird Alias).
  { methode: 'POST', pfad: '/identitaeten/:identity_id/umbenennen', action: 'identitaet_umbenennen', quelle: req => ({ ...body(req), ziel_identity_id: params(req).identity_id }) },
  { methode: 'POST', pfad: '/profile/:identity_id/aendern', action: 'profil_aendern', quelle: req => ({ ...body(req), ziel_identity_id: params(req).identity_id }) },
  { methode: 'POST', pfad: '/profile/:identity_id/rollback', action: 'profil_rollback', quelle: req => ({ ...body(req), ziel_identity_id: params(req).identity_id }) },
  { methode: 'GET', pfad: '/persona', action: 'persona_liste', quelle: req => ({ ziel_identity_id: query(req).ziel_identity_id }) },
  { methode: 'POST', pfad: '/persona', action: 'persona_anlegen', quelle: body },
  // P22-T312: Persona-Generator (Beschreibung -> Persona; persona_vorschau, persona_zuweisen, persona_kostentraeger_id, user_auftrag?).
  { methode: 'POST', pfad: '/persona/generieren', action: 'persona_generieren', quelle: body },
  { methode: 'GET', pfad: '/persona/:vorlage_id/versionen', action: 'persona_versionen', quelle: req => ({ persona_vorlage_id: params(req).vorlage_id }) },
  { methode: 'POST', pfad: '/persona/:vorlage_id/versionen', action: 'persona_neue_version', quelle: req => ({ ...body(req), persona_vorlage_id: params(req).vorlage_id }) },
  { methode: 'PUT', pfad: '/profile/:identity_id/persona', action: 'persona_zuweisen', quelle: req => ({ ...body(req), ziel_identity_id: params(req).identity_id }) },
  { methode: 'POST', pfad: '/profile/:identity_id/persona/entfernen', action: 'persona_entfernen', quelle: req => ({ ...body(req), ziel_identity_id: params(req).identity_id }) },
  { methode: 'POST', pfad: '/profile/:identity_id/token-abruf', action: 'token_abrufen', quelle: req => ({ ...body(req), ziel_identity_id: params(req).identity_id }) },
  { methode: 'POST', pfad: '/vorbereiten', action: 'agent_vorbereiten', quelle: body },
  { methode: 'GET', pfad: '/profile/:identity_id/token', action: 'token_abrufen', quelle: req => ({ anlass: query(req).anlass, ziel_identity_id: params(req).identity_id }) },
  { methode: 'DELETE', pfad: '/profile/:identity_id/token', action: 'token_loeschen', quelle: req => ({ ...query(req), ...body(req), ziel_identity_id: params(req).identity_id }) },
  { methode: 'GET', pfad: '/tasks/:task_id/bindung', action: 'task_bindung_lesen', quelle: req => ({ bindung_task_id: params(req).task_id }) },
  { methode: 'PUT', pfad: '/tasks/:task_id/bindung', action: 'task_bindung_festlegen', quelle: req => ({ ...body(req), bindung_task_id: params(req).task_id }) },
  { methode: 'POST', pfad: '/tasks/:task_id/bindung/aendern', action: 'task_bindung_aendern', quelle: req => ({ ...body(req), bindung_task_id: params(req).task_id }) },
  { methode: 'POST', pfad: '/tasks/:task_id/bindung/entblocken', action: 'task_bindung_entblocken', quelle: req => ({ ...body(req), bindung_task_id: params(req).task_id }) },
  { methode: 'GET', pfad: '/web-ui-koordinator-token', action: 'web_ui_koordinator_token', quelle: req => ({ ziel_identity_id: query(req).identity_id }) },
  // P22-T45: Ausweis-Fristen (Einstellung, EINE Lesestelle im Core).
  { methode: 'GET', pfad: '/reverse-einstellungen', action: 'reverse_einstellungen', quelle: req => ({ modus: 'status', reverse_id: query(req).reverse_id }) },
  { methode: 'PUT', pfad: '/reverse-einstellungen', action: 'reverse_einstellungen', quelle: req => ({ modus: 'setzen', ...body(req) }) },
  { methode: 'GET', pfad: '/artefakt-einstellungen', action: 'artefakt_einstellungen', quelle: () => ({ modus: 'status' }) },
  { methode: 'PUT', pfad: '/artefakt-einstellungen', action: 'artefakt_einstellungen', quelle: req => ({ modus: 'setzen', ...body(req) }) },
  { methode: 'GET', pfad: '/hex-einstellungen', action: 'hex_einstellungen', quelle: () => ({ modus: 'status' }) },
  { methode: 'PUT', pfad: '/hex-einstellungen', action: 'hex_einstellungen', quelle: req => ({ modus: 'setzen', ...body(req) }) },
  { methode: 'GET', pfad: '/ausweis-fristen', action: 'ausweis_fristen', quelle: () => ({ modus: 'status' }) },
  { methode: 'PUT', pfad: '/ausweis-fristen', action: 'ausweis_fristen', quelle: req => ({ modus: 'setzen', ...body(req) }) },
  // P22-T109: Container-Kontingent (Regler der Web-UI); Rechte im Core (User; Koordinator/Main nur mit kontingent_delegiert).
  { methode: 'GET', pfad: '/container-kontingent', action: 'container_kontingent', quelle: () => ({ kontingent_modus: 'status' }) },
  { methode: 'PUT', pfad: '/container-kontingent', action: 'container_kontingent', quelle: req => ({ ...body(req), kontingent_modus: 'setzen' }) },
  // P22-T107: Heartbeat der Koordinatoren (GET Status, PUT setzen {ziel_identity_id, aktiv, intervall_ms?, grund, user_auftrag?}).
  { methode: 'GET', pfad: '/koordinator-heartbeat', action: 'koordinator_heartbeat', quelle: () => ({}) },
  { methode: 'PUT', pfad: '/koordinator-heartbeat', action: 'koordinator_heartbeat', quelle: body },
  // P22-T44: Ausweis fuer mehrere Projekte - Visa/Einwanderungen in diesem Projekt, Arbeitsfreigabe (User oder Koordinator dieses Projekts).
  { methode: 'GET', pfad: '/ausweis-visa', action: 'ausweis_visa', quelle: () => ({}) },
  { methode: 'POST', pfad: '/ausweis-visa/:identity_id/arbeitsfreigabe', action: 'arbeitsfreigabe_erteilen', quelle: req => ({ ...body(req), ziel_identity_id: params(req).identity_id }) },
  { methode: 'POST', pfad: '/ausweis-visa/:identity_id/entziehen', action: 'arbeitsfreigabe_entziehen', quelle: req => ({ ...body(req), ziel_identity_id: params(req).identity_id }) },
];

/** P29-T3: Gleicher authentifizierter Einstieg für die Container- und Profilverwaltung. */
export async function profilAkteur(req: FastifyRequest, project: string, validate = validateToken): Promise<{ akteur: W1bAkteur; user: boolean }> {
  const text = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization ?? ''))?.[1];
  const auth = text ? await validate(text) : null;
  if (!auth) throw new RouteFehler('unauthorized', 401);
  if (auth.kind === 'session' && auth.scope === null &&
      (!accountsErzwungen() || istInteraktiverInstanzAdmin(auth))) {
    return { akteur: { art: 'user' }, user: true };
  }
  const ausweis = req.headers['x-synapse-agent-token'];
  if (typeof ausweis !== 'string' || !ausweis) throw new RouteFehler('nur_user_oder_koordinator', 403);
  try {
    const anm = await pruefeAgentToken(ausweis, project, await leseAgentBezugModus(), { ids: [] });
    return { akteur: { art: 'identitaet', principal: agentPrincipalAusAnmeldung(anm) }, user: false };
  } catch {
    throw new RouteFehler('ausweis_ungueltig', 401);
  }
}

export async function registerAgentProfilRoutes(f: FastifyInstance, o: AgentProfilRoutesDeps = {}): Promise<void> {
  const validate = o.validateToken ?? validateToken;
  await reverseErkenntnisseRoutes(f,o);
  const akteur = (req: FastifyRequest, project: string) => profilAkteur(req, project, validate);

  async function bearbeite(req: FastifyRequest, reply: FastifyReply, def: RouteDef): Promise<unknown> {
    reply.header('Cache-Control', 'no-store');
    try {
      const project = params(req).project;
      if (!project) throw new RouteFehler('project_fehlt', 400);
      const wer = await akteur(req, project);
      if (def.action === 'container_kontingent' && def.methode === 'PUT' && !wer.user) throw new RouteFehler('nur_user', 403);
      const args = { ...def.quelle(req), project };
      const lauf = () => fuehreW1bAdminAus(def.action, args, { akteur: wer.akteur });
      const antwort = wer.user ? await mitUserHerkunft('web-ui-chat', lauf) : await lauf();
      if (antwort.success === false) {
        const code = typeof antwort.error === 'string' ? antwort.error : 'w1b_admin_fehler';
        return reply.code(w1bFehlerStatus(code)).send({ ...antwort, error: { code, ...(antwort.details ? { details: antwort.details } : {}) }, success: false });
      }
      return def.action === 'container_kontingent' ? { ...antwort, darf_setzen: wer.user } : antwort;
    } catch (e) {
      if (e instanceof RouteFehler) return reply.code(e.status).send({ success: false, error: { code: e.code } });
      throw e;
    }
  }

  // P22-T257: eigene, ausschließlich User-Sitzungen zugängliche Projektion; keine Änderung am allgemeinen Teamvertrag.
  f.get<{ Params: { project: string; identity_id: string } }>('/api/projects/:project/agent-profile/identitaeten/:identity_id/team-ausweis', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const wer = await akteur(req, req.params.project);
      if (!wer.user) throw new RouteFehler('nur_user', 403);
      const stand = await leseProfilProduktSchalter('team_ausweis_zeigen', req.params.project);
      if (!stand.aktiv || stand.letzter_fehler) return { success: true, aktiv: false, quelle: stand.quelle, letzter_fehler: stand.letzter_fehler ?? null, ausweis: null };
      const r = await getPool().query<{ token_offen: string | null }>(`
        SELECT k.token_offen FROM agent_identitaeten i JOIN agent_identitaet_tokens k ON k.identity_id=i.id
        WHERE i.project=$1 AND i.id=$2 AND i.status='aktiv' AND i.rolle <> 'main'
          AND i.agent_id NOT LIKE 'archiv-%' AND k.widerrufen_am IS NULL
          AND (k.gueltig_bis IS NULL OR k.gueltig_bis > NOW()) LIMIT 1`, [req.params.project, req.params.identity_id]);
      const wert = r.rows[0]?.token_offen;
      return { success: true, aktiv: true, quelle: stand.quelle, letzter_fehler: null,
        ausweis: typeof wert === 'string' && /^sai_[A-Za-z0-9_-]{1,64}$/.test(wert) ? wert : null };
    } catch (e) {
      if (e instanceof RouteFehler) return reply.code(e.status).send({ success: false, error: { code: e.code } });
      // Keine Kennung oder Datenbankdetails in Fehlern/Logs.
      return reply.code(500).send({ success: false, error: { code: 'team_ausweis_fehler' } });
    }
  });

  for (const def of ROUTEN) {
    f.route({ method: def.methode, url: '/api/projects/:project/agent-profile' + def.pfad, handler: (req, reply) => bearbeite(req, reply, def) });
  }
}

export async function agentProfilRoutes(fastify: FastifyInstance): Promise<void> {
  await registerAgentProfilRoutes(fastify);
}
