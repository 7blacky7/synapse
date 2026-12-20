/**
 * P22-T11: Gemeinsame Token-Grenze fuer REST und stdio.
 * Geteilte MCP-Verbindungen erhalten KEINE globale "zuletzt angemeldete" Identitaet.
 * Jeder Aufruf bezeugt sich per token oder dediziertem Starttransport (Env/Header).
 *
 * P22-T13 Phase V (K16.1/K16.2/K16.5), nur bei W1b-Durchsetzung (leseW1bSchalter('durchsetzung'),
 * Standard AUS = exakt t109):
 *  - Selbstidentitaetsfelder laut agent-selbstfelder.ts werden mit dem Token verglichen; echter
 *    Widerspruch -> identitaet_konflikt VOR Fachaktion, Epoch-/Laufaenderung und Claims
 *    (Pruefung in derselben Transaktion vor jedem UPDATE). Passende Angaben werden still ignoriert.
 *  - Vom Transport vorbelegte Felder (REST access.agentId/derivedAgentId) zaehlen nie als Angabe.
 *  - Fachfilter (chat.get.agent_id, files.history.agent_id, specialist.spawn.model ...) bleiben.
 *  - Profil-Gate (tool-gate.ts) nach Identifikation und vor dem Handler.
 * Der bestaetigte Kontext wird ausdruecklich als kontext.bestaetigt bzw. bestaetigterAufrufKontext()
 * weitergegeben, statt sich auf nichtenumerierbare Felder in args zu verlassen.
 */
import {
  leseTokenIdentitaetSchalter, stelleAgentTokenAus, meldeAgentMitTokenAn,
  pruefeAgentToken, AgentIdentitaetFehler, type AgentTokenAnmeldung, absenderAusAusweis, type AusweisAbsender,
} from './agent-identitaet.js';
import { registerAgent } from './chat.js';
import { getPool } from '../db/client.js';
import { accountsErzwungen, ausweisPasstZumAccount } from './auth-account.js';
import { kuerzeRegelnAusStartpaket } from './agent-rollen.js';
import { holeAgentOnboarding } from './agent-onboarding.js';
import { pruefeUnbekannteParameter } from './unbekannte-parameter.js';
import { logToolCall } from './tool-call-log.js';
import { gleichesRegistriertesModell } from './model-registry.js';
import {
  leseW1bSchalter, leseProfilProduktSchalterGepuffert, leseAntwortanpassungSchalter, leseAusweisKern, ausweisTokenAktiv, ausweisAnmeldungAktiv, leseAusweisKernFuerToken, ausweisProjekt, ausweisIrgendwoAktiv,
  type AusweisKernStand,
} from './agent-profil-schalter.js';
// P22-T131: Schalter agent_kennung_werbung + Textersatz fuer Hinweise.
import { leseAgentKennungWerbung, textMitAgentKennung, kennungsText } from './agent-kennung-texte.js';
import { feldBedeutung, modellNachBezeugung, sammleSelbstangaben, actorAliasFelder, bindeVerschachtelteActorFelder, selbstKonflikte, SELBSTFELD_REGELN, type Selbstangaben } from './agent-selbstfelder.js';
// P22-T56: tools/list je Verbindung (Variante aus entscheideToolListeVerbindung).
import type { ToolListeEntscheidung } from './tool-liste-verbindung.js';
import { aktuelleUserHerkunft } from './user-herkunft.js';
import { internToolAktiv } from './intern-tool-aktiv.js';
import { aktionRegel, definitionsAktionen, entscheideToolAufruf, entscheideToolListe, istNichtSperrbareAktion, type ToolZuschnitt, type TransportZugang } from './tool-gate.js';
import { loeseToolZuschnitt, TEXT_AGENT_TOKEN_FEHLT, type ProfilInhalt } from './agent-profil-vertrag.js';
import { bereiteZuschnittSnapshotVor, wendeProfilLimitsAn } from './agent-zuschnitt.js';
import { zaehle as zaehleZuschnitt } from './agent-zuschnitt-kontext.js';
import {
  waehleRegisterWeg, legeErstenKoordinatorAusgabe, AnmeldungsFehler,
  koordinatorListeAntwort, merkeHerkunftsort,
} from './agent-anmeldung.js';
// W12-B (P22-T25, V5/V6): Lauf-Zustellbuchhaltung + Uebernahme-Bruecke; Hinweis-Registry an den wirksamen Schalter.
import { sichereLaufFuerAufruf } from './agent-lauf.js';
import { sichereW1bAnmeldungHinweise } from './agent-anmeldung.js';

import { mitAgentAufrufKontext, leseAgentBezugModus, aktuellerAgentAufruf, agentPrincipalAusAnmeldung, type AgentAufrufKontext } from './agent-bezug.js';
// P22-T44: Ausweis fuer mehrere Projekte (Heimat, Visum, Arbeitsfreigabe).
import { vergissOnboarding } from './project-status.js';
// P23-T5: kurze Tool-Beschreibungen (Produkt-Schalter tool_beschreibungen_kurz, Standard AUS).
import { wendeKurzeBeschreibungenAn } from './fall-skills.js';
import {
  leseMehrprojektSchalter, sichereFremdprojektZugang, visumErlaubt, visumAblehnung, ausweisProjekteHinweis, ausweisProjekteStatus,
  visumNachrichtErlaubt, leseVisumNachrichtenSchalter, VISUM_NACHRICHTEN_FUNKTION,
  haengeAusweisHinweiseAn, type FremdprojektStand,
} from './agent-ausweis-projekte.js';
// P22-T79: Sonderstellung des Main (liest alle User-Projekte, arbeitet nicht darin; Lenkhinweis im internen Bereich).
import {
  leseMainSchalter, mainIdentitaetDesAusweises, istMainPrincipal, sichtbareUserProjekte, mainHinweisText, mainNurLesenAblehnung,
  mainProjektUnbekannt, mainKommunikationErlaubt, MAIN_LESEZUGRIFF_FUNKTION, MAIN_DATEN_TOOLS, MAIN_HINWEIS_FELD,
  mainVerwaltungErlaubt, mainVerwaltungAktiv,
} from './hauptagent-sonderstellung.js';
import { HAUPTAGENT_PROJEKT } from './virtuelle-projekte.js';
// P22-T277: Projektverwaltung durch Koordinatoren in fremden Projekten (Positivliste, Schalter koordinator_projektverwaltung).
import {
  koordinatorVerwaltungErlaubt, istKoordinatorVerwaltungAusgenommen, koordinatorVerwaltungAktiv, koordinatorIdentitaetDesAusweises,
  pruefeKoordinatorVerwaltungsArgs, herkunftsVermerk, KOORDINATOR_PROJEKTVERWALTUNG_FUNKTION, BERECHTIGUNG_WEG_FELD,
  SYNAPSE_KOORDINATOR_GLOBAL, synapseKoordinatorGlobalAktiv,
} from './koordinator-projektverwaltung.js';
// P22-T86: chat(get) mit Ausweis nur eigene Nachrichten (Produkt-Schalter chat_get_eigene, Standard EIN).
import { leseChatGetEigeneSchalter, chatGetEigeneAntwort } from './chat-ausweis-lesen.js';
// P10-T90: Zwangs-Pin (Pflicht-Memory an Stamm; Sperre schreibender files-Ops bis memory read im Lauf + Kontext; Schalter zwangs_pin).
import { pruefeZwangsPin, pruefePflichtTagSchutz, quittiereZwangsPinLesen, zwangsPinAntwortErfolgreich, type ZwangsPinAufrufer } from './zwangs-pin.js';
export const AGENT_TOKEN_PARAMETER = {
  token: { type: 'string', description: 'Agenten-Kennung (sai_...), kein Geheimnis, nur ein Erkennungszeichen: bei JEDEM Aufruf mitgeben. Sie allein bestimmt Identitaet, Projekt und Rolle (agent_id/role weglassen). Start/Kontextverlust: chat(action:"anmelden", token).' },
};
/**
 * P22-T131 (User 24.10.2026): der Ausweis-Parameter heisst kuenftig agent_kennung (Wert bleibt sai_...), weil 'token' bei Modellen
 * Geheimnis-Reflexe ausloest. ANNAHME immer: agent_kennung ODER token (Alias); beide mit gleichem Wert = ok, verschieden =
 * agent_kennung_widerspruch. Intern heisst das Feld weiter token (normalisiereAgentKennung am Eingang). WERBUNG: nur bei
 * Produkt-Schalter agent_kennung_werbung (Standard AUS) ersetzt agent_kennung den token-Parameter in tools/list; AUS = Bestand.
 * Interne Schemas (RV9-Golden) bleiben unveraendert. Schwaerzung: der Ausweis wird wertbasiert (AUSWEIS_FORMAT) nie geschwaerzt,
 * unabhaengig vom Feldnamen; 'agent_kennung' ist kein Geheimnis-Name. DEBUG: agentKennungDiagnose() (Zaehler je Name).
 */
export const AGENT_KENNUNG_FELD = 'agent_kennung' as const;
export const AGENT_KENNUNG_FUNKTION = 'agent_kennung_werbung' as const;
export const AGENT_KENNUNG_PARAMETER = {
  agent_kennung: { type: 'string', description: 'Agenten-Kennung (sai_...), kein Geheimnis: bei JEDEM Aufruf mitgeben. Sie allein bestimmt Identitaet, Projekt und Rolle (agent_id/role weglassen). Start/Kontextverlust: chat(action:"anmelden", agent_kennung).' },
};
const kennungZaehler = { token: 0, agent_kennung: 0, beide_gleich: 0, widerspruch: 0 };
/** P22-T131 DEBUG: wie oft welcher Parametername seit Prozessstart kam (Grundlage fuer das spaetere Abkuendigen von token). */
export function agentKennungDiagnose(): { token: number; agent_kennung: number; beide_gleich: number; widerspruch: number } {
  return { ...kennungZaehler };
}
/** P22-T131: agent_kennung -> internes Feld token. Gibt eine Kopie zurueck; fehler nur bei widerspruechlichen Werten. */
export function normalisiereAgentKennung(eingabe: Record<string, unknown>): { eingabe: Record<string, unknown>; fehler?: 'agent_kennung_widerspruch' } {
  const hatKennung = Object.hasOwn(eingabe, AGENT_KENNUNG_FELD);
  const hatToken = Object.hasOwn(eingabe, 'token');
  if (!hatKennung) {
    if (hatToken) kennungZaehler.token++;
    return { eingabe };
  }
  const { [AGENT_KENNUNG_FELD]: kennung, ...rest } = eingabe;
  if (hatToken) {
    if (rest.token !== kennung) { kennungZaehler.widerspruch++; return { eingabe: rest, fehler: 'agent_kennung_widerspruch' }; }
    kennungZaehler.beide_gleich++;
    return { eingabe: rest };
  }
  kennungZaehler.agent_kennung++;
  return { eingabe: { ...rest, token: kennung } };
}
export const TEXT_AGENT_KENNUNG_WIDERSPRUCH = 'agent_kennung und token haben verschiedene Werte. Nur agent_kennung mitgeben. Nichts wurde ausgefuehrt.';
/** P22-T131: Schalter frisch je tools/list; Lesefehler -> AUS (Bestand). */
async function kennungWerbungAktiv(project: string | null, identity_id: string | null = null): Promise<boolean> {
  return leseAgentKennungWerbung(project, identity_id);
}
/** P22-T131: in einer Schema-KOPIE token durch agent_kennung ersetzen und die Verweise in agent_id/project-Texten nachziehen. */
function bewirbAgentKennung(props: Record<string, unknown>): void {
  if (!('token' in props)) return;
  delete props.token;
  Object.assign(props, structuredClone(AGENT_KENNUNG_PARAMETER));
  const aid = props.agent_id as { description?: string } | undefined;
  if (aid?.description) props.agent_id = { ...aid, description: aid.description.replace(/kommt aus token/g, 'kommt aus agent_kennung') };
  const p = props.project as { description?: string } | undefined;
  if (p?.description) props.project = { ...p, description: p.description.replace('mit token/Kennung', 'mit agent_kennung') };
}
/** P22-T55: Beschreibung von agent_id, sobald der Ausweis beworben wird (getrennte Texte je Weg: Ausweis vs. Legacy). */
export const TEXT_AGENT_ID_MIT_AUSWEIS = 'Nur OHNE Kennung (Legacy): eigene Agent-ID. Mit Kennung weglassen, die Identitaet kommt aus token.';
/** P22-T55: Hinweis an einen Ausweis-Agenten, der agent_id/role (oder einen Absender-Alias) mitgibt; je Lauf einmal. */
export const TEXT_AUSWEIS_NUR_TOKEN = 'Mit Kennung nur token mitgeben, agent_id/role weglassen: Identitaet, Projekt und Rolle kommen allein aus der Kennung.';
/** P22-T144: Parameter quittung am chat-Tool (Quittungs-IDs zugestellter Nachrichten, inbox-quittung.ts). */
const QUITTUNG_PARAMETER = {
  description: 'quittieren: Quittungs-IDs zugestellter Nachrichten (q-<n>, String oder Liste bis 100); get: eine Quittungs-ID abrufen.',
  oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 }],
};
/** User 14.12.2026: Wecken per cc-send statt Mod. Die Sitzung nennt bei chat(anmelden) ihre cc-send-PID (SessionStart-Hook '[cc-wrap] ... cc-send <PID>') und den Rechner. */
const CC_SEND_PARAMETER = {
  cc_send_pid: { type: 'number', description: 'anmelden: eigene cc-send-PID (aus dem SessionStart-Hook "cc-send <PID>"). Dann weckt Synapse dich bei PN/@Name per cc-send statt ueber die Mod.' },
  cc_send_host: { type: 'string', description: 'anmelden: Rechnername zu cc_send_pid (Ausgabe von hostname).' },
};
/** Nur Schemas erweitern; die ausgeschaltete Fachlogik bleibt unveraendert. */
export function ergaenzeAgentTokenParameter(defs: Array<{ name?: string; inputSchema?: { properties?: Record<string, unknown> } }>): void {
  for (const d of defs) {
    if (d.inputSchema?.properties) Object.assign(d.inputSchema.properties, AGENT_TOKEN_PARAMETER);
    // P22-T13 Paket B: tokenfreie Koordinatorliste; beworbeneAgentTools blendet sie ohne W1b-Anmeldung aus.
    const action = d.name === 'chat' ? d.inputSchema?.properties?.action as { enum?: unknown[] } | undefined : undefined;
    // P22-T55: anmelden/identitaet stehen in BEIDEN Transporten im chat-Enum (Werbung filtert sie ohne wirksamen Ausweis wieder aus).
    for (const a of ['anmelden', 'identitaet', 'koordinator_liste']) if (action?.enum && !action.enum.includes(a)) action.enum.push(a);
    // P22-T144: chat(quittieren) und chat(get, quittung) im Annahmevertrag; beworben nur mit Schalter inbox_quittung.
    if (action?.enum && !action.enum.includes('quittieren')) action.enum.push('quittieren');
    const chatProps = d.name === 'chat' ? d.inputSchema?.properties : undefined;
    if (chatProps && !('quittung' in chatProps)) chatProps.quittung = structuredClone(QUITTUNG_PARAMETER);
    if (chatProps && !('cc_send_pid' in chatProps)) Object.assign(chatProps, structuredClone(CC_SEND_PARAMETER));
  }
}

/** cc-send-Ziel der Sitzung am Ausweis merken (startrezept.cc_send); ohne PID wird ein altes Ziel geloescht (neue Sitzung). Wirft nie. */
async function merkeCcSend(identityId: string, laufId: string | null | undefined, args: Record<string, unknown>): Promise<void> {
  try {
    const pid = Number(args.cc_send_pid);
    const host = typeof args.cc_send_host === 'string' ? args.cc_send_host.trim() : '';
    const { getPool } = await import('../db/client.js');
    if (Number.isSafeInteger(pid) && pid > 1 && /^[A-Za-z0-9._-]{1,128}$/.test(host)) {
      await getPool().query("UPDATE agent_identitaeten SET startrezept = jsonb_set(COALESCE(startrezept,'{}'::jsonb), '{cc_send}', $2::jsonb) WHERE id=$1",
        [identityId, JSON.stringify({ pid, host, lauf_id: laufId ?? null, am: new Date().toISOString() })]);
    } else {
      await getPool().query("UPDATE agent_identitaeten SET startrezept = startrezept - 'cc_send' WHERE id=$1 AND startrezept ? 'cc_send'", [identityId]);
    }
  } catch (err) { console.warn('[cc-send] Ziel nicht gespeichert:', (err as Error).message); }
  delete args.cc_send_pid; delete args.cc_send_host;
}
/** P22-T27/T28 (S2): NUR in einer tools/list-Antwort auf eine Anfrage MIT Ausweis und bei wirksamem Ausweis-Kern ist project nicht Pflicht
 * (Serverseitig wird ein Aufruf mit token ohne project immer angenommen, das Projekt kommt aus dem Ausweis). Ohne Ausweis bleibt das Schema wie t110.
 * Fachparameter bleiben unveraendert, nur die Pflichtangabe und die Parameterbeschreibung aendern sich. */
function ausweisProjektOptional(def: { inputSchema?: { properties?: Record<string, unknown>; required?: string[] } }, mehrprojekt = false): void {
  const s = def.inputSchema;
  if (!s?.required?.includes('project')) return;
  s.required = s.required.filter(f => f !== 'project');
  const p = s.properties?.project as { description?: string } | undefined;
  // P22-T44 (Konzept Punkt 6): bei Schalter mehrprojekt nennt die Beschreibung Heimat und Visa/Einwanderungen.
  if (p) p.description = `${p.description ?? 'Projekt-Name'} (mit token/Kennung optional`
    + `${mehrprojekt ? '; ohne project gilt dein Heimatprojekt, fuer Visa/Einwanderungen in anderen Projekten project angeben' : ''})`;
}
/** P22-T56: Text fuer agent_id in einer Ausweis-Verbindung, wo das Tool agent_id nur als Fachfilter kennt. */
export const TEXT_AGENT_ID_FACHFILTER = (tool: string, aktionen: string[]) =>
  `Nur ${tool} ${aktionen.join('/')}: Filter auf einen anderen Agenten. Die eigene Identitaet kommt aus token.`;
/**
 * P22-T56: Ausweis-Verbindung - agent_id/role/project-Selbstangaben ausblenden (auch aus required). agent_id bleibt, wo
 * das Tool es laut agent-selbstfelder.ts als Fachfilter kennt (chat get, files history); project bleibt bei mehrprojekt.
 */
function blendeSelbstangabenAus(def: { name: string; inputSchema?: { properties?: Record<string, unknown>; required?: string[] } }, mehrprojekt: boolean): void {
  const props = def.inputSchema?.properties;
  if (!props) return;
  const weg: string[] = [];
  for (const feld of ['agent_id', 'role', 'project']) {
    if (!(feld in props) || (feld === 'project' && mehrprojekt)) continue;
    const fach = SELBSTFELD_REGELN.filter(r => r.tool === def.name && r.feld === feld && r.bedeutung === 'fach');
    if (fach.length) {
      props[feld] = { ...(props[feld] as Record<string, unknown>), description: TEXT_AGENT_ID_FACHFILTER(def.name, fach.flatMap(r => [...(r.actions ?? [])])) };
      continue;
    }
    delete props[feld];
    weg.push(feld);
  }
  if (def.inputSchema?.required) def.inputSchema.required = def.inputSchema.required.filter(f => !weg.includes(f));
}
/** Nur die Werbung ist schalterabhaengig; der interne Annahmevertrag bleibt stabil.
 * Kopien verhindern, dass ein paralleler tools/list-Aufruf andere Verbindungen veraendert.
 * P22-T56: opt.verbindung (entscheideToolListeVerbindung) waehlt die Liste je Verbindung; ohne bzw. 'bestand'/'gemeinsam'
 * bleibt alles wie nach P22-T55/P23-T5.
 */
export async function beworbeneAgentTools<T extends { name: string; inputSchema?: { properties?: Record<string, unknown> } }>(
  defs: T[], opt?: { mitAusweis?: boolean; project?: string | null; verbindung?: ToolListeEntscheidung | null },
): Promise<T[]> {
  const variante = opt?.verbindung?.variante ?? 'bestand';
  // P22-T287 T1: Ziel der Schalter je Agent = Identitaet des Ausweises der Verbindung (ohne Ausweis: Projektsicht).
  if (variante === 'ausweis') return ausweisVerbindungTools(defs, opt?.verbindung?.ausweis_project ?? opt?.project ?? null, opt?.verbindung?.ausweis_identity_id ?? null);
  // P22-T55: ohne Projekt (tools/list) wird der Ausweis beworben, sobald der Ausweis-Kern IRGENDWO wirksam ist (global oder in
  // einem Projekt). Vorher nur global -> bei projektweisem Kern fehlte token in allen Schemas, Clients verwarfen ihn.
  // P22-T56: Legacy-Verbindung (Web-Connector ohne Ausweis) -> keine token-Werbung.
  const legacy = variante === 'legacy';
  const irgendwo = !legacy && !opt?.project ? await ausweisIrgendwoAktiv() : false;
  const tokenAn = !legacy && (irgendwo || await ausweisTokenAktiv(opt?.project ?? null));
  const anmeldungAn = irgendwo || await ausweisAnmeldungAktiv(opt?.project ?? null);
  // S2: project nur optional, wenn die Liste MIT Ausweis abgefragt wird UND der Ausweis-Kern wirksam ist.
  const projektOptional = opt?.mitAusweis === true && (await leseAusweisKern(opt?.project ?? null)).aktiv;
  const mehrprojekt = projektOptional && (await leseMehrprojektSchalter(opt?.project ?? null)).aktiv;
  // P22-T131: agent_kennung statt token bewerben (Schalter agent_kennung_werbung, Standard AUS).
  const kennung = tokenAn && await kennungWerbungAktiv(opt?.project ?? null);
  // P22-T144: quittieren/quittung nur mit Schalter inbox_quittung bewerben (ohne Projekt: irgendwo EIN).
  const iq = await import('./inbox-quittung.js');
  const quittungAn = opt?.project ? await iq.inboxQuittungAktiv(opt.project) : await iq.inboxQuittungIrgendwoAktiv();
  // P23-T5: Beschreibungstexte zuerst kuerzen (Kopien, Struktur gleich); token/agent_id und die Ausweis-Anpassung danach bleiben unberuehrt.
  const basis = await wendeKurzeBeschreibungenAn(defs, opt?.project ?? null);
  return basis.map(def => {
    const kopie = structuredClone(def);
    if (kopie.inputSchema?.properties) {
      if (!tokenAn) delete kopie.inputSchema.properties.token;
      else {
        const aid = kopie.inputSchema.properties.agent_id as { description?: string } | undefined;
        if (aid) kopie.inputSchema.properties.agent_id = { ...aid, description: TEXT_AGENT_ID_MIT_AUSWEIS + (aid.description ? ' ' + aid.description : '') };
      }
      if (projektOptional) ausweisProjektOptional(kopie, mehrprojekt);
      if (kennung) bewirbAgentKennung(kopie.inputSchema.properties);
      if (kopie.name === 'chat') {
        const action = kopie.inputSchema.properties.action as { enum?: unknown[] } | undefined;
        if (action?.enum) {
          action.enum = action.enum.filter(a => (tokenAn || (a !== 'anmelden' && a !== 'identitaet')) && (anmeldungAn || a !== 'koordinator_liste')
            && (quittungAn || a !== 'quittieren'));
        }
        if (!quittungAn) delete kopie.inputSchema.properties.quittung;
      }
    }
    return kopie;
  });
}
/**
 * P22-T56: Liste einer Verbindung, die den Ausweis selbst traegt (entscheideToolListeVerbindung hat den Kern fuer diesen
 * Ausweis bereits geprueft): nur der Ausweis-Weg. token kurz, project optional (bzw. ausgeblendet), agent_id/role weg,
 * chat mit anmelden/identitaet. Massgeblich ist das Projekt des Ausweises.
 */
async function ausweisVerbindungTools<T extends { name: string; inputSchema?: { properties?: Record<string, unknown> } }>(
  defs: T[], heimat: string | null, identity_id: string | null = null,
): Promise<T[]> {
  const anmeldungAn = await ausweisAnmeldungAktiv(heimat);
  const mehrprojekt = (await leseMehrprojektSchalter(heimat)).aktiv;
  const kennung = await kennungWerbungAktiv(heimat, identity_id);
  const quittungAn = await (await import('./inbox-quittung.js')).inboxQuittungAktiv(heimat);
  const basis = await wendeKurzeBeschreibungenAn(defs, heimat, identity_id ? { identity_id } : null);
  return basis.map(def => {
    const kopie = structuredClone(def);
    if (kopie.inputSchema?.properties) {
      kopie.inputSchema.properties.token = { ...AGENT_TOKEN_PARAMETER.token };
      ausweisProjektOptional(kopie, mehrprojekt);
      blendeSelbstangabenAus(kopie, mehrprojekt);
      if (kennung) bewirbAgentKennung(kopie.inputSchema.properties);
      if (kopie.name === 'chat') {
        const action = kopie.inputSchema.properties.action as { enum?: unknown[] } | undefined;
        if (action?.enum) action.enum = action.enum.filter(a => (anmeldungAn || a !== 'koordinator_liste') && (quittungAn || a !== 'quittieren'));
        if (!quittungAn) delete kopie.inputSchema.properties.quittung;
      }
    }
    return kopie;
  });
}

type InternRegel = (aktion?: string) => boolean;

function internAusdruecklichErlaubt(z: Pick<ToolZuschnitt, 'tools' | 'aktionen'>, aktion?: string): boolean {
  const regel = aktion ? z.aktionen?.['intern.' + aktion] : undefined;
  return (regel ?? z.tools?.intern) === 'erlaubt';
}

/** Dieselbe Rollen- und Profilregel für die MCP-Liste und die Ausführung. */
async function internMcpRegel(
  principal: AgentTokenAnmeldung | undefined,
  user: boolean,
  zuschnitt?: ToolZuschnitt | null,
): Promise<InternRegel> {
  if (!internToolAktiv()) return () => false;
  if (!principal) return () => user;
  if (await synapseKoordinatorGlobalAktiv(principal)) return () => true;
  const aktuell = zuschnitt === undefined
    ? await loeseToolZuschnitt(agentPrincipalAusAnmeldung(principal)) : zuschnitt;
  if (principal.rolle === 'koordinator') return aktion => !aktuell || aktionRegel('intern', aktion, aktuell) === 'erlaubt';
  if (!aktuell?.intern_user_festgelegt || aktuell.quelle !== 'profil') return () => false;

  // Die aktuelle Regel muss von der jüngsten durch den User gespeicherten
  // Profilrevision gedeckt sein. Eine ältere Freigabe lässt sich so nicht per Rollback reaktivieren.
  const { rows } = await getPool().query<{ zuschnitt: ProfilInhalt['zuschnitt'] }>(
    `SELECT snapshot->'zuschnitt' AS zuschnitt FROM agent_profil_revisionen
     WHERE identity_id=$1 AND wer='user' AND actor_identity_id IS NULL ORDER BY revision DESC LIMIT 1`,
    [principal.identitaet.id],
  );
  const festgelegt = rows[0]?.zuschnitt;
  if (!festgelegt?.intern_user_festgelegt?.user_auftrag?.trim()) return () => false;
  return aktion => internAusdruecklichErlaubt(aktuell, aktion) && internAusdruecklichErlaubt(festgelegt, aktion);
}

function filtereInternMcpListe<T extends { name: string; inputSchema?: { properties?: Record<string, unknown> } }>(
  liste: T[],
  erlaubt: InternRegel,
): T[] {
  return liste.flatMap(tool => {
    if (tool.name !== 'intern') return [tool];
    const aktionen = definitionsAktionen(tool);
    if (!aktionen) return erlaubt() ? [tool] : [];
    const freigegeben = aktionen.filter(aktion => erlaubt(aktion));
    if (!freigegeben.length) return [];
    if (freigegeben.length === aktionen.length) return [tool];
    const properties = tool.inputSchema?.properties;
    const action = properties?.action as Record<string, unknown> | undefined;
    return [{ ...tool, inputSchema: { ...tool.inputSchema,
      properties: { ...properties, action: { ...action, enum: freigegeben } } } }];
  });
}

/** Gemeinsame Werkzeugliste für HTTP-MCP und stdio. */
export async function gateToolListe<T extends { name: string; inputSchema?: { properties?: Record<string, unknown> } }>(
  tools: T[], e: { transport?: TransportZugang | null; transportToken?: string; internMcpUser?: boolean },
): Promise<T[]> {
  const basis = entscheideToolListe(tools, { transport: e.transport });
  const hatIntern = basis.some(tool => tool.name === 'intern');
  const ohneIntern = hatIntern ? basis.filter(tool => tool.name !== 'intern') : basis;
  if (e.transport?.error) return ohneIntern;
  if (!e.transportToken) {
    return hatIntern
      ? filtereInternMcpListe(basis, await internMcpRegel(undefined, e.internMcpUser === true || !!aktuelleUserHerkunft()))
      : basis;
  }
  try {
    const durchsetzung = (await leseW1bSchalter('durchsetzung')).freigegeben;
    if (!durchsetzung && !hatIntern) return basis;
    if (!(await ausweisTokenAktiv(null, e.transportToken))) return ohneIntern;
    const p = await pruefeAgentToken(e.transportToken);
    if (await synapseKoordinatorGlobalAktiv(p)) return basis;
    const z = await loeseToolZuschnitt(agentPrincipalAusAnmeldung(p));
    const liste = hatIntern ? filtereInternMcpListe(basis, await internMcpRegel(p, false, z)) : basis;
    return durchsetzung && z ? entscheideToolListe(liste, { zuschnitt: z }) : liste;
  } catch {
    zaehleZuschnitt('liste_fallback');
    return ohneIntern;
  }
}

/** P22-T13 K16.1: Herkunft der Argumente; REST sichert Originale VOR jeder Vorbelegung. */
export interface AgentToolAufrufOptionen {
  /** Serverseitig bestätigter OAuth-Zugang des Users für die intern-Prüfung. */
  internMcpUser?: boolean;
  /** vom Aufrufer tatsaechlich gesendete Argumente */
  originalArgs?: Record<string, unknown>;
  /** vom Transport serverseitig vorbelegte Felder (z. B. agent_id aus access.agentId/derivedAgentId) */
  vorbelegt?: readonly string[];
  /** Anzeige: Herkunftsort des Clients (nur W1b-Anmeldung); nie Berechtigung. */
  herkunft?: string;
  /** P22-T117: Lauf-Nachweis (Header x-synapse-plattform-lauf) des Plattform-Laufs; nur fuer die Modellanzeige bei chat(anmelden). */
  plattformLauf?: string;
}
/** Ohne Optionen (stdio) ist die Herkunft die lokale CLI-Anbindung. */
const herkunftVon = (o?: AgentToolAufrufOptionen): string | undefined => (o ? o.herkunft : 'CLI/stdio');

/** P22-T13 K16.5: ausdruecklich weitergegebener, aus dem Token bestaetigter Aufrufkontext. */
export interface BestaetigterAufrufKontext {
  identity_id: string;
  agent_id: string;
  project: string;
  rolle: string;
  modell: string | null;
  context_epoch: number;
  lauf_id: string | null;
  token_herkunft: 'argument' | 'transport';
  /** W1b-Durchsetzung fuer diesen Aufruf (Snapshot) */
  strikt: boolean;
  /** vorbelegte Selbstfelder, die NICHT als Agentenangabe gewertet wurden */
  vorbelegung_ignoriert: string[];
  /** P22-T44: Aufruf in einem anderen Projekt als der Heimat (project bleibt die Heimat der Identitaet). */
  ziel_project?: string;
  zugang?: 'frei' | 'visum' | 'arbeitsfreigabe';
}
const bestaetigteKontexte = new WeakMap<AgentAufrufKontext, BestaetigterAufrufKontext>();
/** Fuer Handler/Hooks, die keinen kontext-Parameter erhalten (ueberlebt jeden args-Spread). */
export function bestaetigterAufrufKontext(): BestaetigterAufrufKontext | null {
  const k = aktuellerAgentAufruf();
  return k ? bestaetigteKontexte.get(k) ?? null : null;
}

/** Umfasst Authentifizierung, Fachaktion, Antwort-Hooks und Audit in EINEM Modus-Snapshot. */
export async function mitAgentToolAufruf<T>(
  tool: string, eingabe: Record<string, unknown>, serverInstanceId: string,
  arbeit: (kontext: AgentToolKontext) => Promise<T>,
  transportToken?: string, erlaubteParameter?: Set<string>, optionen?: AgentToolAufrufOptionen,
): Promise<T> {
  return mitAgentAufrufKontext({ principal: null, bezug: await leseAgentBezugModus() }, async () => {
    const kontext = await bereiteAgentToolAufrufVor(tool, eingabe, serverInstanceId, transportToken, erlaubteParameter, optionen);
    if (tool === 'intern' && internToolAktiv() && !kontext.antwort) {
      const kennungGesendet = transportToken !== undefined || Object.hasOwn(eingabe, 'agent_kennung') || Object.hasOwn(eingabe, 'token');
      const user = !kennungGesendet && (optionen?.internMcpUser === true || !!aktuelleUserHerkunft());
      const erlaubt = await internMcpRegel(kontext.principal, user).catch(() => () => false);
      const aktion = typeof kontext.args.action === 'string' ? kontext.args.action : undefined;
      if (!erlaubt(aktion)) kontext.antwort = { success: false, error: 'intern_nicht_freigegeben',
        message: 'Für intern ist eine berechtigte Kennung oder ein geprüfter User-Zugang erforderlich.' };
    }
    // P10-T90: Zwangs-Pin VOR dem Handler (REST und stdio). Sperre = nur DIESER Aufruf wird abgelehnt (kontext.antwort), kein Zustand
    // wird veraendert (offene Plaene/Ops/Reservierungen bleiben). Hinweise kommen ueber die Hinweisquellen-Registry (Quelle zwangs_pin).
    const zpAufrufer = zwangsPinAufrufer(kontext.principal);
    const zpProjekt = typeof kontext.args.project === 'string' && kontext.args.project ? kontext.args.project : kontext.principal?.project ?? null;
    const zpAktion = typeof kontext.args.action === 'string' ? kontext.args.action : undefined;
    if (!kontext.antwort) {
      // Pflicht-Tags an Memories nur User/Koordinator (sonst Selbst-Freischaltung per memory update/write/delete).
      const schutz = await pruefePflichtTagSchutz({ tool, action: zpAktion, args: kontext.args, project: zpProjekt,
        legacyAgent: !kontext.principal && typeof kontext.args.agent_id === 'string' ? kontext.args.agent_id : null });
      if (schutz) kontext.antwort = schutz;
      else {
        const zp = await pruefeZwangsPin({ tool, action: zpAktion, args: kontext.args, project: zpProjekt, aufrufer: zpAufrufer,
          herkunft: herkunftVon(optionen) ?? null });
        if (zp?.sperre) kontext.antwort = zp.sperre;
      }
    }
    let ergebnis = await arbeit(kontext);
    // P10-T90: memory(read|read_with_code) mit Ausweis quittiert gepinnte Pflicht-Memories fuer diesen Lauf + Kontext.
    if (tool === 'memory' && zpAufrufer && !kontext.antwort && (kontext.args.action === 'read' || kontext.args.action === 'read_with_code')
      && zwangsPinAntwortErfolgreich(ergebnis)) {
      await quittiereZwangsPinLesen({ project: zpProjekt, aufrufer: zpAufrufer, namen: kontext.args.name, id: kontext.args.id });
    }
    // P22-T50: index_stats(sitzung:'fortsetzung') mit Ausweis -> Verweis auf chat(anmelden).
    // P22-T131: Hinweistexte (Sitzung, nur-token) bei Schalter agent_kennung_werbung EIN mit agent_kennung.
    const kennungTexte = (kontext.sitzung_hinweis || kontext.angabe_hinweis)
      && await leseAgentKennungWerbung(kontext.principal?.project ?? null);
    if (kennungTexte) {
      if (kontext.sitzung_hinweis) kontext.sitzung_hinweis = textMitAgentKennung(kontext.sitzung_hinweis);
      if (kontext.angabe_hinweis) kontext.angabe_hinweis = textMitAgentKennung(kontext.angabe_hinweis);
    }
    if (kontext.sitzung_hinweis) ergebnis = haengeAusweisHinweiseAn(ergebnis, kontext.sitzung_hinweis, 'ausweis_sitzung_hinweis');
    // P22-T55: agent_id/role mit Ausweis mitgegeben -> kurzer Hinweis (je Lauf einmal, abweichende Werte ignoriert).
    if (kontext.angabe_hinweis) ergebnis = haengeAusweisHinweiseAn(ergebnis, kontext.angabe_hinweis, 'ausweis_hinweis');
    // P22-T79: Lenkhinweis des Main (interner Bereich ohne Projektdaten).
    if (kontext.main_hinweis) ergebnis = haengeAusweisHinweiseAn(ergebnis, kontext.main_hinweis, MAIN_HINWEIS_FELD);
    // P22-T277 (Debug): die Berechtigung kam ueber koordinator_projektverwaltung.
    if (kontext.berechtigung_weg) ergebnis = haengeAusweisHinweiseAn(ergebnis, kontext.berechtigung_weg, BERECHTIGUNG_WEG_FELD);
    // P22-T44: Visum-/Einwanderungsanzeige (einmal je Lauf und bei Aenderung) an die fertige Antwort beider Transporte.
    return kontext.ausweis_hinweise?.length ? haengeAusweisHinweiseAn(ergebnis, kontext.ausweis_hinweise) : ergebnis;
  });
}
/** P10-T90: Aufrufer fuer den Zwangs-Pin aus dem geprueften Ausweis (ohne Ausweis null = nur Hinweis). */
function zwangsPinAufrufer(p: AgentTokenAnmeldung | undefined): ZwangsPinAufrufer | null {
  return p ? { identity_id: p.identitaet.id, agent_id: p.agent_id, lauf_id: p.lauf_id ?? null, context_epoch: p.context_epoch, modell: p.modell ?? null } : null;
}
function setzeAufrufPrincipal(p: AgentTokenAnmeldung): void {
  const k = aktuellerAgentAufruf();
  if (k) k.principal = agentPrincipalAusAnmeldung(p);
}

export interface AgentToolKontext {
  aktiv: boolean;
  args: Record<string, unknown>;
  principal?: AgentTokenAnmeldung;
  antwort?: Record<string, unknown>;
  /** P22-T13: nur bei Tokenaufrufen gesetzt */
  bestaetigt?: BestaetigterAufrufKontext;
  /** P22-T44: Anzeige Visa/Einwanderungen (Feld ausweis_projekte_hinweis, mitAgentToolAufruf haengt es an). */
  ausweis_hinweise?: string[];
  /** P22-T50: Verweis auf chat(anmelden) bei index_stats(sitzung:'fortsetzung') mit Ausweis (Feld ausweis_sitzung_hinweis). */
  sitzung_hinweis?: string;
  /** P22-T55: Hinweis 'nur token mitgeben' (Feld ausweis_hinweis), je Lauf einmal. */
  angabe_hinweis?: string;
  /** P22-T79: Lenkhinweis des Main im internen Bereich (Feld main_hinweis). */
  main_hinweis?: string;
  /** P22-T277: Debugfeld berechtigung_weg (Wert koordinator_projektverwaltung), wenn der Aufruf ueber diesen Weg kam. */
  berechtigung_weg?: string;
  /**
   * P22-T155: nur bei Abweisung ohne geprueften Principal (z. B. unbekannter_parameter vor der Ausweispruefung): Absender
   * lesend aus dem mitgegebenen Ausweis, ausschliesslich fuer das Audit (logToolCall absender). Keine Rechte, kein Lauf.
   */
  absender?: AusweisAbsender;
}
/**
 * P22-T155: Absender fuer das Audit einer Abweisung aus agent_kennung/token bzw. Transportausweis, nur lesend. Widerspruechliche
 * Angaben (agent_kennung != token) -> null (kein Absender geraten). Zaehlt nicht in agentKennungDiagnose.
 */
export async function absenderFuerAbweisung(eingabe: Record<string, unknown>, transportToken?: string): Promise<AusweisAbsender | null> {
  const hatKennung = Object.hasOwn(eingabe, AGENT_KENNUNG_FELD), hatToken = Object.hasOwn(eingabe, 'token');
  if (hatKennung && hatToken && eingabe[AGENT_KENNUNG_FELD] !== eingabe.token) return null;
  const roh = hatKennung ? eingabe[AGENT_KENNUNG_FELD] : hatToken ? eingabe.token : transportToken;
  return absenderAusAusweis(typeof roh === 'string' ? roh : null);
}
/** P22-T55: je Lauf (und je Satz abweichender Felder) einmal gezeigt; Prozessspeicher, begrenzt. */
const ANGABE_HINWEIS_GEZEIGT = new Set<string>();
function ausweisAngabeHinweis(p: AgentTokenAnmeldung, s: Selbstangaben): string | null {
  const felder = [...s.ids.map(x => x.feld), ...(s.rolle ? [s.rolle.feld] : [])];
  if (!felder.length) return null;
  const abweichend = selbstKonflikte({ agent_id: p.agent_id, rolle: p.rolle }, s).sort();
  const schluessel = `${p.lauf_id ?? p.identitaet.id + ':' + p.context_epoch}|${abweichend.join(',')}`;
  if (ANGABE_HINWEIS_GEZEIGT.has(schluessel)) return null;
  if (ANGABE_HINWEIS_GEZEIGT.size > 5000) ANGABE_HINWEIS_GEZEIGT.clear();
  ANGABE_HINWEIS_GEZEIGT.add(schluessel);
  return `${TEXT_AUSWEIS_NUR_TOKEN} Du bist ${p.agent_id}.`
    + (abweichend.length ? ` Abweichende Angabe ignoriert (${abweichend.join(', ')}), kein Fehler.` : '');
}
/** P22-T50 (User 19.10.): mit Ausweis gibt es keine Fortsetzung - jede Anmeldung ist eine Neuanmeldung. */
const TEXT_AUSWEIS_KEINE_FORTSETZUNG = 'Mit Kennung gibt es keine Fortsetzung: Start, Neustart, Compaction und Kontextverlust = '
  + 'chat(action:"anmelden", token) (jede Anmeldung ist eine Neuanmeldung). index_stats hat keinen neuen Lauf begonnen.';
/**
 * P22-T50 Nachtrag (User): EIGENE offene files-Plaene der Identitaet (status open = weder committed noch cancelled/abgelaufen)
 * aus dem Zeitfenster anmeldung_plaene_minuten (Ausweis-Frist, projekt > global > Standard 30) als EINE Zeile. Fremde und
 * aeltere Plaene nicht; keiner offen -> null (Zeile entfaellt). Lesefehler -> null.
 */
async function eigenePlaeneZeile(p: AgentTokenAnmeldung): Promise<string | null> {
  try {
    const { leseAusweisFristen } = await import('./agent-ausweis-fristen.js');
    // P22-T287 S4: Fenster je Identitaet (ausdrueckliches Ziel = die sich anmeldende Identitaet).
    const fenster = (await leseAusweisFristen(p.project, { ziel: { identity_id: p.identitaet.id } })).fristen.anmeldung_plaene_minuten;
    const r = await getPool().query<{ id: string; min: number }>(
      `SELECT id::text AS id, FLOOR(EXTRACT(EPOCH FROM (NOW() - created_at)) / 60)::int AS min FROM file_batch_plans
        WHERE project=$1 AND status='open' AND created_at > NOW() - ($4::int * INTERVAL '1 minute')
          AND (owner_identity_id=$2 OR (owner_identity_id IS NULL AND owner_agent_id=$3))
        ORDER BY created_at DESC LIMIT 10`, [p.project, p.identitaet.id, p.agent_id, fenster.wert]);
    if (!r.rows.length) return null;
    return `Eigene offene files-Plaene (letzte ${fenster.wert} Min): ${r.rows.map((z) => `${z.id} (${z.min} Min)`).join(', ')}`
      + ' - pruefen: files(action:"plan_status", plan_id); dann commit/cancel/plan_update.';
  } catch { return null; }
}
/** P22-T50: Abloesung des vorigen Laufs als hoechstens eine Zeile (statt fortsetzung.letzter_lauf). Lesefehler -> keine Zeile. */
async function abloesungsZeile(p: AgentTokenAnmeldung): Promise<string | null> {
  if (!p.lauf_id) return null;
  try {
    const r = await getPool().query<{ id: string }>(
      'SELECT id FROM agent_identitaet_laeufe WHERE identity_id=$1 AND abgeloest_durch=$2 ORDER BY context_epoch DESC LIMIT 1',
      [p.identitaet.id, p.lauf_id]);
    return r.rows[0] ? `Vorheriger Lauf ${r.rows[0].id.slice(0, 8)} abgeloest.` : null;
  } catch { return null; }
}
function feld(a: Record<string, unknown>, k: string): string | undefined {
  return typeof a[k] === 'string' && a[k] !== '' ? a[k] as string : undefined;
}
function bezeuge(a: Record<string, unknown>, k: string, v: unknown, erlaubt?: Set<string>): void {
  // Deklarierte Felder ueberleben Fachadapter-Spreads; interne Rollen bleiben nur fuer Hooks sichtbar.
  Object.defineProperty(a, k, { value: v, enumerable: Object.hasOwn(a, k) || (k !== 'role' && erlaubt?.has(k) === true), writable: true, configurable: true });
}
/** P22-T55 (User 19.10.): der Ausweis wird NICHT mehr maskiert - principal.ausweis ist der Klartext-Wert (derselbe wie token). */
function zeigePrincipal(p: AgentTokenAnmeldung, ausweis?: string): Record<string, unknown> {
  return { identity_id: p.identitaet.id, agent_id: p.agent_id, project: p.project,
    rolle: p.rolle, modell: p.modell, context_epoch: p.context_epoch,
    ...('lauf_id' in p ? { lauf_id: p.lauf_id } : {}), ...(ausweis ? { ausweis, kennung: ausweis } : {}) };
}
/**
 * P22-T43 (B2): wirksamer Ausweis-Schalter fuer Antworten (token_identitaet_aus, chat(identitaet)). freigegeben ist exakt
 * ausweisTokenAktiv (Ausweis-Kern ODER alter Einzelschalter). quelle/bis kommen aus der WIRKSAMEN Quelle: Kern (standard |
 * intern | produkt-schalter | altschalter) bzw. bei Freigabe nur durch den alten Einzelschalter 'altschalter'/'altschalter-intern'
 * mit dessen bis. Der alte Einzelschalter token_identitaet steht nur noch als Detail unter alt_schalter. Aendert keinen Schalter.
 */
export interface WirksamerAusweisSchalter {
  freigegeben: boolean;
  quelle: AusweisKernStand['quelle'] | 'altschalter-intern';
  bis: string | null;
  letzter_fehler: string | null;
  project: string | null;
  ausweis_kern: { aktiv: boolean; quelle: AusweisKernStand['quelle']; agent_bezug_modus: AusweisKernStand['agent_bezug_modus'] };
  alt_schalter: { freigegeben: boolean; quelle: 'standard' | 'intern'; bis: string | null };
}
async function wirksamerAusweisSchalter(project: string | null, token?: string): Promise<WirksamerAusweisSchalter> {
  const kern = await leseAusweisKernFuerToken(token, project);
  const alt = await leseTokenIdentitaetSchalter();
  const nurAlt = !kern.aktiv && alt.freigegeben;
  return {
    freigegeben: kern.aktiv || alt.freigegeben,
    quelle: nurAlt ? (alt.quelle === 'intern' ? 'altschalter-intern' : 'altschalter') : kern.quelle,
    bis: nurAlt ? alt.bis : null,
    letzter_fehler: kern.letzter_fehler ?? (nurAlt ? alt.letzter_fehler : null),
    project: kern.project,
    ausweis_kern: { aktiv: kern.aktiv, quelle: kern.quelle, agent_bezug_modus: kern.agent_bezug_modus },
    alt_schalter: { freigegeben: alt.freigegeben, quelle: alt.quelle, bis: alt.bis },
  };
}

/**
 * P22-T155: Abweisungen ohne geprueften Principal (unbekannter_parameter, token_identitaet_aus, agent_token_fremdes_projekt ...)
 * bekommen fuer das Audit den Absender aus dem Ausweis (nur lesend). Die Pruefreihenfolge des Kerns bleibt unveraendert.
 */
export async function bereiteAgentToolAufrufVor(
  tool: string, eingabe: Record<string, unknown>, serverInstanceId: string, transportToken?: string, erlaubteParameter?: Set<string>,
  optionen?: AgentToolAufrufOptionen,
): Promise<AgentToolKontext> {
  if (accountsErzwungen()) {
    const ausweis = Object.hasOwn(eingabe, 'agent_kennung') ? feld(eingabe, 'agent_kennung')
      : Object.hasOwn(eingabe, 'token') ? feld(eingabe, 'token') : transportToken;
    if (!ausweis || (transportToken !== undefined && transportToken !== ausweis) ||
        (Object.hasOwn(eingabe, 'token') && eingabe.token !== ausweis) ||
        !(await ausweisPasstZumAccount(ausweis))) {
      return { aktiv: true, args: {}, antwort: { success: false, error: 'ausweis_account_verboten',
        message: 'Eine Kennung des angemeldeten Kontos ist erforderlich.' } };
    }
  }
  // P22-T334 K10 (Schalter aufruf_hilfen, Std AUS): Projektname ohne Gross-/Kleinschreibung aufloesen, BEVOR Heimat/Visum/Main-Sicht
  // geprueft werden (Befund: Main 01.11. 'siedler-realoadet' -> projekt_unbekannt). Hinweis im Feld ausweis_projekte_hinweis.
  const { loeseProjektnameAuf } = await import('./agenten-anlage-hilfen.js');
  const aufgeloest = await loeseProjektnameAuf(eingabe.project);
  if (aufgeloest) eingabe = { ...eingabe, project: aufgeloest.project };
  const k = await bereiteAgentToolAufrufVorKern(tool, eingabe, serverInstanceId, transportToken, erlaubteParameter, optionen);
  if (aufgeloest) k.ausweis_hinweise = [...(k.ausweis_hinweise ?? []), aufgeloest.hinweis];
  if (k.antwort?.success === false && !k.principal && !k.absender) {
    const a = await absenderFuerAbweisung(eingabe, transportToken);
    if (a) k.absender = a;
  }
  return k;
}
/** Fehlermeldungen enthalten ausschliesslich feste Codes, niemals Zugangswerte/DB-Fehler. */
async function bereiteAgentToolAufrufVorKern(
  tool: string, eingabe: Record<string, unknown>, serverInstanceId: string, transportToken?: string, erlaubteParameter?: Set<string>,
  optionen?: AgentToolAufrufOptionen,
): Promise<AgentToolKontext> {
  // P22-T131: agent_kennung (neuer Name) -> internes Feld token; Widerspruch beider Namen vor jeder Pruefung/Nebenwirkung ablehnen.
  const kennung = normalisiereAgentKennung(eingabe);
  if (kennung.fehler) {
    return { aktiv: true, args: { ...kennung.eingabe },
      antwort: { success: false, error: kennung.fehler, message: TEXT_AGENT_KENNUNG_WIDERSPRUCH } };
  }
  eingabe = kennung.eingabe;
  if (tool === 'intern' && transportToken !== undefined && Object.hasOwn(eingabe, 'token') && eingabe.token !== transportToken) {
    return { aktiv: true, args: {},
      antwort: { success: false, error: 'intern_nicht_freigegeben', message: 'Die Kennung muss zur MCP-Verbindung gehören.' } };
  }
  const bezug = aktuellerAgentAufruf()?.bezug ?? await leseAgentBezugModus();
  const args = { ...eingabe };
  const token = Object.hasOwn(eingabe, 'token') ? feld(eingabe, 'token') : transportToken;
  // P18-T109: code_intel/asset_intel mit project="rev-…" (Schalter reverse_intel_abruf): der Ausweis wird wie beim reverse-Tool
  // in seiner Heimat geprüft (kein Visum, kein Fremdprojekt); die Reverse-ID bleibt das Ziel des Handlers.
  if (token && (tool === 'code_intel' || tool === 'asset_intel')) {
    const { istReverseIntelZiel, bezeugeReverseIntelZiel } = await import('./intel-reverse-weiche.js');
    const reverseId = feld(eingabe, 'project');
    if (reverseId && await istReverseIntelZiel(reverseId)) {
      const heimat = await ausweisProjekt(token);
      if (heimat) {
        const k = await bereiteAgentToolAufrufVor(tool, { ...eingabe, project: heimat }, serverInstanceId, transportToken, erlaubteParameter, optionen);
        // Abnahme R1: Zeuge der Reverse-Autorisierung; die Weiche lehnt danach ab statt in den Projektpfad zu fallen.
        if (!k.antwort) k.args = bezeugeReverseIntelZiel({ ...k.args, project: reverseId }, reverseId);
        return k;
      }
    }
  }
  // W12 V7: Lesepunkt = Ausweis-Kern ODER alter Einzelschalter (siehe ausweisTokenAktiv); Antwortform wie bisher.
  // P22-T50: project '*' (jev abwesend: alle Projekte) ist nie ein Projekt - kein Fremdprojekt, kein Visum, kein Onboarding.
  const alleProjekte = feld(eingabe, 'project') === '*';
  const projektHinweis = alleProjekte ? null : feld(eingabe, 'project') ?? null;
  // P22-T44: Ausweis + project eines ANDEREN Projekts als der Heimat -> bei Produkt-Schalter 'mehrprojekt' (Stand der Heimat)
  // Visum/Arbeitsfreigabe statt Abweisung. Anmelde-/Identitaetsaktionen bleiben Heimataktionen. Schalter AUS = Bestand.
  const aktionRoh = feld(eingabe, 'action');
  // User-Entscheidung 44dc299e: das reverse-Tool (globale Reverse-Bibliothek, eigenes Zugriffsmodell ueber Bindungen; project = Projekt
  // der Bindung) ist von Visum/Arbeitsfreigabe ausgenommen und verhaelt sich mit Ausweis wie bisher.
  const fremdKandidat = !!token && !!projektHinweis && tool !== 'reverse'
    && !(tool === 'chat' && ['anmelden', 'register', 'identitaet', 'koordinator_liste'].includes(aktionRoh ?? ''));
  const heimatDesAusweises = fremdKandidat ? await ausweisProjekt(token) : null;
  const desktopKontoRolle = tool === 'specialist' && token && projektHinweis && heimatDesAusweises && heimatDesAusweises !== projektHinweis
    ? await (await import('./desktop-konto.js')).desktopStartKontoRolle(token,projektHinweis,aktionRoh,eingabe) : null;
  // P22-T79: der Main (Rolle main im internen Bereich) liest jedes User-Projekt, unabhaengig von mehrprojekt (Schalter
  // main_lesezugriff, Standard EIN); Zugang dort immer nur Visum.
  const mainLesend = !!heimatDesAusweises && heimatDesAusweises === HAUPTAGENT_PROJEKT && heimatDesAusweises !== projektHinweis
    && (desktopKontoRolle === 'main' || ((await leseMainSchalter(MAIN_LESEZUGRIFF_FUNKTION)).aktiv && !!(await mainIdentitaetDesAusweises(token))));
  // P22-T277: ein Koordinator mit persoenlichem Ausweis verwaltet jedes Projekt B (ausser synapse/Hauptagent-Bereich) - nur die
  // Positivliste, Schalter koordinator_projektverwaltung (global, Standard AUS), unabhaengig von mehrprojekt, ohne Visum-Umweg.
  const globalKandidat = heimatDesAusweises === 'synapse' && heimatDesAusweises !== projektHinweis
    && await synapseKoordinatorGlobalAktiv(await koordinatorIdentitaetDesAusweises(token).then(
      p => p && { project: p.project, rolle: 'koordinator' }));
  const koordVerwaltung = !mainLesend && !!heimatDesAusweises && !!projektHinweis && heimatDesAusweises !== projektHinweis
    && (globalKandidat || desktopKontoRolle === 'koordinator' || (koordinatorVerwaltungErlaubt(tool, aktionRoh) && !istKoordinatorVerwaltungAusgenommen(projektHinweis)
    && await koordinatorVerwaltungAktiv() && !!(await koordinatorIdentitaetDesAusweises(token))));
  const fremdProjekt = heimatDesAusweises && heimatDesAusweises !== projektHinweis
    && (mainLesend || koordVerwaltung || (await leseMehrprojektSchalter(heimatDesAusweises)).aktiv) ? projektHinweis : null;
  // P22-T79 (Befund d93b8a2e): Agenten-Verwaltung des Main in B (Positivliste, Schalter main_agentenverwaltung, Standard AUS).
  const mainVerwaltung = mainLesend && (desktopKontoRolle === 'main' || (mainVerwaltungErlaubt(tool, aktionRoh) && await mainVerwaltungAktiv()));
  // P22-T43 (B2): Anzeige aus der WIRKSAMEN Quelle; freigegeben unveraendert = ausweisTokenAktiv (Kern ODER Altschalter).
  // P22-T44: im fremden Projekt gilt der Stand der Heimat.
  const schalter = await wirksamerAusweisSchalter(fremdProjekt ? heimatDesAusweises : projektHinweis, token);
  const anmeldungAn = (): Promise<boolean> => ausweisAnmeldungAktiv(projektHinweis);

  delete args.token;
  const basis: AgentToolKontext = { aktiv: schalter.freigegeben, args };
  const action = feld(args, 'action');
  if (!schalter.freigegeben) {
    if (Object.hasOwn(eingabe, 'token') || !!transportToken || (tool === 'chat' && ['anmelden', 'identitaet'].includes(action ?? ''))) {
      // P22-T43 (D9): gehoert der Ausweis zu einem ANDEREN Projekt als dem angefragten, kommt unabhaengig vom Schalter
      // agent_token_fremdes_projekt (wie bei EIN aus pruefeAgentToken). Nur die Meldung; abgelehnt wird wie bisher.
      const eigenesProjekt = token ? await ausweisProjekt(token) : null;
      basis.antwort = eigenesProjekt && projektHinweis && eigenesProjekt !== projektHinweis
        ? { success: false, error: 'agent_token_fremdes_projekt',
          message: `Die Agenten-Kennung gilt nur für ihr eigenes Projekt, nicht fuer "${projektHinweis}". Nichts wurde ausgefuehrt.` }
        : { success: false, error: 'token_identitaet_aus', schalter,
          message: `Die Agenten-Kennung ist ${schalter.project ? `in Projekt "${schalter.project}"` : 'ohne Projektangabe'} nicht wirksam`
            + ` (Agenten-Kennung ausgeschaltet, Quelle ${schalter.quelle}${schalter.letzter_fehler ? ', ' + schalter.letzter_fehler : ''}). Nichts wurde ausgefuehrt.` };
    }
    return basis;
  }
  // W12-B (P22-T25): Hinweisquellen registrieren, sobald der wirksame Schalter EIN ist (registriert/gedrosselt: sofort zurueck).
  await sichereW1bAnmeldungHinweise();
  // P22-T55: mit Ausweis sind agent_id/role wirkungslose Selbstangaben -> nie 'unbekannter_parameter' (nur ausweis_hinweis);
  // nicht deklarierte Exemplare fallen aus args, damit auch die Fachstrecke (PA-1 im Handler) sie nicht als unbekannt meldet.
  const pruefEingabe = token ? Object.fromEntries(Object.entries(eingabe).filter(([k]) => k !== 'agent_id' && k !== 'role')) : eingabe;
  if (token && erlaubteParameter) for (const k of ['agent_id', 'role']) if (!erlaubteParameter.has(k)) delete args[k];
  const parameterBefund = erlaubteParameter ? pruefeUnbekannteParameter(tool, erlaubteParameter, pruefEingabe) : null;
  if (parameterBefund) {
    basis.antwort = { success: false, error: 'unbekannter_parameter', tool,
      unbekannte_parameter: parameterBefund.unbekannt, message: parameterBefund.meldung };
    return basis;
  }
  // P22-T13 Paket B (K3C): tokenfreie Koordinatorliste (der Anmeldende ist noch kein Koordinator).
  if (tool === 'chat' && action === 'koordinator_liste' && await anmeldungAn()) {
    try { basis.antwort = await koordinatorListeAntwort(feld(args, 'project') ?? ''); }
    catch { basis.antwort = { success: false, error: 'koordinator_liste_fehlgeschlagen' }; }
    return basis;
  }
  try {
    if ((Object.hasOwn(eingabe, 'token') || transportToken !== undefined) && !token) throw new AgentIdentitaetFehler('agent_token_ungueltig');
    // Bestehende PC-/CLI-Legacy-Sitzungen bleiben auch bei ID-Modus auf ihrem alten Pfad.
    // Keine Adoption einer Token-Sitzung und keine Identitaetsanlage fuer Alt-Agenten.
    if (bezug.modus !== 'alt' && !token && !Object.hasOwn(eingabe, 'token')) {
      const legacyId = tool === 'chat' && action === 'register' ? feld(args, 'id') : feld(args, 'agent_id');
      const project = feld(args, 'project');
      if (legacyId && project) {
        const legacy = await getPool().query(
          'SELECT 1 FROM agent_sessions WHERE id=$1 AND project=$2 AND identity_id IS NULL', [legacyId, project]);
        if (legacy.rows.length) {
          const k = aktuellerAgentAufruf();
          if (k) k.principal = { art: 'legacy', project, agent_id: legacyId };
          return basis;
        }
      }
    }
    // P22-T16: Der Freigabeschalter macht Legacy-Aufrufe nicht ausweispflichtig.
    // Nur eine explizit beanspruchte Token-Identitaet im Projekt braucht ihren Ausweis.
    // Gleichnamige echte Legacy-Sitzungen behalten in beide/neu ihren eigenen Pfad.
    if (!token && !(tool === 'chat' && ['register', 'anmelden', 'identitaet'].includes(action ?? ''))) {
      const legacyId = feld(args, 'agent_id'), project = feld(args, 'project');
      if (legacyId && project) {
        const tokenName = await getPool().query(
          'SELECT 1 FROM agent_identitaeten WHERE project=$1 AND agent_id=$2 LIMIT 1', [project, legacyId]);
        if (tokenName.rows.length) throw new AgentIdentitaetFehler('agent_token_fehlt');
        const k = aktuellerAgentAufruf();
        if (k) k.principal = { art: 'legacy', project, agent_id: legacyId };
      }
      return basis;
    }
    // Explizite Token-Erstanmeldung. Selbstauskunft verleiht keine Rechte.
    if (tool === 'chat' && action === 'register' && !token) {
      const id = feld(args, 'id'), project = feld(args, 'project');
      if (!id || !project || /^user$/i.test(id)) throw new AgentIdentitaetFehler('identitaet_parameter_ungueltig');
      // P22-T13 Paket B: bei EIN zuerst Standardanmeldung (Legacy) mit additivem Schattenprofil statt sofortigem Token (K3B);
      // der erste Koordinator eines Projekts bekommt ohne Anfangstoken sein Profil (K3C). AUS: 'token' = t109.
      const weg = await waehleRegisterWeg(project, id);
      if (weg === 'legacy') {
        const k = aktuellerAgentAufruf();
        if (k) k.principal = { art: 'legacy', project, agent_id: id };
        return basis;
      }
      let ausgabeToken: string;
      if (weg === 'erster') {
        try {
          ausgabeToken = (await legeErstenKoordinatorAusgabe(project,
            'User-Auftrag: Anmeldung als Koordinator im Projekt (chat register, erster Koordinator)', feld(args, 'model'))).token;
        } catch (fehler) {
          if (!(fehler instanceof AnmeldungsFehler && fehler.code === 'koordinator_vorhanden')) throw fehler;
          const k = aktuellerAgentAufruf();
          if (k) k.principal = { art: 'legacy', project, agent_id: id };
          return basis;
        }
      } else {
        ausgabeToken = (await stelleAgentTokenAus({ project, name: id, modell_selbstauskunft: feld(args, 'model') }, undefined, bezug)).token;
      }
      const p = await meldeAgentMitTokenAn(ausgabeToken, project, bezug);
      if (await anmeldungAn()) await merkeHerkunftsort(p.lauf_id, herkunftVon(optionen));
      basis.principal = p;
      setzeAufrufPrincipal(p);
      bezeuge(args, 'agent_id', p.agent_id, erlaubteParameter); bezeuge(args, 'project', p.project, erlaubteParameter); bezeuge(args, 'role', p.rolle, erlaubteParameter);
      const session = bezug.modus === 'alt'
        ? await registerAgent(p.agent_id, p.project, p.modell ?? undefined, feld(args, 'cutoff_date'))
        : { id: p.agent_id, project: p.project, model: p.modell, status: 'active', identity_id: p.identitaet.id };
      const agentOnboarding = await holeAgentOnboarding({ project: p.project, agentId: p.agent_id,
        role: p.rolle, serverInstanceId, explizit: true });
      basis.antwort = { success: true, ...session, action: 'register', token: ausgabeToken,
        principal: zeigePrincipal(p, ausgabeToken), agentOnboarding };
      return basis;
    }
    if (!token) {
      // P22-T131: Fehlertext nennt agent_kennung nur bei Schalter agent_kennung_werbung EIN (Fehlercode bleibt).
      basis.antwort = { success: false, error: 'agent_token_fehlt',
        message: await kennungsText(TEXT_AGENT_TOKEN_FEHLT, feld(args, 'project') ?? null) };
      return basis;
    }
    // P22-T13 K16.1: Herkunft der Angaben. Vorbelegte Selbstfelder gehoeren nicht zum Konfliktvergleich.
    const strikt = (await leseW1bSchalter('durchsetzung')).freigegeben;
    const explizit = optionen?.originalArgs ?? eingabe;
    const vorbelegungIgnoriert: string[] = [];
    if (strikt) {
      for (const f of optionen?.vorbelegt ?? []) {
        if (feldBedeutung(tool, action, f) === 'fach' || Object.hasOwn(explizit, f)) continue;
        delete args[f];
        vorbelegungIgnoriert.push(f);
      }
    }
    // K16.5: widerspruechliche Ausweise (Argument vs. Transport) vor jeder Nebenwirkung ablehnen.
    // Nur lesend ueber den Hash; keine Tokenwerte in der Antwort.
    if (strikt && Object.hasOwn(eingabe, 'token') && transportToken && token !== transportToken) {
      const r = await getPool().query<{ identity_id: string }>(
        'SELECT identity_id FROM agent_identitaet_tokens WHERE token_offen = ANY($1::text[]) AND widerrufen_am IS NULL',
        [[token, transportToken]]);
      if (r.rows.length < 2 || new Set(r.rows.map(z => z.identity_id)).size !== 1) {
        basis.antwort = { success: false, error: 'ausweis_konflikt',
          message: 'Mitgesendete und konfigurierte Agenten-Kennung bezeichnen nicht dieselbe Identitaet; nichts wurde ausgefuehrt.' };
        return basis;
      }
    }
    // P22-T55 (User 19.10.): mit Ausweis zaehlt NUR die Ausweis-Identitaet. Selbstangaben (agent_id/role/Absender-Aliasse) werden
    // in BEIDEN Modi ignoriert und nur als Hinweis gemeldet (ausweis_hinweis) - kein identitaet_konflikt mehr, kein Abbruch.
    const selbst = sammleSelbstangaben(tool, action, explizit, erlaubteParameter);
    // P22-T44: im fremden Projekt kein Sitzungssignal (Lauf/Sitzung gehoeren der Heimat); der Ausweis wird ohne Projekt geprueft.
    if (fremdProjekt && tool === 'admin' && action === 'index_stats') delete args.sitzung;
    // P22-T50: mit Ausweis ist index_stats(sitzung:'fortsetzung') kein Sitzungssignal mehr (kein neuer Lauf, keine Epoch);
    // die Antwort verweist auf chat(anmelden). Mit onboarding:true bleibt das volle Onboarding als Nachschlagen erhalten.
    // P22-T52: volles Onboarding mit Ausweis OHNE fortsetzung-Parameter nachschlagen: index_stats(onboarding:true) ohne sitzung
    // laeuft intern wie sitzung:'fortsetzung' + onboarding:true (kein neuer Lauf, keine Epoch), ohne Verweis-Hinweis.
    const nachschlagen = !fremdProjekt && tool === 'admin' && action === 'index_stats' && args.onboarding === true
      && (args.sitzung === undefined || args.sitzung === null || args.sitzung === '');
    if (nachschlagen) args.sitzung = 'fortsetzung';
    const ausweisFortsetzung = !nachschlagen && tool === 'admin' && action === 'index_stats' && String(args.sitzung) === 'fortsetzung';
    if (ausweisFortsetzung) {
      basis.sitzung_hinweis = TEXT_AUSWEIS_KEINE_FORTSETZUNG;
      if (args.onboarding !== true) delete args.sitzung;
    }
    const sitzungsSignal = tool === 'admin' && action === 'index_stats' && String(args.sitzung) === 'neu';
    const anmeldung = (tool === 'chat' && (action === 'anmelden' || action === 'register')) || sitzungsSignal;
    const tokenProjekt = fremdProjekt || alleProjekte ? undefined : feld(args, 'project');
    const p = anmeldung ? await meldeAgentMitTokenAn(token, alleProjekte ? undefined : feld(args, 'project'), bezug)
      : await pruefeAgentToken(token, tokenProjekt, bezug);
    const global = !anmeldung && (fremdProjekt
      ? globalKandidat && p.project === 'synapse' && p.rolle === 'koordinator'
      : await synapseKoordinatorGlobalAktiv(p));
    if (globalKandidat && !global) return { ...basis, antwort: { success: false, error: 'recht_fehlt' } };
    const aufrufRecht = aktuellerAgentAufruf();
    if (global && aufrufRecht) {
      aufrufRecht.synapse_koordinator_global = fremdProjekt ?? p.project;
      basis.berechtigung_weg = SYNAPSE_KOORDINATOR_GLOBAL;
    }
    // W12-B (P22-T25, V5): aktiven Lauf + Identitaets-Sitzung sichern (erster Token-Aufruf ohne anmelden -> 'implizit',
    // Legacy-Ursprung -> 'uebernahme' mit Bruecke). Nur bei wirksamem Ausweis-Kern; Fehler lassen den Aufruf unberuehrt.
    await sichereLaufFuerAufruf(p, anmeldung ? 'anmelden' : null);
    if (tool === 'chat' && action === 'anmelden') await merkeCcSend(p.identitaet.id, p.lauf_id, args);
    basis.principal = p;
    const angabeHinweis = ausweisAngabeHinweis(p, selbst);
    if (angabeHinweis) basis.angabe_hinweis = angabeHinweis;
    let fremd: FremdprojektStand | null = null;
    if (fremdProjekt) {
      // P22-T44: Eintrag/Zugang in B (frei | visum | arbeitsfreigabe). Danach arbeitet der Agent in B im Legacy-Namensraum von B
      // (wie Legacy heute); der Profilzuschnitt seiner Heimat-Identitaet gilt weiter (Gate unten mit p).
      if ((mainLesend || koordVerwaltung) && !desktopKontoRolle) {
        const projekte = await sichtbareUserProjekte();
        if (!projekte.includes(fremdProjekt) && !(global && fremdProjekt === HAUPTAGENT_PROJEKT)) {
          basis.antwort = mainProjektUnbekannt(fremdProjekt, projekte);
          return basis;
        }
      }
      try {
        fremd = await sichereFremdprojektZugang({ identity_id: p.identitaet.id, heimat: p.project, project: fremdProjekt, lauf_id: p.lauf_id,
          nur_lesen: mainLesend || koordVerwaltung });
      } catch {
        basis.antwort = { success: false, error: 'fremdprojekt_nicht_pruefbar', project: fremdProjekt,
          message: `Der Zugang zum Projekt "${fremdProjekt}" konnte nicht geprueft werden; nichts wurde ausgefuehrt.` };
        return basis;
      }
      const k = aktuellerAgentAufruf();
      if (k) {
        // P22-T79: bei Agenten-Verwaltung bleibt der Principal die Main-Identitaet (die Fachdienste pruefen sie mit main_verwaltung).
        // P22-T277: ebenso bei der Projektverwaltung durch einen fremden Koordinator (die Fachdienste pruefen koordinator_verwaltung).
        k.principal = mainVerwaltung || koordVerwaltung ? agentPrincipalAusAnmeldung(p) : { art: 'legacy', project: fremdProjekt, agent_id: p.agent_id };
        k.fremdprojekt = { project: fremdProjekt, heimat: p.project, zugang: fremd.zugang, identity_id: p.identitaet.id };
        k.main_verwaltung = mainVerwaltung ? fremdProjekt : null;
        k.koordinator_verwaltung = koordVerwaltung ? fremdProjekt : null;
        k.desktop_verwaltung = desktopKontoRolle ? fremdProjekt : null;
      }
      // Pflichtregeln von B einmal je Lauf: Onboarding-Nachweis des Namens in B vergessen -> das Bestands-Onboarding liefert sie.
      // P22-T79: nicht fuer den Main (er arbeitet in B nicht).
      if (fremd.regeln_neu && !mainLesend && !koordVerwaltung) await vergissOnboarding(fremdProjekt, p.agent_id).catch(() => 0);
    } else {
      setzeAufrufPrincipal(p);
    }
    // P22-T50: jev bekommt '*' unveraendert (alle Projekte); andere Tools mit '*' arbeiten in der Heimat.
    const zielProjekt = alleProjekte && tool === 'jev' ? '*' : fremdProjekt ?? p.project;
    // P22-T79: lesende Datenaufrufe des Main im internen Bereich (und seine Anmeldung) bekommen den Lenkhinweis mit Projektliste.
    if (!fremd && zielProjekt === HAUPTAGENT_PROJEKT && istMainPrincipal(p)
      && (anmeldung || (MAIN_DATEN_TOOLS.has(tool) && visumErlaubt(tool, action)))
      && (await leseMainSchalter(MAIN_LESEZUGRIFF_FUNKTION)).aktiv) {
      basis.main_hinweis = mainHinweisText(await sichtbareUserProjekte(), await mainVerwaltungAktiv());
    }
    // P22-T44: Anzeige Visa/Einwanderungen (einmal je Lauf und bei Aenderung), nur bei Schalter mehrprojekt der Heimat.
    try {
      // P22-T79: der Main bekommt statt der Visum-Anzeige (dort stuende 'frei = alles') den main_hinweis.
      if (tool !== 'reverse' && !mainLesend && !istMainPrincipal(p) && (await leseMehrprojektSchalter(p.project)).aktiv) {
        const h = await ausweisProjekteHinweis({ identity_id: p.identitaet.id, heimat: p.project, lauf_id: p.lauf_id });
        if (h) basis.ausweis_hinweise = h;
      }
    } catch { /* Anzeige ist Zugabe */ }
    basis.bestaetigt = { identity_id: p.identitaet.id, agent_id: p.agent_id, project: p.project, rolle: p.rolle,
      modell: p.modell, context_epoch: p.context_epoch, lauf_id: p.lauf_id,
      token_herkunft: Object.hasOwn(eingabe, 'token') ? 'argument' : 'transport', strikt,
      vorbelegung_ignoriert: vorbelegungIgnoriert, ...(fremd ? { ziel_project: fremd.project, zugang: fremd.zugang } : {}) };
    const aufruf = aktuellerAgentAufruf();
    if (aufruf) bestaetigteKontexte.set(aufruf, basis.bestaetigt);
    // t109: Abweichungen nur auditieren. Strikt sind Widersprueche bereits abgelehnt; nur die
    // Modell-Selbstbeobachtung bleibt auditierbar.
    // P22-T119: Schalter ausweis_zielmodell (Produkt, Std AUS) - Zielmodell-Felder nicht mehr mit dem Aufrufer-Modell ueberschreiben.
    let zielmodellAn = false;
    try { zielmodellAn = (await (await import('./agent-profil-schalter.js')).leseProfilProduktSchalter('ausweis_zielmodell', p.project)).aktiv; } catch { zielmodellAn = false; }
    const modellBezeugt = !zielmodellAn || feldBedeutung(tool, action, 'model') === 'selbst_beobachtung';
    const pruefFelder = strikt
      ? (feldBedeutung(tool, action, 'model') === 'selbst_beobachtung' ? ['model'] : [])
      : ['agent_id', 'role', ...(modellBezeugt ? ['model'] : [])];
    // P22-T331: Modell-Selbstauskunft dieses anmelden-Aufrufs sichern, bevor die Bezeugung args.model ueberschreibt.
    const anmeldeModellRoh: unknown = anmeldung ? args.model : undefined;
    const abweichungen: Record<string, { vorschlag: unknown; bezeugt: string | null }> = {};
    for (const k of pruefFelder) {
      const soll = k === 'agent_id' ? p.agent_id : k === 'role' ? p.rolle : p.modell;
      const vorschlag = args[k];
      if (vorschlag === undefined || vorschlag === soll) continue;
      if (k === 'model' && await gleichesRegistriertesModell(vorschlag,soll)) continue;
      abweichungen[k] = { vorschlag, bezeugt: soll };
    }
    if (Object.keys(abweichungen).length) await logToolCall({
      project: p.project, agentId: p.agent_id, source: 'token-identitaet', tool: 'chat',
      action: 'identitaet_abweichung', argsPreview: JSON.stringify(abweichungen), ok: false,
      error: 'selbstauskunft_weicht_ab',
    });
    if (!strikt) {
      // P22-T55: der Exaktfilter files.history.agent_id bleibt wie gesendet - vorher wurde dort die eigene Identitaet
      // eingesetzt (files history mit Ausweis zeigte nur eigene Versionen).
      // chat.get braucht den Leser (DMs/Lesestand) und bekommt im Normalmodus weiter die Identitaet (Bestand t109).
      if (!(tool === 'files' && action === 'history')) bezeuge(args, 'agent_id', p.agent_id, erlaubteParameter);
      bezeuge(args, 'project', zielProjekt, erlaubteParameter); bezeuge(args, 'role', p.rolle, erlaubteParameter);
      if (Object.hasOwn(args, 'model')) {
        const m = modellNachBezeugung(tool, action, args.model, p.modell, zielmodellAn);
        args.model = m.model;
        // Debug: welche Regel galt (Ursprung + Schalter), nur wenn der Schalter EIN ist.
        if (zielmodellAn) basis.bestaetigt = { ...basis.bestaetigt, modell_feld: { art: m.art, schalter: 'ausweis_zielmodell' } } as typeof basis.bestaetigt;
      }
      // Fachliche Absenderfelder duerfen die gepruefte Attribution nicht wieder ersetzen.
      if (tool === 'thought' && ['add', 'add_batch'].includes(action ?? '')) args.source = p.agent_id;
      if (tool === 'event' && action === 'emit') args.source_id = p.agent_id;
      if (tool === 'chat' && action === 'send') args.sender_id = p.agent_id;
      if (tool === 'chat' && action === 'inbox_send') args.from_agent = p.agent_id;
      if (tool === 'chat' && action === 'inbox_check') args.agent_name = p.agent_id;
      if (tool === 'channel' && action === 'post') args.sender = p.agent_id;
      if (tool === 'channel' && ['join', 'leave', 'mark_read'].includes(action ?? '')) args.agent_name = p.agent_id;
    } else {
      // Nur deklarierte Selbstfelder materialisieren; Fachfilter/Zielwerte bleiben unveraendert.
      if (feldBedeutung(tool, action, 'agent_id') !== 'fach') bezeuge(args, 'agent_id', p.agent_id, erlaubteParameter);
      bezeuge(args, 'project', zielProjekt, erlaubteParameter); bezeuge(args, 'role', p.rolle, erlaubteParameter);
      if (Object.hasOwn(args, 'model') && feldBedeutung(tool, action, 'model') === 'selbst_beobachtung') args.model = p.modell;
      for (const f of actorAliasFelder(tool, action, erlaubteParameter)) args[f] = p.agent_id;
      bindeVerschachtelteActorFelder(tool, action, args, p.agent_id, erlaubteParameter);
    }
    // P22-T44: Visum = nur lesende Aktionen + Channels; Schreiben braucht die Arbeitsfreigabe durch den Koordinator von B.
    // P22-T277: Pflichtangaben und Projektgrenze vor dem Handler, Herkunftsvermerk im grund, Audit-Zeile in B, Debugfeld.
    if (koordVerwaltung && fremd) {
      basis.berechtigung_weg = global ? SYNAPSE_KOORDINATOR_GLOBAL : KOORDINATOR_PROJEKTVERWALTUNG_FUNKTION;
      const abweisung = global || desktopKontoRolle ? null : pruefeKoordinatorVerwaltungsArgs(tool, action, args);
      if (abweisung) {
        basis.antwort = abweisung;
        return basis;
      }
      if (typeof args.grund === 'string' && args.grund.trim()) {
        args.grund = args.grund.trim() + ' ' + herkunftsVermerk({ agent_id: p.agent_id, identity_id: p.identitaet.id, heimat: p.project, ziel: fremd.project, tool, action, weg: basis.berechtigung_weg });
      }
      await logToolCall({
        project: fremd.project, agentId: p.agent_id, source: global ? SYNAPSE_KOORDINATOR_GLOBAL : 'koordinator-projektverwaltung', tool, action: action ?? '',
        argsPreview: JSON.stringify({ heimat: p.project, ziel_project: fremd.project, identity_id: p.identitaet.id,
          grund: typeof args.grund === 'string' ? args.grund : typeof args.anlass === 'string' ? args.anlass : null,
          user_auftrag: typeof args.user_auftrag === 'string' ? args.user_auftrag : null }),
        ok: true,
      }).catch(() => undefined);
    }
    // P22-T335: mit Visum Direktnachrichten an jeden Agenten von B (chat send/inbox_send), Schalter visum_nachrichten im Zielprojekt.
    // Nur diese zwei Aktionen; alles andere Schreibende bleibt bei visum_nur_lesen. Debug: bestaetigt.visum_nachricht.
    const visumNachricht = fremd?.zugang === 'visum' && visumNachrichtErlaubt(tool, action)
      && (await leseVisumNachrichtenSchalter(fremd.project)).aktiv;
    if (visumNachricht && fremd) basis.bestaetigt = { ...basis.bestaetigt, visum_nachricht: { schalter: VISUM_NACHRICHTEN_FUNKTION, project: fremd.project } } as typeof basis.bestaetigt;
    if (fremd?.zugang === 'visum' && !visumErlaubt(tool, action) && !(mainLesend && mainKommunikationErlaubt(tool, action)) && !mainVerwaltung && !koordVerwaltung && !visumNachricht) {
      // P22-T79: der Main bekommt keine Arbeitsfreigabe, nur den Hinweis auf den Koordinator.
      basis.antwort = mainLesend ? mainNurLesenAblehnung(tool, action, fremd.project) : visumAblehnung(tool, action, fremd.project, fremd.heimat, fremd.identity_id, fremd.visum_bis);
      return basis;
    }
    // P22-T13 Paket C (K16.4/K16.8): EIN requestweiter Profil-Snapshot (eine PG-Lesung der aktuellen
    // Profil-/Typrevision) fuer Gate, Hinweisfilter VOR Suche/Claim und Agentenprojektion. Fehler ->
    // Ablehnung vor dem Handler, nie alte Freigaben; die nicht sperrbaren Anmelde-/Sitzungsaktionen
    // (Auflage C1) laufen dann ohne Zuschnitt (= heutiges Verhalten) weiter.
    // P22-T287 S2: Produktquelle profil_antwortanpassung je Identitaet (identitaet > typ > projekt > global > Env); intern-Override hat Vorrang.
    const anpassung = (await leseAntwortanpassungSchalter(p.project, { identity_id: p.identitaet.id })).freigegeben;
    if (!global && (strikt || anpassung)) {
      try {
        await bereiteZuschnittSnapshotVor(agentPrincipalAusAnmeldung(p), { anpassung, tool, aktion: action });
      } catch {
        if (!istNichtSperrbareAktion(tool, action)) {
          basis.antwort = { success: false, error: 'profil_nicht_pruefbar', tool,
            message: 'Der aktuelle Profilzuschnitt konnte nicht ermittelt werden; der Aufruf wurde vor der Ausfuehrung abgelehnt.' };
          return basis;
        }
      }
    }
    if (anmeldung) {
      if (await anmeldungAn()) await merkeHerkunftsort(p.lauf_id, herkunftVon(optionen));
      // P22-T113: selbst gestartete Agenten (nur angemeldet) als extern merken, nie ueber einen Daemon-/Container-Ort (Schalter agent_start_ort).
      await (await import('./agent-start-ort.js')).merkeStartOrt({ project: p.project, identity_id: p.identitaet.id, ort: 'extern',
        ziel: herkunftVon(optionen) ?? null, quelle: 'anmeldung' });
      // Auch nach Inaktivitaet die Lebensphase erhalten: offene Broadcasts bleiben adressiert.
      if (bezug.modus === 'alt') await getPool().query("UPDATE agent_sessions SET status='active', sitzung_seit=clock_timestamp() WHERE id=$1 AND project=$2 AND identity_id=$3", [p.agent_id, p.project, p.identitaet.id]);
      if (sitzungsSignal) {
        // Die Fachantwort von index_stats bleibt erhalten. Kein 'neu' darf die Lebensphase ersetzen.
        // P22-T43 (D2): das Onboarding liefert der index_stats-Handler (wendeSitzungsSignalAn mit onboarding:true). Ein
        // zweiter, verworfener Aufruf hier wuerde den Profilblock als zugestellt markieren, ohne ihn je zu zeigen.
        args.sitzung = 'fortsetzung'; args.onboarding = true;
      } else {
        // P22-T50 (User 19.10.): jede Anmeldung mit Ausweis ist eine Neuanmeldung -> kein fortsetzung-Block. Profilblock,
        // Profil-Channels und gebundene Tasks liefert das Onboarding (einmal je Lauf); Abloesung hoechstens als eine Zeile.
        let agentOnboarding = await holeAgentOnboarding({ project: p.project, agentId: p.agent_id,
          role: p.rolle, serverInstanceId, explizit: true, koordinatorKurz: true, anmeldung: true });
        const abloesung = await abloesungsZeile(p);
        const eigenePlaene = await eigenePlaeneZeile(p);
        // P22-T78: Startkontext, den der neue Prozess mit seinem System-Prompt bekam, genau einmal auf diesen (neuen) Lauf buchen.
        const startkontext = await import('./agent-verlauf.js');
        const gebucht = await startkontext.bucheStartkontextAufLauf(p.identitaet.id, p.lauf_id).catch(() => false);
        if (gebucht && p.lauf_id && agentOnboarding) {
          const schalter = await leseProfilProduktSchalterGepuffert('anmeldung_regeln_kompakt', p.project);
          if (schalter.aktiv && !schalter.letzter_fehler) {
            const regeln = await startkontext.startkontextRegelnDesLaufs(p.identitaet.id, p.lauf_id).catch(() => []);
            if (regeln.length) agentOnboarding = {
              ...agentOnboarding,
              ...kuerzeRegelnAusStartpaket(agentOnboarding, p.project, regeln, schalter.wert_quelle ?? schalter.quelle),
            };
          }
        }
        // P22-T117: hinterlegtes Modell/CLI-Anbieter/Startort bzw. Hinweis (Schalter plattform_agent_modellwechsel; AUS -> unveraendert).
        const ausweisModell = await (await import('./plattform-agent-modellwechsel.js')).ausweisModellFuerAnmeldung(p.identitaet.id, p.project,
          optionen ? optionen.plattformLauf : process.env.SYNAPSE_PLATTFORM_LAUF);
        // P22-T331: tatsaechlich laufendes Modell uebernehmen (Schalter anmelde_modell; AUS -> null = Bestand). Debug: modell_lauf.
        const anmeldeModell = await (await import('./anmelde-modell.js')).uebernehmeAnmeldeModell({ identity_id: p.identitaet.id, project: p.project,
          rolle: p.rolle, lauf_id: p.lauf_id ?? null, selbstauskunft: anmeldeModellRoh, plattform_lauf: !!ausweisModell });
        const namenswarnung = bezug.modus !== 'alt'
          ? await (await import('./kommunikation-agent.js')).warnungAktiverChatName(p.project, p.identitaet.id).catch(() => null)
          : null;
        basis.antwort = { success: true, action: 'anmelden', principal: zeigePrincipal(p, token),
          ...(namenswarnung ? { namenswarnung } : {}), ...(abloesung ? { abloesung } : {}), ...(ausweisModell ?? {}),
          ...(anmeldeModell ? { modell_lauf: anmeldeModell } : {}),
          ...(eigenePlaene ? { offene_plaene: eigenePlaene } : {}), agentOnboarding };
      }
    } else if (tool === 'chat' && action === 'identitaet') {
      // P22-T44 (Debug): Heimat, Schalter mehrprojekt mit Quelle, Projekte im Ausweis mit Zugang und Ablauf.
      basis.antwort = { success: true, action: 'identitaet', principal: zeigePrincipal(p, token), schalter,
        ausweis_projekte: await ausweisProjekteStatus(p.identitaet.id, p.project) };
    }
    // P22-T13 K16.2: EIN Gate vor dem Handler. Kein Profil = heutiges Verhalten; Fehler beim
    // Ermitteln des Zuschnitts lehnt ab statt alte/fremde Freigaben zu verwenden (K16.8).
    // C1: nicht sperrbare Aktionen (tool-gate NICHT_SPERRBARE_AKTIONEN) erreichen das Gate nicht - es kann
    // daher nie nach einer bereits erfolgten Epoch-Erhoehung (anmelden/register/Sitzungssignal) ablehnen.
    if (!global && strikt && !basis.antwort && !istNichtSperrbareAktion(tool, action)) {
      try {
        const zuschnitt = await loeseToolZuschnitt(agentPrincipalAusAnmeldung(p));
        const ablehnung = entscheideToolAufruf(tool, args, { zuschnitt });
        if (ablehnung) {
          basis.antwort = { success: false, error: ablehnung.code, tool, ...(action ? { action } : {}),
            message: ablehnung.message, ...(ablehnung.revision ? { profil_revision: ablehnung.revision } : {}) };
        }
      } catch {
        basis.antwort = { success: false, error: 'profil_nicht_pruefbar', tool,
          message: 'Der aktuelle Profilzuschnitt konnte nicht ermittelt werden; der Aufruf wurde vor der Ausfuehrung abgelehnt.' };
      }
    }
    // P22-T13 Paket C (K15.6): Antwortdefault/Obergrenze deklarierter Mengenparameter VOR dem Handler (keine
    // verlustbehaftete Kuerzung danach); nur mit Schalter antwortanpassung und Profil-limits.
    if (!global && anpassung && !basis.antwort) wendeProfilLimitsAn(tool, action, args, erlaubteParameter);
    // P22-T144: chat(quittieren) bzw. chat(get, quittung) mit Ausweis: nur eigene Zustellungen (Schalter inbox_quittung).
    if (!basis.antwort && tool === 'chat' && (action === 'quittieren' || (action === 'get' && args.quittung !== undefined))) {
      basis.antwort = await (await import('./inbox-quittung.js')).quittungsAntwort(action, args.quittung,
        { identity_id: p.identitaet.id, project: p.project });
    }
    // P22-T86: chat(get) ohne message_id mit Ausweis -> nur Nachrichten an die eigene Identitaet/den eigenen Namen, neueste zuerst.
    if (!basis.antwort && tool === 'chat' && action === 'get' && args.message_id === undefined) {
      const schalter = await leseChatGetEigeneSchalter();
      // P22-T287 (07e01c38): je Kennung - Regel chat_get_eigene fuer DIESE Identitaet vor dem globalen Stand.
      const zielRegel = await (await import('./ziel-aufrufer-regel.js')).zielRegelFuer('chat_get_eigene', p.project, { identity_id: p.identitaet.id });
      if (zielRegel ?? schalter.aktiv) {
        basis.antwort = await chatGetEigeneAntwort(typeof args.project === 'string' && args.project ? args.project : zielProjekt,
          { identity_id: p.identitaet.id, agent_id: p.agent_id }, args, schalter);
      }
    }
    return basis;
  } catch (e) {
    if (e instanceof AgentIdentitaetFehler && e.code === 'identitaet_konflikt') {
      basis.antwort = { success: false, error: e.code, ...(e.details ?? {}),
        message: 'Ausdrueckliche Selbstangaben widersprechen der Agenten-Kennung; nichts wurde ausgefuehrt.' };
      return basis;
    }
    basis.antwort = { success: false, error: e instanceof AgentIdentitaetFehler ? e.code : 'agent_anmeldung_fehlgeschlagen' };
    return basis;
  }
}
