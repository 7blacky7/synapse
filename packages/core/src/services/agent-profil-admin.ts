/**
 * P22-T13 Paket D: Verwaltungsaktionen fuer Schattenprofile, Typen, Profile, Persona, Produkt-Schalter und
 * Tokenabruf. EIN Dispatcher fuer admin(stdio), admin(REST/MCP) und die REST-Routen der aktiven Web-UI
 * (rest-api/routes/agent-profil.ts): alles geht ueber dieselben Core-Dienste (W1B_DIENSTE) und dieselben Pruefungen.
 *
 * AKTEUR (K10): ausschliesslich aus dem authentifizierten User-Eingang (user-herkunft.ts) oder der Tokenpruefung
 * (Principal). Ein Tool-Argument (agent_id, role, user ...) ist nie ein Nachweis. Verwalten darf nur der User oder
 * ein aktiver Koordinator DESSELBEN Projekts; die Rolle wird in PG gegengeprueft.
 * SCHALTER: jede Funktionsgruppe haengt am Produkt-Schalter (Standard AUS, agent-profil-schalter.ts) und
 * antwortet AUS mit funktion_aus; der Schalter selbst ist immer verwaltbar. Bestehende kontextprofil_* bleiben
 * unveraendert (kontextprofil-admin.ts).
 */
import { getPool } from '../db/client.js';
import { context7ProjektStand, setzeContext7Einstellungen } from './context7-automatik.js';
import { NETZWERK_ADMIN_PARAMETER, fuehreNetzwerkAdminAus } from './agentennetzwerk.js';
import {REVERSE_ADMIN_ACTIONS,REVERSE_ADMIN_PARAMETER,fuehreReverseAdminAus} from './reverse-einstellungen.js';
import {ARTEFAKT_ADMIN_PARAMETER,fuehreArtefaktAdminAus} from './artefakt-dateien-admin.js';
// P22-T341: Einstellwerte des Embedding-Auftragswegs (User, Main, Koordinator).
import {EMBEDDING_AUFTRAG_ADMIN_PARAMETER,fuehreEmbeddingAuftragAdminAus} from './embedding-auftrag-einstellungen.js';
import {HEX_ADMIN_ACTIONS, HEX_ADMIN_PARAMETER, fuehreHexAdminAus} from './hex-einstellungen.js';
import {SHELL_AUSGABE_ADMIN_ACTIONS, SHELL_AUSGABE_ADMIN_PARAMETER, fuehreShellAusgabeAdminAus} from './shell-ausgabe.js';
import {
  W1B_DIENSTE, W12_DIENSTE, W1bNichtUmgesetzt, SCHATTEN_ZUSTAENDE, MAIN_ROLLE, darfProfilAendern, TASK_BINDUNG_LOESEN_HINWEIS, type GebundeneTask, type W1bAkteur, type AusweisAkteur, type Startart, type SchattenZustand, type ProfilInhalt, type TaskBindung,
} from './agent-profil-vertrag.js';
import { rolleFuerAgent } from './agent-rollen.js';
import {
  PROFIL_PRODUKT_FUNKTIONEN, ALT_AUSWEIS_FUNKTIONEN, leseProfilProduktSchalter, setzeProfilProduktSchalter, leseAusweisKern, ausweisSchattenAktiv, type ProfilProduktFunktion,
  schalterKatalog, leseSchalterVerlauf,
} from './agent-profil-schalter.js';
import {
  ProfilVerwaltungFehler, aktuellerW1bAkteur, pflichtText, pruefeProfilVerwalter, userAuftragFuer,
} from './agent-profil-verwalter.js';
import { listePersonaVersionen } from './agent-persona.js';
import { rufeWebUiKoordinatorTokenAb } from './agent-token-abruf.js';
import { HAUPTAGENT_ADMIN_ACTIONS, HAUPTAGENT_ADMIN_PARAMETER, istHauptagentAdminAction, fuehreHauptagentAdminAus } from './hauptagent-dienst.js';
import { API_AGENT_ADMIN_ACTIONS, API_AGENT_ADMIN_PARAMETER, istApiAgentAdminAction, fuehreApiAgentAdminAus } from './api-agent-dienst.js';
import { markiereEntfernteProfile } from './agent-entfernung.js';
import { AGENT_ENTFERNUNG_ADMIN_ACTIONS, AGENT_ENTFERNUNG_ADMIN_PARAMETER, istAgentEntfernungAdminAction, fuehreAgentEntfernungAdminAus } from './agent-entfernung.js';
import { WS_ALTBESTAND_ADMIN_ACTIONS, WS_ALTBESTAND_ADMIN_PARAMETER, istWsAltbestandAdminAction, fuehreWsAltbestandAdminAus } from './warteschlangen-altbestand.js';
import { CONTAINER_ADMIN_ACTIONS, CONTAINER_ADMIN_PARAMETER, istContainerAdminAction, fuehreContainerAdminAus } from './agent-container.js';
import { KOORDINATOR_HEARTBEAT_ADMIN_ACTIONS, istKoordinatorHeartbeatAdminAction, fuehreKoordinatorHeartbeatAdminAus } from './koordinator-heartbeat.js';
import { AGENT_ANMELDUNGEN_ADMIN_ACTIONS, AGENT_ANMELDUNGEN_ADMIN_PARAMETER, istAgentAnmeldungenAdminAction, fuehreAgentAnmeldungenAdminAus } from './agent-anmeldungen.js';
// P10-T90: Zwangs-Pins verwalten (admin zwangs_pins; status/setzen/entfernen, eigener Rechtepfad in zwangs-pin.ts).
import { ZWANGS_PIN_ADMIN_ACTIONS, ZWANGS_PIN_ADMIN_PARAMETER, istZwangsPinAdminAction, fuehreZwangsPinAdminAus } from './zwangs-pin.js';
// P22-T288 W6: einmaliger Nachzug api_agent_verlauf -> hauptagent_verlauf (Vorschau Standard; User/Koordinator).
import { API_VERLAUF_NACHZUG_ADMIN_ACTIONS, API_VERLAUF_NACHZUG_ADMIN_PARAMETER, istApiVerlaufNachzugAdminAction, fuehreApiVerlaufNachzugAdminAus } from './api-verlauf-nachzug.js';
// P32-T8 Schritt B: Blender-Dienst (Zuweisung je Account, Knotenliste, Versionseinstellung) - Blender-Satz.
import { BLENDER_DIENST_ADMIN_ACTIONS, BLENDER_DIENST_ADMIN_PARAMETER, istBlenderDienstAdminAction, fuehreBlenderDienstAdminAus } from './blender-dienst-verwaltung.js';
import { RUNTIME_UEBERWACHUNG_ADMIN_ACTIONS, RUNTIME_UEBERWACHUNG_ADMIN_PARAMETER, istRuntimeUeberwachungAdminAction, fuehreRuntimeUeberwachungAdminAus } from './runtime-ueberwachung.js';
import { AUSWEIS_FRIST_NAMEN, AUSWEIS_FRIST_DEFINITIONEN, AusweisFristenFehler, leseAusweisFristen, setzeAusweisFristen } from './agent-ausweis-fristen.js';
import { leseFilesPlanAblaufSchalter, setzeFilesPlanAblaufSchalter } from './files-plan-ablauf-schalter.js';
import { listeAusweisVisa, erteileArbeitsfreigabe, entzieheArbeitsfreigabe } from './agent-ausweis-projekte.js';
import { aktuellerAgentAufruf } from './agent-bezug.js';
import { deaktiviereAgentIdentitaet, reaktiviereAgentIdentitaet } from './agent-identitaet.js';
import { benenneIdentitaetUm } from './agent-umbenennung.js';
import { aliaseDerIdentitaet } from './agent-namens-alias.js';
import { HINWEIS_KATALOG } from './hinweis-katalog.js';
// P22-T287: Produkt-Schalter je Agent (Ebenen identitaet/agent/typ).
import { setzeZielSchalter, listeZielSchalter, istSchalterZielEbene, SCHALTER_ZIEL_EBENEN, type SchalterZiel, type ZielSetzer } from './agent-profil-schalter-ziel.js';
// P22-T287 S4: Fristen-Teilmenge je Agent (gemeinsamer admin-Weg der Einstellwerte).
import { zielEinstellungAngabe, zielEinstellungSicht, fuehreZielWerteAus, ZIEL_EINSTELLUNG_BEREICHE, type ZielEinstellungAngabe } from './agent-profil-schalter-ziel.js';
import { ADMIN_SUCHE_PARAMETER } from './admin-katalog-suche.js';

import { aktiviereCodexDesktopModell } from './model-registry.js';
import { aktuellerAccountZugang, BESTANDS_ACCOUNT_ID } from './auth-account.js';

const W1B_KERN_AKTIONEN = [
  'profil_schalter_status', 'profil_schalter_setzen', 'profil_uebersicht',
  'schattenprofil_liste', 'schattenprofil_korrigieren', 'schattenprofil_bestaetigen', 'schattenprofil_ablehnen',
  'typ_liste', 'typ_anlegen', 'typ_aendern', 'typ_revision_lesen',
  'profil_aendern', 'profil_historie', 'profil_rollback',
  'persona_liste', 'persona_versionen', 'persona_anlegen', 'persona_neue_version', 'persona_zuweisen', 'persona_entfernen',
  // P22-T312: Persona-Generator (Beschreibung -> Persona nach agent-hub-Vorlage; Vorschau, Bibliothek, optional zuweisen).
  'persona_generieren',
  'agent_vorbereiten', 'token_abrufen', 'token_loeschen', 'web_ui_koordinator_token',
  'task_bindung_lesen', 'task_bindung_festlegen', 'task_bindung_aendern', 'task_bindung_entblocken',
  // P22-T45: Ausweis-Fristen als Einstellung (modus status|setzen|entfernen).
  'ausweis_fristen',
  // P22-T44: Ausweis fuer mehrere Projekte - Visa/Einwanderungen in DIESEM Projekt sehen, Arbeitsfreigabe erteilen/entziehen.
  'ausweis_visa', 'arbeitsfreigabe_erteilen', 'arbeitsfreigabe_entziehen',
  // P22-T68: Web-UI-Ausweisverwaltung - Detail lesen, Identitaet deaktivieren/reaktivieren.
  'profil_lesen', 'identitaet_deaktivieren', 'identitaet_reaktivieren',
  // P22-T173: Identitaet umbenennen (Name aendern, Ausweis bleibt; alter Name wird Alias).
  'identitaet_umbenennen',
] as const;
/** P22-T36: hauptagent_* additiv im selben admin-Weg; eigene Rechtepruefung (User + Main selbst) in hauptagent-dienst.ts. */
export const W1B_ADMIN_ACTIONS = ['artefakt_einstellungen', 'embedding_auftrag_einstellungen', 'agentennetzwerk', 'codex_desktop_modell_aktivieren', ...HEX_ADMIN_ACTIONS, ...SHELL_AUSGABE_ADMIN_ACTIONS, ...REVERSE_ADMIN_ACTIONS, ...W1B_KERN_AKTIONEN, ...HAUPTAGENT_ADMIN_ACTIONS, ...API_AGENT_ADMIN_ACTIONS, ...RUNTIME_UEBERWACHUNG_ADMIN_ACTIONS, ...AGENT_ENTFERNUNG_ADMIN_ACTIONS, ...WS_ALTBESTAND_ADMIN_ACTIONS, ...CONTAINER_ADMIN_ACTIONS, ...AGENT_ANMELDUNGEN_ADMIN_ACTIONS, ...KOORDINATOR_HEARTBEAT_ADMIN_ACTIONS, ...ZWANGS_PIN_ADMIN_ACTIONS, ...API_VERLAUF_NACHZUG_ADMIN_ACTIONS, ...BLENDER_DIENST_ADMIN_ACTIONS] as const;
export type W1bAdminAction = typeof W1B_KERN_AKTIONEN[number];

/** Nur NEUE Parameternamen; bestehende (project, aktiv, grund, ebene, agent_id) bleiben byte-stabil unveraendert. */
export const W1B_ADMIN_PARAMETER: Record<string, Record<string, unknown>> = {
  // P23-T10: freier Name statt enum (~170 Werte); unbekannt -> aehnliche Treffer (admin-schlank.ts), REST-Dispatcher prueft wie bisher.
  profil_funktion: { type: 'string', description: 'Profilverwaltung: Produkt-Schalter-Funktion (profil_schalter_setzen), freier Name; suchen mit profil_schalter_status query' },
  ziel_identity_id: { type: 'string', description: 'Profilverwaltung: Identitaets-ID des Zielprofils' },
  schattenprofil_id: { type: 'string', description: 'Profilverwaltung: ID des Schattenprofils' },
  zustand: { type: 'string', enum: [...SCHATTEN_ZUSTAENDE], description: 'Profilverwaltung: Filter schattenprofil_liste' },
  erwartete_revision: { type: 'number', description: 'Profilverwaltung: erwartete aktuelle Revision (CAS)' },
  ziel_revision: { type: 'number', description: 'Profilverwaltung: profil_rollback Zielrevision' },
  korrektur: { type: 'object', additionalProperties: true, description: 'Profilverwaltung: Korrektur am Schattenprofil' },
  profil_patch: { type: 'object', additionalProperties: true, description: 'Profilverwaltung: profil_aendern Aenderung (keine persona)' },
  typ_id: { type: 'string', description: 'Profilverwaltung: Typ-ID' },
  typ_schluessel: { type: 'string', description: 'Profilverwaltung: typ_anlegen Schluessel' },
  typ_inhalt: { type: 'object', additionalProperties: true, description: 'Profilverwaltung: Typ-Inhalt (typ_anlegen/typ_aendern)' },
  typ_revision: { type: 'number', description: 'Profilverwaltung: typ_revision_lesen Revision (Standard aktuell)' },
  profil_scope: { type: 'string', enum: ['global', 'projekt'], description: 'Profilverwaltung: Katalogebene fuer Typ/Persona (global nur User)' },
  persona_name: { type: 'string', description: 'Persona (nur auf User-Wunsch): Name der Vorlage' },
  persona_inhalt: { type: 'object', additionalProperties: true, description: 'Persona (nur auf User-Wunsch): Inhalt der Vorlage/Version' },
  persona_vorlage_id: { type: 'string', description: 'Persona: Vorlagen-ID' },
  persona_version: { type: 'number', description: 'Persona: zugewiesene Bibliotheksversion' },
  // P22-T312 (SOLL 4, Option beim Erstellen eines Agenten: Persona an/aus; Beschreibung oder Vorlage):
  persona_beschreibung: { type: 'string', description: 'persona_generieren: kurze Beschreibung des Agenten (Generator nach agent-hub-Vorlage)' },
  persona_aufgabe: { type: 'string', description: 'persona_generieren: Aufgabe/Einsatzzweck fuer den System-Prompt (Standard = Beschreibung)' },
  persona_vorschau: { type: 'boolean', description: 'persona_generieren: true = nur Vorschau (Persona + System-Prompt), nichts gespeichert' },
  persona_zuweisen: { type: 'boolean', description: 'persona_generieren: gespeicherte Vorlage gleich ziel_identity_id zuweisen' },
  persona_an: { type: 'boolean', description: 'agent_vorbereiten: Persona beim Erstellen an (Standard aus); dazu persona_beschreibung (Generator) oder persona_vorlage_id (+persona_version), user_auftrag' },
  persona_kostentraeger_id: { type: 'string', description: 'persona_generieren/agent_vorbereiten: Identitaet mit API-Freigabe, die den Generator-Aufruf traegt (User-Aufruf; Standard ziel_identity_id)' },
  user_auftrag: { type: 'string', description: 'Persona/Profil: dokumentierter User-Auftrag (Wortlaut) fuer Koordinator-Aufrufe' },
  user_zustimmung: { type: 'string', description: 'Schattenprofil: Nachweis der User-Zustimmung bzw. Freigabe zum Alleinbestaetigen' },
  anlass: { type: 'string', description: 'token_abrufen: Anlass zum Abruf der Kennung (Audit)' },
  agent_name: { type: 'string', description: 'agent_vorbereiten: Name der neuen Identitaet (oder laufende Legacy-Sitzung -> Uebernahme); alternativ ziel_identity_id fuer Respawn' },
  rolle: { type: 'string', description: 'agent_vorbereiten: Rolle der neuen Identitaet (Standard subagent; koordinator durch User oder Koordinator)' },
  startart: { type: 'string', enum: ['subagent', 'spezialist', 'codex', 'hauptagent', 'sonstiges'], description: 'agent_vorbereiten: Startart fuer die Startkonfiguration' },
  bindung_task_id: { type: 'string', description: 'Task-Bindung: Task-ID (UUID oder P<n>-T<m>)' },
  bindung_art: { type: 'string', enum: ['identitaet', 'team', 'offen'], description: 'Task-Bindung: identitaet (genau eine ID), team (Mitglieder) oder offen = Bindung loesen (nur task_bindung_aendern, ohne bindung_identity_ids, grund Pflicht; wie task_bindung_entblocken)' },
  bindung_identity_ids: { type: 'array', items: { type: 'string' }, description: 'Task-Bindung: Identitaets-IDs (identitaet: genau eine; team: frei gewaehlte, desselben Projekts)' },
  schatten_stunden: { type: 'number', description: 'ausweis_fristen setzen: Schattenfrist in Stunden (1..720, Standard 24)' },
  erstnutzung_minuten: { type: 'number', description: 'ausweis_fristen setzen: Erstnutzungsfrist vorbereiteter Kennungen in Minuten (1..1440, Standard 10)' },
  visum_minuten: { type: 'number', description: 'ausweis_fristen setzen: Visum in Minuten (1..1440, Standard 30; Agenten anderer Projekte lesen hier)' },
  arbeitsfreigabe_stunden: { type: 'number', description: 'ausweis_fristen setzen: Arbeitsfreigabe in Stunden (1..720, Standard 24; arbeitsfreigabe_erteilen)' },
  anmeldung_plaene_minuten: { type: 'number', description: 'ausweis_fristen setzen: Fenster eigener offener files-Plaene in chat(anmelden) in Minuten (1..1440, Standard 30)' },
  files_plan_stunden: { type: 'number', description: 'ausweis_fristen setzen: offene files-Plaene ohne Aktivitaet laufen nach so vielen Stunden ab (1..720, Standard 48; P6-T49)' },
  shell_hinweis_minuten: { type: 'number', description: 'ausweis_fristen setzen: beendete Shell-Jobs aller Agenten erscheinen so viele Minuten nach Abschluss in shell_activity (1..1440, Standard 60; P23-T3)' },
  coedit_aktiv_sekunden: { type: 'number', description: 'ausweis_fristen setzen: Co-Edit Ready-Gate, so viele Sekunden haelt Tool-Aktivitaet einen nicht bereiten Beitragenden aktiv (10..3600; ohne Wert wie bisher Env SYNAPSE_COEDIT_AKTIV_MIN bzw. 300; User-Entscheidung E5: 60 setzen; nur Schalter coedit_ohne_gate AUS; P22-T199)' },
  files_plan_ablauf_aktiv: { type: 'boolean', description: 'ausweis_fristen: Produkt-Schalter Fristablauf offener files-Plaene (Standard EIN; P6-T49). modus setzen: true|false auf ebene; modus entfernen + Parameter vorhanden: Wert dieser ebene entfernen' },
  frist_namen: { type: 'array', items: { type: 'string', enum: [...AUSWEIS_FRIST_NAMEN] }, description: 'ausweis_fristen modus entfernen: Werte dieser ebene entfernen (Rueckfall global bzw. Standard)' },
  neuer_name: { type: 'string', description: 'identitaet_umbenennen: neuer Name der Identitaet ziel_identity_id (Kennung bleibt, alter Name wird Alias)' },
  // P22-T287: Produkt-Schalter je Agent ueber projekt/global (nur mit Schalter schalter_identitaet; modus entfernen = wieder erben).
  ziel_ebene: { type: 'string', enum: ['identitaet', 'agent', 'typ'], description: 'profil_schalter_setzen/status, shell_ausgabe_einstellungen, runtime_ueberwachung, ausweis_fristen je Agent: identitaet (ziel_identity_id) | agent (ziel = agent_id oder Muster luna-*, ohne Kennung) | typ (typ_id); modus entfernen = erben' },
  befehlsmuster: { type: ['array', 'null'], items: { type: 'string' }, description: 'profil_schalter_setzen shell_build_sperre je Identität: einschließlich * als Platzhalter; null stellt die Standardliste wieder her' },
  freigabe_bis: { type: ['string', 'null'], description: 'profil_schalter_setzen shell_build_sperre je Identität: zeitlich begrenzte Testfreigabe bis ISO-Zeit mit Zeitzone; null hebt die Ausnahme auf' },
  context7_werte: { type: 'object', additionalProperties: { type: ['integer', 'null'] }, description: 'profil_schalter_setzen, context7_manifest_sync: globale Werte intervall_min, max_je_lauf, pause_ms, check_tage, fehler_pause_h, tokens. null setzt den Wert zurück.' },
  ...NETZWERK_ADMIN_PARAMETER,
  ...API_VERLAUF_NACHZUG_ADMIN_PARAMETER,
  ...BLENDER_DIENST_ADMIN_PARAMETER,
  ...HEX_ADMIN_PARAMETER,
  ...SHELL_AUSGABE_ADMIN_PARAMETER,
  ...ARTEFAKT_ADMIN_PARAMETER,
  ...EMBEDDING_AUFTRAG_ADMIN_PARAMETER,
  ...REVERSE_ADMIN_PARAMETER,
  ...HAUPTAGENT_ADMIN_PARAMETER,
  ...API_AGENT_ADMIN_PARAMETER,
  ...RUNTIME_UEBERWACHUNG_ADMIN_PARAMETER,
  ...AGENT_ENTFERNUNG_ADMIN_PARAMETER,
  ...WS_ALTBESTAND_ADMIN_PARAMETER,
  ...CONTAINER_ADMIN_PARAMETER,
  ...AGENT_ANMELDUNGEN_ADMIN_PARAMETER,
  // P10-T90: zwangs_pins (pin_stamm, pin_memory, pin_kurzfassung).
  ...ZWANGS_PIN_ADMIN_PARAMETER,
  // P23-T10: Katalogsuche (query, nur_aktiv, nur_abweichend, fehlend_gegenueber_projekt, voll, limit, offset).
  ...ADMIN_SUCHE_PARAMETER,
};

export function istW1bAdminAction(action: string | undefined): boolean {
  return typeof action === 'string' && (W1B_ADMIN_ACTIONS as readonly string[]).includes(action);
}

/** Funktionsgruppe je Aktion; null = Schalterverwaltung selbst (immer verwaltbar). */
const GRUPPE: Record<W1bAdminAction, ProfilProduktFunktion | null> = {
  profil_schalter_status: null, profil_schalter_setzen: null,
  profil_uebersicht: 'profilverwaltung', profil_aendern: 'profilverwaltung', profil_historie: 'profilverwaltung', profil_rollback: 'profilverwaltung',
  schattenprofil_liste: 'agenten_ausweis', schattenprofil_korrigieren: 'agenten_ausweis', schattenprofil_bestaetigen: 'agenten_ausweis', schattenprofil_ablehnen: 'agenten_ausweis',
  typ_liste: 'typkatalog', typ_anlegen: 'typkatalog', typ_aendern: 'typkatalog', typ_revision_lesen: 'typkatalog',
  persona_liste: 'persona', persona_versionen: 'persona', persona_anlegen: 'persona', persona_neue_version: 'persona', persona_zuweisen: 'persona', persona_entfernen: 'persona', persona_generieren: 'persona',
  // W12 V7: Ausweis-Aktionen haengen am Ausweis-Kern (leseAusweisKern), nicht mehr am Produkt-Schalter token_abruf.
  agent_vorbereiten: null, token_abrufen: null, token_loeschen: null, web_ui_koordinator_token: null,
  task_bindung_lesen: 'task_bindung', task_bindung_festlegen: 'task_bindung', task_bindung_aendern: 'task_bindung', task_bindung_entblocken: 'task_bindung',
  // P22-T45: Einstellung, kein neuer Schalter (Standardwerte = bisheriges Verhalten).
  ausweis_fristen: null,
  // P22-T44: Verwaltung des eigenen Projekts; ob Visa entstehen, entscheidet der Schalter mehrprojekt der Heimat des Agenten.
  ausweis_visa: null, arbeitsfreigabe_erteilen: null, arbeitsfreigabe_entziehen: null,
  // P22-T68: Lesen haengt an profilverwaltung; (De-)Aktivieren wie die Ausweis-Aktionen am Ausweis-Kern (freigabe() im Dienst).
  profil_lesen: 'profilverwaltung', identitaet_deaktivieren: null, identitaet_reaktivieren: null,
  // P22-T173: eigener Produkt-Schalter agent_umbenennung (Standard AUS, nur ausdruecklich).
  identitaet_umbenennen: 'agent_umbenennung',
};

type Args = Record<string, unknown>;
const s = (a: Args, k: string): string | undefined => { const v = a[k]; return typeof v === 'string' && v.trim() ? v.trim() : undefined; };
const n = (a: Args, k: string): number | undefined => { const v = a[k]; return typeof v === 'number' && Number.isInteger(v) ? v : undefined; };
const o = (a: Args, k: string): Record<string, unknown> | undefined => { const v = a[k]; return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined; };
function pflicht<T>(v: T | undefined, code: string): T { if (v === undefined) throw new ProfilVerwaltungFehler(code); return v; }

async function zielIdentitaet(project: string, id: string | undefined): Promise<string> {
  const ziel = pflicht(id, 'ziel_identity_id_fehlt');
  const r = await getPool().query('SELECT 1 FROM agent_identitaeten WHERE id=$1 AND project=$2', [ziel, project]);
  if (!r.rows[0]) throw new ProfilVerwaltungFehler('identitaet_unbekannt');
  return ziel;
}

function pruefeEigenprofil(akteur: AusweisAkteur, project: string, identityId: string): void {
  if (!darfProfilAendern(akteur, { identity_id: identityId, project })) throw new ProfilVerwaltungFehler('eigenprofil_nicht_aenderbar');
}

async function schattenprofilImProjekt(project: string, id: string | undefined): Promise<string> {
  const sid = pflicht(id, 'schattenprofil_id_fehlt');
  const r = await getPool().query<{ project: string }>('SELECT project FROM agent_schattenprofile WHERE id=$1', [sid]);
  if (r.rows[0]?.project !== project) throw new ProfilVerwaltungFehler('schattenprofil_unbekannt');
  return sid;
}

/** Typ sichtbar fuer das Projekt (global oder dieses Projekt); Schreiben auf globale Typen nur der User. */
async function typZugriff(project: string, typId: string | undefined, schreiben: boolean, akteur: W1bAkteur): Promise<string> {
  const id = pflicht(typId, 'typ_id_fehlt');
  const r = await getPool().query<{ scope: string; project: string | null }>('SELECT scope, project FROM agent_typen WHERE id=$1', [id]);
  const t = r.rows[0];
  if (!t || (t.scope === 'projekt' && t.project !== project)) throw new ProfilVerwaltungFehler('typ_unbekannt');
  if (schreiben && t.scope === 'global') await pruefeProfilVerwalter(akteur, null, { nurUser: true });
  return id;
}

async function vorlageImProjekt(project: string, id: string | undefined): Promise<string> {
  const vid = pflicht(id, 'persona_vorlage_id_fehlt');
  const r = await getPool().query("SELECT 1 FROM agent_persona_vorlagen WHERE id=$1 AND (scope='global' OR project=$2)", [vid, project]);
  if (!r.rows[0]) throw new ProfilVerwaltungFehler('vorlage_unbekannt');
  return vid;
}

/** Task-Bindung: Eingabe validieren; alle Identitaeten muessen zum Projekt gehoeren (K14.2, Team = frei gewaehlt, selbes Projekt). */
async function bindungAus(project: string, a: Args): Promise<TaskBindung> {
  const art = s(a, 'bindung_art');
  const ids = Array.isArray(a.bindung_identity_ids) ? [...new Set((a.bindung_identity_ids as unknown[]).filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()))] : [];
  // P22-T139: 'offen' (loesen) gibt es nur bei task_bindung_aendern ohne Identitaeten; die Meldung nennt den Loese-Weg.
  if (art !== 'identitaet' && art !== 'team') throw new ProfilVerwaltungFehler('bindung_ungueltig', { hinweis: TASK_BINDUNG_LOESEN_HINWEIS });
  if (art === 'identitaet' && ids.length !== 1) throw new ProfilVerwaltungFehler('bindung_ungueltig');
  if (!ids.length) throw new ProfilVerwaltungFehler('team_leer');
  const r = await getPool().query<{ n: number }>('SELECT count(*)::int AS n FROM agent_identitaeten WHERE id=ANY($1::text[]) AND project=$2', [ids, project]);
  if (r.rows[0].n !== ids.length) throw new ProfilVerwaltungFehler('identitaet_unbekannt');
  return art === 'identitaet' ? { art, identity_id: ids[0] } : { art, identity_ids: ids };
}

async function pruefeSchalter(funktion: ProfilProduktFunktion, project: string): Promise<void> {
  if (funktion === 'agenten_ausweis') {
    const k = await leseAusweisKern(project);
    if (!k.aktiv && !(await ausweisSchattenAktiv(project, false))) throw new ProfilVerwaltungFehler('funktion_aus', { funktion, quelle: k.quelle, ...(k.letzter_fehler ? { letzter_fehler: k.letzter_fehler } : {}) });
    return;
  }
  const st = await leseProfilProduktSchalter(funktion, project);
  if (!st.aktiv) throw new ProfilVerwaltungFehler('funktion_aus', { funktion, quelle: st.quelle, ...(st.letzter_fehler ? { letzter_fehler: st.letzter_fehler } : {}) });
}

/** P22-T68: Principal fuer die Identitaetsdienste aus dem Akteur (User, Legacy-Koordinator, Identitaet). */
function identitaetsPrincipal(akteur: AusweisAkteur): Parameters<typeof deaktiviereAgentIdentitaet>[2] {
  if (akteur.art === 'user') return { system: 'user' };
  if (akteur.art === 'legacy_koordinator') return { legacy_koordinator: akteur.agent_id };
  if (akteur.art === 'daemon') return { system: 'daemon' };
  return akteur.principal;
}

/** Tokenfreie Detailsicht einer Identitaet (P22-T68): keine Hashes, keine Tokenwerte, kein Freitext-Kontext (kann Ausweise enthalten). */
async function leseIdentitaetDetail(project: string, ziel: string, akteur: W1bAkteur): Promise<Record<string, unknown>> {
  const db = getPool();
  const ohneKontext = (v: unknown): { wert: unknown; kontext_vorhanden: boolean } => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { wert: v, kontext_vorhanden: false };
    const { kontext, ...rest } = v as Record<string, unknown>;
    return { wert: rest, kontext_vorhanden: kontext !== undefined && kontext !== null };
  };
  const ident = await db.query(
    `SELECT id AS identity_id, agent_id, name, instanz_nr, rolle, status, profil, startrezept, typ_id, typ_revision, profil_revision,
            modell_bestaetigt, modell_selbstauskunft, erstellt_von, erstellt_am, zuletzt_aktiv, context_epoch
       FROM agent_identitaeten WHERE id=$1 AND project=$2`, [ziel, project]);
  const zeile = ident.rows[0];
  if (!zeile) throw new ProfilVerwaltungFehler('identitaet_unbekannt');
  const [lauf, tokens, auditZeilen, persona, bindungen, aliase] = await Promise.all([
    db.query('SELECT id, context_epoch, erstellt_am FROM agent_identitaet_laeufe WHERE identity_id=$1 AND status=$2 ORDER BY erstellt_am DESC LIMIT 1', [ziel, 'aktiv']),
    db.query(`SELECT id, token_praefix, start_art, gueltig_bis, erstellt_am, zuletzt_benutzt, widerrufen_am, widerrufen_grund, (token_offen IS NOT NULL) AS abrufbar
                FROM agent_identitaet_tokens WHERE identity_id=$1 ORDER BY erstellt_am DESC LIMIT 10`, [ziel]),
    db.query('SELECT wer, wann, aktion, grund FROM agent_identitaet_audit WHERE identity_id=$1 ORDER BY wann DESC, id DESC LIMIT 20', [ziel]),
    db.query('SELECT vorlage_id, version FROM agent_persona_zuweisungen WHERE identity_id=$1', [ziel]),
    // P22-T139: dieselbe Abfrage wie die Anmeldung (gebundeneTasks), offene und erledigte Tasks getrennt.
    import('./agent-profil-update.js').then((m) => m.gebundeneTasksGetrennt(project, ziel))
      .catch((): { offen: GebundeneTask[]; erledigt: GebundeneTask[] } => ({ offen: [], erledigt: [] })),
    // P22-T173: fruehere Namen (Aliase) der Identitaet; ohne Schema 159 leer.
    aliaseDerIdentitaet(ziel),
  ]);
  let wirksam: unknown = null;
  try {
    const w = await W1B_DIENSTE.profil.leseWirksamesProfil(ziel, akteur);
    wirksam = { profil_revision: w.profil_revision, typ: w.typ, werte: ohneKontext(w.werte).wert, herkunft: w.herkunft };
  } catch { wirksam = null; }
  const profil = ohneKontext(zeile.profil);
  return {
    identitaet: { ...zeile, profil: profil.wert, kontext_vorhanden: profil.kontext_vorhanden, startrezept: ohneKontext(zeile.startrezept).wert },
    wirksam,
    lauf: lauf.rows[0] ?? null,
    tokens: tokens.rows,
    audit: auditZeilen.rows,
    persona: persona.rows[0] ?? null,
    aliase: aliase.map((x) => ({ alter_name: x.alter_name, neuer_name: x.neuer_name, umbenannt_am: x.umbenannt_am, umbenannt_von: x.umbenannt_von, grund: x.grund })),
    gebundene_tasks: bindungen.offen.slice(0, 50),
    erledigte_gebundene_tasks: {
      anzahl: bindungen.erledigt.length,
      tasks: bindungen.erledigt.slice(0, 20).map((t) => ({ task_id: t.task_id, kurz_id: t.kurz_id })),
      ...(bindungen.erledigt.length ? { hinweis: TASK_BINDUNG_LOESEN_HINWEIS } : {}),
    },
    // P22-T68: Hinweisarten fuer das Formular (an/aus je Art; Pflichtarten sind nicht abschaltbar).
    hinweis_katalog: HINWEIS_KATALOG.map((e) => ({ schluessel: e.schluessel, klasse: e.klasse, zweck: e.zweck, standard: e.standard })),
  };
}

const AUSWEIS_AKTIONEN = ['agent_vorbereiten', 'token_abrufen', 'token_loeschen'] as const;
type AusweisAktion = typeof AUSWEIS_AKTIONEN[number];
function istAusweisAktion(a: string): a is AusweisAktion { return (AUSWEIS_AKTIONEN as readonly string[]).includes(a); }

/** Koordinator-Vorgabe 27920: Legacy-Koordinator ohne eigenen Ausweis (Erkennung wie P22-T18: Rolle/Namensmuster koordinator). */
function legacyKoordinatorAus(args: Args): AusweisAkteur | null {
  // P22-T44: mit Ausweis in einem fremden Projekt (Visum/Arbeitsfreigabe) gilt der Agent dort nie als Legacy-Koordinator.
  const fremd = aktuellerAgentAufruf()?.fremdprojekt;
  if (fremd && fremd.zugang !== 'frei') return null;
  const agent = s(args, 'agent_id');
  return agent && rolleFuerAgent(agent).rolle === 'koordinator' ? { art: 'legacy_koordinator', agent_id: agent } : null;
}

const AUSWEIS_HINWEIS = 'Kennung nur direkt anzeigen oder weitergeben; nie in Channel, Thought, Log, URL oder Startrezept ablegen.';

/** W12-A (V2/V4): vorbereiten / abrufen / loeschen. Rechte (User, Koordinator, Legacy-Koordinator) pruefen die Dienste selbst. */
async function fuehreAusweisAktionAus(action: AusweisAktion, args: Args, akteur: W1bAkteur | null): Promise<Record<string, unknown>> {
  const project = pflicht(s(args, 'project'), 'project_fehlt');
  const wer: AusweisAkteur | null = akteur ?? legacyKoordinatorAus(args);
  if (!wer) throw new ProfilVerwaltungFehler('recht_fehlt');
  switch (action) {
    case 'agent_vorbereiten': {
      // P22-T312 SOLL 4 (User 08.11.2026 'beim Erstellen eines Agenten optional Persona an oder Persona aus'): Standard aus. Die Option
      // wird VOR dem Anlegen geprueft (Schalter, Beschreibung XOR Vorlage, User-Auftrag) und NACH dem Anlegen angewendet (wirft nie).
      const personaAn = args.persona_an === true;
      const personaOpt = { beschreibung: s(args, 'persona_beschreibung'), aufgabe: s(args, 'persona_aufgabe'), name: s(args, 'persona_name'),
        vorlage_id: s(args, 'persona_vorlage_id'), version: typeof args.persona_version === 'number' ? args.persona_version : null,
        kostentraeger_identity_id: s(args, 'persona_kostentraeger_id') };
      const pg = personaAn ? await import('./persona-generator.js') : null;
      if (pg) await pg.pruefePersonaOption(personaOpt, project, wer, args.user_auftrag);
      const r = await W12_DIENSTE.ausweis.agentVorbereiten({
        project, name: s(args, 'agent_name'), identity_id: s(args, 'ziel_identity_id'), rolle: s(args, 'rolle'),
        typ_id: args.typ_id === null ? null : s(args, 'typ_id'), profil: o(args, 'profil_patch') as Partial<ProfilInhalt> | undefined,
        startart: s(args, 'startart') as Startart | undefined, grund: pflichtText(args.grund, 'grund_fehlt'), user_auftrag: s(args, 'user_auftrag'),
      }, wer);
      const persona = pg ? await pg.personaBeimErstellen({ ...personaOpt, project: r.project, identity_id: r.identity_id }, wer, s(args, 'user_auftrag')) : null;
      return { ...r, ...(persona ? { persona } : {}), hinweis: AUSWEIS_HINWEIS };
    }
    case 'token_abrufen': {
      const ziel = pflicht(s(args, 'ziel_identity_id'), 'ziel_identity_id_fehlt');
      const t = await W12_DIENSTE.ausweis.rufeAusweisAb(project, ziel, wer, args.anlass as string);
      return { ziel_identity_id: ziel, ...t, hinweis: AUSWEIS_HINWEIS };
    }
    case 'token_loeschen': {
      const ziel = pflicht(s(args, 'ziel_identity_id'), 'ziel_identity_id_fehlt');
      return { ...(await W12_DIENSTE.ausweis.loescheAusweis(project, ziel, wer, args.grund as string)) };
    }
  }
}

/** P22-T253: Status zeigt den befristeten Debug-Override nur bei aktivem intern-Tool. */
export async function leseUiProduktSchalter(f: Parameters<typeof leseProfilProduktSchalter>[0], project: string, ziel: SchalterZiel | null = null) {
  // P22-T287: Verwaltungssicht ohne Ziel = Projektsicht (nicht der Stand des aufrufenden Agenten).
  const produkt = await leseProfilProduktSchalter(f, project, ziel);
  if (f !== 'web_ui_arbeitsbereich' && f !== 'web_ui_channel_suche' && f !== 'web_ui_netzwerk_details' && f !== 'web_ui_live_artefakte' && f !== 'editor_modul') return produkt;
  const { internToolAktiv } = await import('./intern-tool-aktiv.js');
  if (!internToolAktiv()) return produkt;
  try {
    const r = await getPool().query<{aktiv: boolean; bis: Date}>("SELECT aktiv, bis FROM intern_schalter WHERE name=$1 AND modus='freigegeben' AND bis > NOW()", [f]);
    return r.rows[0] ? { ...produkt, aktiv: r.rows[0].aktiv, quelle: 'intern', bis: r.rows[0].bis } : produkt;
  } catch (e) { return { ...produkt, letzter_fehler: e instanceof Error ? e.message : String(e) }; }
}

/**
 * P22-T287: Sicht eines Agenten fuer profil_schalter_status/-setzen. Ohne ziel_ebene und ohne ziel_identity_id = Projektsicht wie
 * bisher. identitaet: wirksamer Stand dieser Identitaet (inkl. agent/typ); agent mit exaktem Namen: Stand dieses Namens; Muster/typ:
 * nur die Regeln (kein einzelner Agent).
 */
async function zielSicht(project: string, a: Args): Promise<{ ziel: SchalterZiel | null; antwort: Record<string, unknown> }> {
  const ebene = s(a, 'ziel_ebene') ?? (s(a, 'ziel_identity_id') ? 'identitaet' : undefined);
  if (ebene === undefined) return { ziel: null, antwort: {} };
  if (!istSchalterZielEbene(ebene)) throw new ProfilVerwaltungFehler('ziel_ebene_ungueltig', { erlaubt: [...SCHALTER_ZIEL_EBENEN] });
  let ziel: SchalterZiel | null = null;
  let zielText: string | undefined;
  if (ebene === 'identitaet') {
    zielText = s(a, 'ziel_identity_id');
    if (zielText) {
      const r = await getPool().query('SELECT 1 FROM agent_identitaeten WHERE id=$1 AND project=$2', [zielText, project]);
      if (!r.rows[0]) throw new ProfilVerwaltungFehler('identitaet_unbekannt');
      // P4 (9ff7ab0f): Ausweis-Identitaet nur ueber identitaet/typ, nicht ueber Name/Muster.
      ziel = { identity_id: zielText };
    }
  } else if (ebene === 'agent') {
    zielText = s(a, 'ziel');
    if (zielText && !zielText.includes('*')) ziel = { agent_id: zielText };
  } else {
    zielText = s(a, 'typ_id');
  }
  return { ziel, antwort: {
    ziel_ansicht: { ebene, ziel: zielText ?? null, wirksam_fuer: ziel ? (ziel.identity_id ?? ziel.agent_id ?? null) : null },
    ziel_regeln: await listeZielSchalter(project, { ebene, ...(zielText ? { ziel: zielText } : {}) }),
  } };
}

/** P22-T287: Setzen/Entfernen je Agent (Akteur der Profilverwaltung oder Agent ohne Ausweis, Pruefung in setzeZielSchalter). */
async function zielSetzenAntwort(project: string, a: Args, setzer: ZielSetzer): Promise<Record<string, unknown>> {
  const zielEbene = s(a, 'ziel_ebene') ?? '';
  const zf = pflicht(s(a, 'profil_funktion'), 'profil_funktion_fehlt');
  const ziel = zielEbene === 'identitaet' ? s(a, 'ziel_identity_id') : zielEbene === 'typ' ? s(a, 'typ_id') : s(a, 'ziel');
  const aenderung = await setzeZielSchalter({ ebene: zielEbene, project, ziel, funktion: zf,
    aktiv: a.modus === 'entfernen' ? null : a.aktiv as boolean, grund: String(a.grund ?? ''),
    ...(a.befehlsmuster !== undefined || a.freigabe_bis !== undefined ? { shell_build_einstellungen: {
      befehlsmuster: a.befehlsmuster, freigabe_bis: a.freigabe_bis,
    } } : {}) }, setzer);
  const sicht = await zielSicht(project, a);
  const wirksam = sicht.ziel ? await leseUiProduktSchalter(zf as ProfilProduktFunktion, project, sicht.ziel) : null;
  return { project, ziel_ebene: zielEbene, ziel: aenderung.ziel, aenderung, ...(wirksam ? { wirksam } : {}), ...sicht.antwort };
}

/** P22-T287 S4: ausweis_fristen je Agent (nur ZIEL_EINSTELLUNG_BEREICHE.ausweis_fristen; Grenzen wie die Frist, Rechte/Audit in setzeZielWerte). */
async function fristenZielAntwort(project: string, modus: string, za: ZielEinstellungAngabe, a: Args, akteur: AusweisAkteur): Promise<Record<string, unknown>> {
  let werte: Record<string, number | null> | null = null;
  if (modus !== 'status') {
    if (modus !== 'setzen' && modus !== 'entfernen') throw new ProfilVerwaltungFehler('modus_ungueltig', { erlaubt: ['status', 'setzen', 'entfernen'] });
    werte = {};
    if (modus === 'setzen') {
      for (const name of AUSWEIS_FRIST_NAMEN) {
        const v = a[name];
        if (v === undefined || v === null) continue;
        const d = AUSWEIS_FRIST_DEFINITIONEN[name];
        if (typeof v !== 'number' || !Number.isInteger(v) || v < d.min || v > d.max) throw new AusweisFristenFehler('frist_ungueltig', { name, min: d.min, max: d.max, einheit: d.einheit });
        werte[name] = v;
      }
    } else {
      for (const n of Array.isArray(a.frist_namen) ? a.frist_namen as unknown[] : []) {
        if (typeof n !== 'string') throw new AusweisFristenFehler('frist_name_ungueltig', { erlaubt: [...AUSWEIS_FRIST_NAMEN] });
        werte[n] = null;
      }
    }
    if (!Object.keys(werte).length) throw new AusweisFristenFehler('fristen_fehlen', { erlaubt: [...ZIEL_EINSTELLUNG_BEREICHE.ausweis_fristen] });
  }
  const z = await fuehreZielWerteAus('ausweis_fristen', project, za, werte, a.grund, akteur);
  const sicht = zielEinstellungSicht(za);
  return { project, modus, ...z, ...(sicht ? { ausweis_fristen: await leseAusweisFristen(project, { frisch: true, ziel: sicht }) } : {}) };
}

async function ausfuehren(action: Exclude<W1bAdminAction, AusweisAktion>, project: string, a: Args, akteurRoh: AusweisAkteur): Promise<Record<string, unknown>> {
  // P22-T34: der Legacy-Koordinator ohne Ausweis gilt fuer ALLE Aktionen wie Koordinator mit Ausweis (Rechtepruefung in den Diensten bzw.
  // pruefeProfilVerwalter; 'nur User' bleibt: web_ui_koordinator_token, globale Kataloge; globale Produkt-Schalter seit P22-T57 auch Koordinator). Die Dienste pruefen den Akteur zur Laufzeit.
  const akteur = akteurRoh as W1bAkteur;
  switch (action) {
    case 'profil_schalter_status': {
      // P22-T287: mit ziel_identity_id bzw. ziel_ebene (+ ziel/typ_id) wirksamer Stand dieses Agenten samt Zielregeln (Debug).
      const sicht = await zielSicht(project, a);
      return { project, schalter: await Promise.all([...PROFIL_PRODUKT_FUNKTIONEN, ...ALT_AUSWEIS_FUNKTIONEN].map(f => leseUiProduktSchalter(f, project, sicht.ziel))),
        ausweis_kern: await leseAusweisKern(project), ...sicht.antwort,
        ...(s(a, 'profil_funktion') === 'context7_manifest_sync' ? { context7: await context7ProjektStand(project) } : {}),
        // P22-T311 (fuer die Web-UI-Historie): Katalog freigegeben/Standard aktive Projekte und die letzten Aenderungen projekt+global.
        schalter_katalog: schalterKatalog(), schalter_verlauf: await leseSchalterVerlauf(project, 50) };
    }
    case 'profil_schalter_setzen': {
      // P22-T287: Ebene je Agent (Rechte wie Profilverwaltung, Schalter schalter_identitaet, Audit in setzeZielSchalter).
      const zielEbene = s(a, 'ziel_ebene');
      if (a.context7_werte !== undefined) {
        if (akteurRoh.art !== 'user') throw new ProfilVerwaltungFehler('recht_fehlt');
        if (s(a, 'profil_funktion') !== 'context7_manifest_sync' || zielEbene !== undefined
            || s(a, 'ebene') !== 'global' || a.aktiv !== undefined || !s(a, 'grund')) {
          throw new ProfilVerwaltungFehler('context7_globale_einstellungen_ungueltig');
        }
        try {
          await setzeContext7Einstellungen(pflicht(o(a, 'context7_werte'), 'context7_werte_ungueltig'));
        } catch (err) {
          if (err instanceof Error && /^context7_einstellung_/.test(err.message)) throw new ProfilVerwaltungFehler(err.message);
          throw err;
        }
        return { project, context7: await context7ProjektStand(project) };
      }
      if (zielEbene !== undefined) return zielSetzenAntwort(project, a, akteurRoh);
      const ebene = (s(a, 'ebene') ?? 'projekt') as 'global' | 'projekt';
      const funktion = pflicht(s(a, 'profil_funktion'), 'profil_funktion_fehlt') as ProfilProduktFunktion | 'alle';
      if (a.befehlsmuster !== undefined || a.freigabe_bis !== undefined) throw new ProfilVerwaltungFehler('nur_ebene_identitaet');
      if (funktion === 'shell_build_sperre' && akteurRoh.art === 'identitaet' && akteurRoh.principal.rolle !== 'koordinator') {
        throw new ProfilVerwaltungFehler('recht_fehlt');
      }
      await setzeProfilProduktSchalter(
        { ebene, project: ebene === 'projekt' ? project : null, funktion, aktiv: a.aktiv as boolean, grund: String(a.grund ?? '') },
        akteurRoh.art === 'user' ? { system: 'user' }
          : akteurRoh.art === 'legacy_koordinator' ? { legacy_koordinator: akteurRoh.agent_id, aufruf_project: project }
          : { identity_id: akteurRoh.art === 'identitaet' ? akteurRoh.principal.identity_id : undefined, aufruf_project: project });
      return { project, schalter: await Promise.all([...PROFIL_PRODUKT_FUNKTIONEN, ...ALT_AUSWEIS_FUNKTIONEN].map(f => leseUiProduktSchalter(f, project))), ausweis_kern: await leseAusweisKern(project) };
    }
    case 'profil_uebersicht': {
      // Tokenfrei: nur Profil-/Teamdaten und ob ein Token abrufbar ist, nie ein Tokenwert.
      const r = await getPool().query(
        `SELECT i.id AS identity_id, i.agent_id, i.name, i.instanz_nr, i.rolle, i.status, i.profil_revision, i.typ_id, i.typ_revision,
           i.zuletzt_aktiv, i.context_epoch, i.modell_bestaetigt, i.modell_selbstauskunft,
           EXISTS (SELECT 1 FROM agent_identitaet_laeufe l WHERE l.identity_id=i.id AND l.status='aktiv') AS lauf_aktiv,
           EXISTS (SELECT 1 FROM agent_identitaet_tokens t WHERE t.identity_id=i.id AND t.widerrufen_am IS NULL AND t.token_offen IS NOT NULL) AS token_abrufbar,
           (SELECT CASE WHEN t.gueltig_bis IS NULL THEN 'aktiv' WHEN t.gueltig_bis>NOW() THEN 'ausgestellt' ELSE 'verfallen' END
              FROM agent_identitaet_tokens t WHERE t.identity_id=i.id AND t.widerrufen_am IS NULL AND t.token_offen IS NOT NULL LIMIT 1) AS ausweis_zustand,
           z.vorlage_id AS persona_vorlage_id, z.version AS persona_version
         FROM agent_identitaeten i LEFT JOIN agent_persona_zuweisungen z ON z.identity_id=i.id
         WHERE i.project=$1 ORDER BY i.rolle, i.name, i.instanz_nr`, [project]);
      // P22-T80: weich entfernte Identitaeten sind ausgeblendet (Schalter agenten_entfernung EIN), mit mit_entfernten:true samt Feld entfernt.
      return { project, profile: await markiereEntfernteProfile(project, r.rows, a.mit_entfernten === true) };
    }
    case 'schattenprofil_liste': {
      const zustand = s(a, 'zustand');
      if (zustand !== undefined && !(SCHATTEN_ZUSTAENDE as readonly string[]).includes(zustand)) throw new ProfilVerwaltungFehler('zustand_ungueltig');
      return { project, schattenprofile: await W1B_DIENSTE.schatten.listeSchattenprofile(project, akteurRoh, zustand ? { zustand: zustand as SchattenZustand } : undefined) };
    }
    case 'schattenprofil_korrigieren': {
      const id = await schattenprofilImProjekt(project, s(a, 'schattenprofil_id'));
      const schatten = await W1B_DIENSTE.schatten.korrigiereSchattenprofil(id, pflicht(n(a, 'erwartete_revision'), 'erwartete_revision_fehlt'),
        pflicht(o(a, 'korrektur'), 'korrektur_fehlt') as Partial<ProfilInhalt>, akteurRoh, pflichtText(a.grund, 'grund_fehlt'));
      return { schattenprofil: schatten };
    }
    case 'schattenprofil_bestaetigen': {
      const id = await schattenprofilImProjekt(project, s(a, 'schattenprofil_id'));
      const typ = a.typ_id === null ? null : s(a, 'typ_id');
      const erg = await W1B_DIENSTE.schatten.bestaetigeSchattenprofil({
        schattenprofil_id: id, erwartete_revision: pflicht(n(a, 'erwartete_revision'), 'erwartete_revision_fehlt'),
        ...(o(a, 'korrektur') ? { korrektur: o(a, 'korrektur') as Partial<ProfilInhalt> } : {}),
        ...(typ !== undefined ? { typ_id: typ } : {}),
        user_zustimmung: userAuftragFuer(akteurRoh, a.user_zustimmung), grund: pflichtText(a.grund, 'grund_fehlt'),
      }, akteurRoh);
      return { ...erg };
    }
    case 'schattenprofil_ablehnen': {
      const id = await schattenprofilImProjekt(project, s(a, 'schattenprofil_id'));
      return { schattenprofil: await W1B_DIENSTE.schatten.lehneSchattenprofilAb(id, pflicht(n(a, 'erwartete_revision'), 'erwartete_revision_fehlt'), akteurRoh, pflichtText(a.grund, 'grund_fehlt')) };
    }
    case 'typ_liste':
      return { project, typen: await W1B_DIENSTE.typen.listeTypen(project, akteur) };
    case 'typ_anlegen': {
      const scope = (s(a, 'profil_scope') ?? 'projekt') as 'global' | 'projekt';
      if (scope !== 'global' && scope !== 'projekt') throw new ProfilVerwaltungFehler('scope_ungueltig');
      if (scope === 'global') await pruefeProfilVerwalter(akteur, null, { nurUser: true });
      const typ = await W1B_DIENSTE.typen.legeTypAn({
        scope, project: scope === 'projekt' ? project : null, schluessel: pflicht(s(a, 'typ_schluessel'), 'typ_schluessel_fehlt'),
        inhalt: pflicht(o(a, 'typ_inhalt'), 'typ_inhalt_fehlt') as ProfilInhalt, grund: pflichtText(a.grund, 'grund_fehlt'),
      }, akteur);
      return { typ };
    }
    case 'typ_aendern': {
      const id = await typZugriff(project, s(a, 'typ_id'), true, akteur);
      return { typ: await W1B_DIENSTE.typen.aendereTyp(id, pflicht(n(a, 'erwartete_revision'), 'erwartete_revision_fehlt'),
        pflicht(o(a, 'typ_inhalt'), 'typ_inhalt_fehlt') as ProfilInhalt, akteur, pflichtText(a.grund, 'grund_fehlt')) };
    }
    case 'typ_revision_lesen': {
      const id = await typZugriff(project, s(a, 'typ_id'), false, akteur);
      return { revision: await W1B_DIENSTE.typen.leseTypRevision(id, n(a, 'typ_revision')) };
    }
    case 'profil_aendern': {
      const ziel = await zielIdentitaet(project, s(a, 'ziel_identity_id'));
      pruefeEigenprofil(akteur, project, ziel);
      const patch = pflicht(o(a, 'profil_patch'), 'profil_patch_fehlt');
      // K7: Persona nur ueber die Persona-Bibliothek mit User-Auftrag, nie als gewoehnliches Profilfeld.
      if (Object.hasOwn(patch, 'persona')) throw new ProfilVerwaltungFehler('persona_nur_ueber_bibliothek');
      const typ = a.typ_id === null ? null : s(a, 'typ_id');
      const erg = await W1B_DIENSTE.profil.aendereProfil({
        identity_id: ziel, erwartete_revision: pflicht(n(a, 'erwartete_revision'), 'erwartete_revision_fehlt'), patch: patch as Partial<ProfilInhalt>,
        ...(typ !== undefined ? { typ_id: typ } : {}), grund: pflichtText(a.grund, 'grund_fehlt'),
        ...(s(a, 'user_auftrag') ? { user_auftrag: s(a, 'user_auftrag') } : {}),
      }, akteur);
      return { ziel_identity_id: ziel, ...erg };
    }
    case 'profil_historie': {
      const ziel = await zielIdentitaet(project, s(a, 'ziel_identity_id'));
      return { ziel_identity_id: ziel, revisionen: await W1B_DIENSTE.profil.profilHistorie(ziel, akteur) };
    }
    case 'profil_rollback': {
      const ziel = await zielIdentitaet(project, s(a, 'ziel_identity_id'));
      pruefeEigenprofil(akteur, project, ziel);
      const erg = await W1B_DIENSTE.profil.rollbackProfil(ziel, pflicht(n(a, 'ziel_revision'), 'ziel_revision_fehlt'),
        pflicht(n(a, 'erwartete_revision'), 'erwartete_revision_fehlt'), akteur, pflichtText(a.grund, 'grund_fehlt'));
      return { ziel_identity_id: ziel, ...erg };
    }
    case 'persona_liste': {
      const vorlagen = await W1B_DIENSTE.persona.listeVorlagen(project, akteur);
      const ziel = s(a, 'ziel_identity_id');
      return { project, vorlagen, ...(ziel ? { zuweisung: await W1B_DIENSTE.persona.leseZuweisung(await zielIdentitaet(project, ziel)) } : {}) };
    }
    case 'persona_versionen': {
      const id = await vorlageImProjekt(project, s(a, 'persona_vorlage_id'));
      return { vorlage_id: id, versionen: await listePersonaVersionen(id, project, akteur) };
    }
    case 'persona_anlegen': {
      const scope = (s(a, 'profil_scope') ?? 'projekt') as 'global' | 'projekt';
      const version = await W1B_DIENSTE.persona.legeVorlageAn({
        scope, project: scope === 'projekt' ? project : null, name: s(a, 'persona_name') as string, inhalt: o(a, 'persona_inhalt') as Record<string, unknown>,
      }, akteur, a.user_auftrag as string);
      return { version };
    }
    case 'persona_generieren': {
      // P22-T312: Rechte (User-Auftrag, global nur User), Schalter persona und Kostenweg in persona-generator.ts.
      const { generierePersona } = await import('./persona-generator.js');
      const ziel = s(a, 'ziel_identity_id') ? await zielIdentitaet(project, s(a, 'ziel_identity_id')) : null;
      return { project, ...(await generierePersona({ project, beschreibung: s(a, 'persona_beschreibung') as string, aufgabe: s(a, 'persona_aufgabe'),
        name: s(a, 'persona_name'), scope: (s(a, 'profil_scope') ?? 'projekt') as 'global' | 'projekt', vorschau: a.persona_vorschau === true,
        ziel_identity_id: ziel, zuweisen: a.persona_zuweisen === true,
        kostentraeger_identity_id: s(a, 'persona_kostentraeger_id') ? await zielIdentitaet(project, s(a, 'persona_kostentraeger_id')) : null }, akteur, a.user_auftrag as string)) };
    }
    case 'persona_neue_version': {
      const id = await vorlageImProjekt(project, s(a, 'persona_vorlage_id'));
      return { version: await W1B_DIENSTE.persona.neueVersion(id, o(a, 'persona_inhalt') as Record<string, unknown>, akteur, a.user_auftrag as string) };
    }
    case 'persona_zuweisen': {
      const ziel = await zielIdentitaet(project, s(a, 'ziel_identity_id'));
      const id = await vorlageImProjekt(project, s(a, 'persona_vorlage_id'));
      return { zuweisung: await W1B_DIENSTE.persona.weiseZu(ziel, id, pflicht(n(a, 'persona_version'), 'version_ungueltig'), akteur, a.user_auftrag as string) };
    }
    case 'persona_entfernen': {
      const ziel = await zielIdentitaet(project, s(a, 'ziel_identity_id'));
      await W1B_DIENSTE.persona.entferne(ziel, akteur, a.grund as string);
      return { ziel_identity_id: ziel, entfernt: true };
    }
    case 'task_bindung_lesen':
      return { project, task_id: pflicht(s(a, 'bindung_task_id'), 'bindung_task_id_fehlt'), bindung: await W1B_DIENSTE.taskBindung.leseBindung(project, pflicht(s(a, 'bindung_task_id'), 'bindung_task_id_fehlt')) };
    case 'task_bindung_festlegen': {
      const task = pflicht(s(a, 'bindung_task_id'), 'bindung_task_id_fehlt');
      return { project, task_id: task, bindung: await W1B_DIENSTE.taskBindung.legeFest(project, task, await bindungAus(project, a), akteur, s(a, 'grund')) };
    }
    case 'task_bindung_aendern': {
      const task = pflicht(s(a, 'bindung_task_id'), 'bindung_task_id_fehlt');
      // P22-T139: bindung_art 'offen' ohne Identitaeten = Bindung loesen, derselbe Weg wie task_bindung_entblocken (Grund Pflicht, Audit entblocken).
      if (s(a, 'bindung_art') === 'offen' && !(Array.isArray(a.bindung_identity_ids) && a.bindung_identity_ids.length > 0)) {
        return { project, task_id: task, bindung: await W1B_DIENSTE.taskBindung.entblocke(project, task, akteur, pflichtText(a.grund, 'grund_fehlt')), geloest_wie: 'task_bindung_entblocken' };
      }
      return { project, task_id: task, bindung: await W1B_DIENSTE.taskBindung.aendere(project, task, await bindungAus(project, a), akteur, pflichtText(a.grund, 'grund_fehlt')) };
    }
    case 'task_bindung_entblocken': {
      const task = pflicht(s(a, 'bindung_task_id'), 'bindung_task_id_fehlt');
      return { project, task_id: task, bindung: await W1B_DIENSTE.taskBindung.entblocke(project, task, akteur, pflichtText(a.grund, 'grund_fehlt')) };
    }
    case 'ausweis_fristen': {
      // P22-T45: EINE Lesestelle agent-ausweis-fristen.ts. Projekt- UND globale Ebene: User oder Koordinator des aufrufenden Projekts,
      // auch Legacy-Koordinator (Grundsatz 3a, Vorbild jev_schalten); Subagent/Spezialist/Daemon nie. Antwort: wert + quelle je Frist.
      const modus = s(a, 'modus') ?? 'status';
      // P22-T287 S4: Teilmenge je Agent ueber ziel_ebene + ziel_identity_id | ziel | typ_id (sonst Bestand).
      const za = zielEinstellungAngabe(a);
      if (za) return fristenZielAntwort(project, modus, za, a, akteurRoh);
      if (modus !== 'status') {
        if (modus !== 'setzen' && modus !== 'entfernen') throw new ProfilVerwaltungFehler('modus_ungueltig', { erlaubt: ['status', 'setzen', 'entfernen'] });
        const ebene = s(a, 'ebene') ?? 'projekt';
        if (ebene !== 'global' && ebene !== 'projekt') throw new ProfilVerwaltungFehler('ebene_ungueltig');
        const recht = await pruefeProfilVerwalter(akteurRoh, project);
        // P6-T49 Nachtrag 28011: Produkt-Schalter files_plan_ablauf_aktiv im selben Weg; Fristen nur, wenn welche genannt sind
        // (ohne Schalter und ohne Fristen bleibt der bisherige Fehler fristen_fehlen).
        const schalterDa = a.files_plan_ablauf_aktiv !== undefined;
        const fristenDa = modus === 'setzen'
          ? AUSWEIS_FRIST_NAMEN.some((k) => a[k] !== undefined && a[k] !== null)
          : Array.isArray(a.frist_namen) && a.frist_namen.length > 0;
        if (fristenDa || !schalterDa) await setzeAusweisFristen({
          ebene, project: ebene === 'projekt' ? project : null, grund: a.grund,
          ...(modus === 'setzen'
            ? { werte: { schatten_stunden: a.schatten_stunden, erstnutzung_minuten: a.erstnutzung_minuten, visum_minuten: a.visum_minuten, arbeitsfreigabe_stunden: a.arbeitsfreigabe_stunden, anmeldung_plaene_minuten: a.anmeldung_plaene_minuten, files_plan_stunden: a.files_plan_stunden, shell_hinweis_minuten: a.shell_hinweis_minuten, coedit_aktiv_sekunden: a.coedit_aktiv_sekunden } }
            : { entfernen: a.frist_namen ?? [] }),
        }, { wer: recht.wer, setter_identity_id: recht.actor_identity_id });
        if (schalterDa) await setzeFilesPlanAblaufSchalter({
          ebene, project: ebene === 'projekt' ? project : null, grund: a.grund,
          ...(modus === 'setzen' ? { aktiv: a.files_plan_ablauf_aktiv } : { entfernen: true }),
        }, { wer: recht.wer, setter_identity_id: recht.actor_identity_id });
      }
      return { project, modus, ausweis_fristen: await leseAusweisFristen(project, { frisch: true }), files_plan_ablauf: await leseFilesPlanAblaufSchalter(project) };
    }
    case 'ausweis_visa':
      // P22-T44: Agenten anderer Projekte mit Eintrag hier (Visum/Arbeitsfreigabe/frei), Ablauf, Fristen dieses Projekts.
      return { ...(await listeAusweisVisa(project)) };
    case 'arbeitsfreigabe_erteilen':
    case 'arbeitsfreigabe_entziehen': {
      // P22-T44 (User c4ba1673 Punkt 9d/f): nur User oder Koordinator DIESES Projekts (pruefeProfilVerwalter). Ein Koordinator
      // aus einem anderen Projekt hat hier mit Ausweis kein Recht; im fremden Projekt gilt er nie als Legacy-Koordinator.
      const recht = await pruefeProfilVerwalter(akteurRoh, project);
      return action === 'arbeitsfreigabe_erteilen'
        ? { ...(await erteileArbeitsfreigabe(project, a.ziel_identity_id, a.grund, recht)) }
        : { ...(await entzieheArbeitsfreigabe(project, a.ziel_identity_id, a.grund, recht)) };
    }
    case 'profil_lesen': {
      // P22-T68: Detail fuer die Web-UI; Rechte wie profil_historie (Verwalter oder eigenes Profil).
      const ziel = await zielIdentitaet(project, s(a, 'ziel_identity_id'));
      return { project, ziel_identity_id: ziel, ...(await leseIdentitaetDetail(project, ziel, akteur)) };
    }
    case 'identitaet_deaktivieren': {
      // P22-T68: Verwalter (User, Koordinator dieses Projekts) laut pruefeProfilVerwalter im Dispatcher; Dienst prueft erneut.
      const ziel = await zielIdentitaet(project, s(a, 'ziel_identity_id'));
      await deaktiviereAgentIdentitaet(project, ziel, identitaetsPrincipal(akteurRoh), pflichtText(a.grund, 'grund_fehlt'));
      return { project, ziel_identity_id: ziel, status: 'deaktiviert' };
    }
    case 'identitaet_reaktivieren': {
      const ziel = await zielIdentitaet(project, s(a, 'ziel_identity_id'));
      await reaktiviereAgentIdentitaet(project, ziel, identitaetsPrincipal(akteurRoh), pflichtText(a.grund, 'grund_fehlt'));
      return { project, ziel_identity_id: ziel, status: 'aktiv', hinweis: 'Kein neuer Ausweis: bei Bedarf agent_vorbereiten mit ziel_identity_id.' };
    }
    case 'identitaet_umbenennen': {
      // P22-T173: Verwalter laut pruefeProfilVerwalter im Dispatcher, Schalter agent_umbenennung (GRUPPE); der Dienst prueft das Recht erneut.
      const ziel = await zielIdentitaet(project, s(a, 'ziel_identity_id'));
      return { project, ...(await benenneIdentitaetUm({ project, identity_id: ziel, neuer_name: a.neuer_name, grund: pflichtText(a.grund, 'grund_fehlt'),
        user_auftrag: s(a, 'user_auftrag') ?? null }, akteurRoh)) };
    }
    case 'web_ui_koordinator_token': {
      const t = await rufeWebUiKoordinatorTokenAb(project, akteur, s(a, 'ziel_identity_id'));
      return { ...t, hinweis: 'Token des Web-UI-Koordinatorprofils fuer Uebernahme/Weitergabe; nie in Channel, Thought, Log, URL oder Startrezept ablegen.' };
    }
  }
}

const CODE = /^[a-z][a-z0-9_]{2,80}$/;
/** Geheimnisfreie Fehlerantwort: nur Code (und bewusst freigegebene Details), nie Meldungstexte oder DB-Fehler. */
function fehlerAntwort(action: string, e: unknown): Record<string, unknown> {
  if (e instanceof W1bNichtUmgesetzt) return { success: false, action, error: e.code, paket: e.paket, funktion: e.funktion };
  const code = (e as { code?: unknown })?.code;
  if (typeof code === 'string' && CODE.test(code)) {
    const d = (e as { details?: unknown }).details;
    const rev = (e as { aktuelle_revision?: unknown }).aktuelle_revision;
    return { success: false, action, error: code,
      ...(d && typeof d === 'object' ? { details: d } : {}), ...(typeof rev === 'number' ? { aktuelle_revision: rev } : {}) };
  }
  return { success: false, action, error: 'w1b_admin_fehler' };
}

/** HTTP-Status fuer die REST-Routen; der Fehlercode bleibt der Vertrag. */
export function w1bFehlerStatus(code: string): number {
  if (code === 'recht_fehlt' || code === 'identitaet_recht_fehlt' || code === 'eigenprofil_nicht_aenderbar' || code === 'main_rahmen_nur_user') return 403;
  if (code === 'w1b_nicht_umgesetzt') return 501;
  if (code === 'w1b_admin_fehler' || code === 'verwaltung_speicher_fehler' || code === 'ausweis_fristen_speicher_fehler' || code === 'files_plan_ablauf_speicher_fehler' || code === 'ausweis_projekt_speicher_fehler') return 500;
  if (/_unbekannt$|_nicht_gefunden$/.test(code) || code === 'keine_zuweisung' || code === 'ausweis_fehlt') return 404;
  if (code === 'ausweis_kern_aus' || code === 'agent_bezug_modus_nicht_beide' || code === 'identitaet_existiert' || code === 'ausweis_existiert') return 409;
  if (code === 'funktion_aus' || code === 'konflikt' || /_veraltet$|_belegt$|_archiviert$|^token_/.test(code) || code === 'identitaet_nicht_aktiv') return 409;
  return 400;
}

const EIGENPROFIL_AKTIONEN: readonly string[] = ['profil_aendern', 'profil_rollback', 'profil_historie', 'profil_lesen'];
/**
 * P22-T53 (User 58c38995): Eigenprofil vor der Verwalterpruefung. Aendern/Rollback des eigenen Profils durch eine Rolle ausser
 * koordinator/main -> eigenprofil_nicht_aenderbar (statt recht_fehlt). true = Eigenprofil des Main-Agenten: keine Verwalterpruefung,
 * der Dienst prueft Rolle main/aktiv in PG und den Rahmen (main_rahmen_nur_user).
 */
function eigenprofilOhneVerwalter(action: string, args: Args, wer: AusweisAkteur, project: string): boolean {
  if (!EIGENPROFIL_AKTIONEN.includes(action) || wer.art !== 'identitaet') return false;
  const p = wer.principal;
  if (p.project !== project || s(args, 'ziel_identity_id') !== p.identity_id) return false;
  if (action !== 'profil_historie' && action !== 'profil_lesen' && !darfProfilAendern(wer, { identity_id: p.identity_id, project })) throw new ProfilVerwaltungFehler('eigenprofil_nicht_aenderbar');
  return p.rolle === MAIN_ROLLE;
}

export async function fuehreW1bAdminAus(action: string, args: Args, opt: { akteur?: W1bAkteur | null } = {}): Promise<Record<string, unknown>> {
  const akteur = opt.akteur !== undefined ? opt.akteur : aktuellerW1bAkteur();
  if (action === 'codex_desktop_modell_aktivieren') {
    try {
      pflichtText(args.grund,'grund_fehlt');
      const p = akteur?.art === 'identitaet' ? akteur.principal : null;
      const konto = aktuellerAccountZugang()?.accountId;
      if (!p || p.rolle !== 'koordinator' || (konto && konto !== BESTANDS_ACCOUNT_ID)) throw new ProfilVerwaltungFehler('recht_fehlt');
      const r = await getPool().query(
        "SELECT 1 FROM agent_identitaeten WHERE id=$1 AND project=$2 AND status='aktiv' AND rolle='koordinator' AND account_id=$3",
        [p.identity_id,p.project,BESTANDS_ACCOUNT_ID]);
      if (!r.rows.length) throw new ProfilVerwaltungFehler('recht_fehlt');
      const modell = await aktiviereCodexDesktopModell();
      if (!modell) throw new ProfilVerwaltungFehler('modell_alias_belegt');
      return {success:true,action,modell};
    } catch (e) { return fehlerAntwort(action,e); }
  }
  if (action === 'agentennetzwerk') return fuehreNetzwerkAdminAus(args, akteur ?? legacyKoordinatorAus(args));
  if (action === 'reverse_einstellungen') return fuehreReverseAdminAus(args, akteur ?? legacyKoordinatorAus(args));
  if (action === 'artefakt_einstellungen') return fuehreArtefaktAdminAus(args, akteur ?? legacyKoordinatorAus(args));
  if (action === 'embedding_auftrag_einstellungen') return fuehreEmbeddingAuftragAdminAus(args, akteur ?? legacyKoordinatorAus(args));
  if (action === 'hex_einstellungen') return fuehreHexAdminAus(args, akteur ?? legacyKoordinatorAus(args));
  // P22-T243: Grenzen der Shell-Ausgabe (Koordinator/User, projekt > global > Standard).
  if (action === 'shell_ausgabe_einstellungen') return fuehreShellAusgabeAdminAus(args, akteur ?? legacyKoordinatorAus(args));
  // P22-T36: Hauptagent-Verwaltung (User + Main selbst; Koordinatoren nur Kommunikation) – eigener Rechtepfad.
  // P22-T7: hauptagent_heartbeat (auf User-Anweisung) und agent_verbrauch kennen auch den Legacy-Koordinator; die uebrigen
  // hauptagent_*-Aktionen lehnen ihn wie bisher mit recht_fehlt ab.
  if (istHauptagentAdminAction(action)) return fuehreHauptagentAdminAus(action, args, akteur ?? legacyKoordinatorAus(args));
  // P22-T8: kostenpflichtiger API-Agent (Setzen nur User, Lesen User + Hauptagent) – eigener Rechtepfad in api-agent-dienst.ts.
  if (istApiAgentAdminAction(action)) return fuehreApiAgentAdminAus(action, args, akteur);
  // P22-T58: Runtime-Ueberwachung (User und Koordinator inkl. Legacy-Koordinator) – eigener Rechtepfad in runtime-ueberwachung.ts.
  if (istRuntimeUeberwachungAdminAction(action)) return fuehreRuntimeUeberwachungAdminAus(action, args, akteur ?? legacyKoordinatorAus(args));
  // P22-T80: alte Agenten weich entfernen (User und Koordinator inkl. Legacy-Koordinator) – eigener Rechtepfad in agent-entfernung.ts.
  if (istAgentEntfernungAdminAction(action)) return fuehreAgentEntfernungAdminAus(action, args, akteur ?? legacyKoordinatorAus(args));
  // P27-T11: Altbestand in Warteschlangen ausblenden (nie loeschen) - eigener Rechtepfad wie agenten_aufraeumen.
  if (istWsAltbestandAdminAction(action)) return fuehreWsAltbestandAdminAus(action, args, akteur ?? legacyKoordinatorAus(args));
  // P22-T82: Kontingent fuer Spezialisten im Runtime-Container (status: User + Koordinator inkl. Legacy; setzen: nur User).
  if (istContainerAdminAction(action)) return fuehreContainerAdminAus(action, args, akteur ?? legacyKoordinatorAus(args));
  // P22-T107: Heartbeat der Koordinatoren (User; Koordinator/Main nur mit user_auftrag) – eigener Rechtepfad in koordinator-heartbeat.ts.
  if (istKoordinatorHeartbeatAdminAction(action)) return fuehreKoordinatorHeartbeatAdminAus(action, args, akteur ?? legacyKoordinatorAus(args));
  // P22-T87 S1: Anmelde-Uebersicht (lesend: User, Koordinator inkl. Legacy, Main) – eigener Rechtepfad in agent-anmeldungen.ts.
  if (istAgentAnmeldungenAdminAction(action)) return fuehreAgentAnmeldungenAdminAus(action, args, akteur ?? legacyKoordinatorAus(args));
  // P10-T90: Zwangs-Pins (status: User, Koordinator inkl. Legacy, Main; setzen/entfernen: User, Koordinator) – Rechtepfad in zwangs-pin.ts.
  if (istZwangsPinAdminAction(action)) return fuehreZwangsPinAdminAus(action, args, akteur ?? legacyKoordinatorAus(args));
  // P22-T288 W6: Nachzug der API-Zuege in den Agenten-Verlauf (User, Koordinator inkl. Legacy des Projekts) - Rechtepfad in api-verlauf-nachzug.ts.
  if (istApiVerlaufNachzugAdminAction(action)) return fuehreApiVerlaufNachzugAdminAus(action, args, akteur ?? legacyKoordinatorAus(args));
  // P32-T8 Schritt B: Blender-Dienst (User, Koordinator inkl. Legacy des Projekts, Main mit Verwaltung wie profil_schalter_setzen) - Rechtepfad in blender-dienst-verwaltung.ts.
  if (istBlenderDienstAdminAction(action)) return fuehreBlenderDienstAdminAus(action, args, akteur ?? legacyKoordinatorAus(args));
  if (istAusweisAktion(action)) {
    // Auch der Legacy-Koordinator ohne Ausweis darf vorbereiten/abrufen/loeschen (Vorgabe 27920).
    try {
      return { success: true, action, ...(await fuehreAusweisAktionAus(action, args, akteur)) };
    } catch (e) {
      // P22-T334 K6/K10 (Schalter agentenverwaltung_stand / aufruf_hilfen, Std AUS): Stand der Agentenverwaltung bzw. Beispielaufruf.
      const { ergaenzeFehlerHilfen } = await import('./agenten-anlage-hilfen.js');
      return ergaenzeFehlerHilfen(fehlerAntwort(action, e), { tool: 'admin', action, project: args.project });
    }
  }
  // P22-T34 (User 19.10., memory entscheidung-agenten-ausweis-2026-10-19 Punkt 3a): EINE Stelle fuer die Akteur-Ermittlung. Ohne Ausweis und ohne
  // User-Eingang gilt der Legacy-Koordinator (Rolle/Namensmuster, Name gehoert keiner Token-Identitaet) fuer ALLE Aktionen wie ein Koordinator.
  const wer: AusweisAkteur | null = akteur ?? legacyKoordinatorAus(args);
  // P22-T287 (User-Korrektur 27f9c071): Agent nach alter Methode OHNE Ausweis darf NUR Schalter je Agent setzen. Sicherung in
  // setzeZielSchalter (Schalter schalter_setzen_ohne_ausweis, Projekt der Anfrage, Grund Pflicht, Audit herkunft ohne_ausweis).
  if (!wer && action === 'profil_schalter_setzen' && s(args, 'ziel_ebene') !== undefined) {
    try {
      const project = pflicht(s(args, 'project'), 'project_fehlt');
      return { success: true, action, ...(await zielSetzenAntwort(project, args, { art: 'ohne_ausweis', agent_id: s(args, 'agent_id') ?? '' })) };
    } catch (e) {
      return fehlerAntwort(action, e);
    }
  }
  // P22-T311 Notfall-Recht (User 'immer nur mit grund'): ohne Ausweis auch Ebene projekt (eigenes/fremdes Projekt) und global.
  // Sicherung in setzeProfilProduktSchalter (schalter_setzen_ohne_ausweis + schalter_standard_aktive_projekte, Grund >= 10, Audit).
  if (!wer && action === 'profil_schalter_setzen' && s(args, 'ziel_ebene') === undefined && s(args, 'agent_id')) {
    try {
      const project = pflicht(s(args, 'project'), 'project_fehlt');
      const ebene = (s(args, 'ebene') ?? 'projekt') as 'global' | 'projekt';
      // Fremdes Projekt: project = Zielprojekt (Rechte-Projekt bei ebene projekt ist das Schalterprojekt selbst).
      const ziel = ebene === 'projekt' ? project : null;
      const funktion = pflicht(s(args, 'profil_funktion'), 'profil_funktion_fehlt') as ProfilProduktFunktion | 'alle';
      const stand = await setzeProfilProduktSchalter({ ebene, project: ziel, funktion, aktiv: args.aktiv as boolean, grund: String(args.grund ?? '') },
        { ohne_ausweis: s(args, 'agent_id') ?? '', aufruf_project: project });
      return { success: true, action, project, weg: 'ohne_ausweis', schalter: stand, schalter_verlauf: await leseSchalterVerlauf(ziel ?? project, 5) };
    } catch (e) {
      return fehlerAntwort(action, e);
    }
  }
  if (!wer) {
    return { success: false, action, error: 'recht_fehlt',
      message: 'Profilverwaltung nur durch den User (authentifizierter User-Eingang), einen Koordinator mit persoenlicher Kennung oder einen Legacy-Koordinator ohne Kennung.' };
  }
  try {
    if (!istW1bAdminAction(action)) throw new ProfilVerwaltungFehler('aktion_unbekannt');
    const project = pflicht(s(args, 'project'), 'project_fehlt');
    if (!eigenprofilOhneVerwalter(action, args, wer, project)) await pruefeProfilVerwalter(wer, project);
    const gruppe = GRUPPE[action as W1bAdminAction];
    if (gruppe) await pruefeSchalter(gruppe, project);
    return { success: true, action, ...(await ausfuehren(action as Exclude<W1bAdminAction, AusweisAktion>, project, args, wer)) };
  } catch (e) {
    return fehlerAntwort(action, e);
  }
}
