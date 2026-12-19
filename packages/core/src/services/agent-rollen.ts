/**
 * MODUL: Rollenbindung von Projekt-Regeln
 * ZWECK: Entscheidet, welche Regeln ein Agent beim Onboarding sieht, und meldet
 *        Tags, die eine Bindung nur VERMUTEN lassen.
 *
 * INPUT:
 *   - tags: string[] - die Tags einer Regel-Memory
 *   - rolle: AgentRolle - Rolle des fragenden Agenten
 *
 * OUTPUT:
 *   - Set<AgentRolle> | null: erlaubte Rollen, null = keine Beschraenkung
 *   - boolean: ob eine Regel fuer eine Rolle sichtbar ist
 *   - string[]: Verdachtsfaelle in den Tags
 *
 * NEBENEFFEKTE: keine (reine Funktionen)
 *
 * WARUM DIESE DATEI EXISTIERT:
 * Die Filterung stand doppelt im Code — einmal in der REST-API (routes/mcp.ts),
 * einmal im lokalen Weg (mcp-server/tools/onboarding.ts) — und verglich Tags
 * exakt gegen "coordinator-only", "specialist-only", "subagent-only". Zwei Folgen:
 *
 *   1. Die Rolle heisst im Code DEUTSCH (role === 'koordinator'), der Tag war
 *      ENGLISCH. Wer ihn intuitiv als "koordinator-only" setzt, erzeugt eine
 *      Regel, die an JEDE Rolle geht — ohne Fehlermeldung, ohne Hinweis.
 *   2. Zwei Implementierungen driften auseinander.
 *
 * Beides ist hier behoben: eine Quelle, und die Erkennung ist tolerant.
 */

import { createHash } from 'node:crypto';

/** Rollen, fuer die Regeln reserviert werden koennen. */
export type AgentRolle = 'koordinator' | 'spezialist' | 'subagent' | 'channelverwalter';

/**
 * Schreibweisen je Rolle. Absichtlich als Praefixe: damit greifen sowohl die
 * deutsche als auch die englische Form und uebliche Kuerzel.
 */
const ROLLEN_PRAEFIXE: Array<{ rolle: AgentRolle; praefixe: string[] }> = [
  { rolle: 'koordinator', praefixe: ['koordinator', 'coordinator', 'koord', 'coord'] },
  { rolle: 'spezialist', praefixe: ['spezialist', 'specialist', 'spez', 'spec'] },
  { rolle: 'subagent', praefixe: ['subagent', 'subagenten', 'sub'] },
  // CH-4 (15.08.2026): raeumt Channels auf — liest, prueft, sichert, schliesst.
  // Eigene Rolle, damit die Aufraeum-Auflagen ihn erreichen und der Koordinator sie
  // nicht in jeden Spawn-Prompt schreiben muss.
  { rolle: 'channelverwalter', praefixe: ['channelverwalter', 'channel-verwalter', 'channelverwaltung', 'chanverw'] },
];

/** Vereinheitlicht einen Tag: Kleinschreibung, Trennzeichen zu Bindestrich. */
function normalisiere(tag: string): string {
  return tag.trim().toLowerCase().replace(/[_\s]+/g, '-');
}

/** Ordnet einen Bezeichner einer Rolle zu, oder null wenn keine passt. */
function rolleAus(bezeichner: string): AgentRolle | null {
  for (const { rolle, praefixe } of ROLLEN_PRAEFIXE) {
    if (praefixe.some((p) => bezeichner.startsWith(p))) return rolle;
  }
  return null;
}

/**
 * Liefert die Rollen, denen eine Regel vorbehalten ist — oder null, wenn sie
 * fuer alle gilt.
 *
 * Ausschlaggebend ist AUSSCHLIESSLICH die Endung "-only". Ein Rollenname allein
 * bindet NICHT, und das ist der entscheidende Punkt: Tags tragen meist ein
 * THEMA, keine Beschraenkung. Die Regel "regel-subagenten-statt-spezialisten"
 * traegt den Tag "subagenten", ist aber eine Anweisung AN DEN KOORDINATOR. Wer
 * auf den Rollennamen filtert, nimmt sie genau dem weg, fuer den sie gilt.
 *
 * Mehrere -only-Tags sind erlaubt und bedeuten "fuer diese Rollen".
 */
export function erlaubteRollen(tags: string[]): Set<AgentRolle> | null {
  const erlaubt = new Set<AgentRolle>();
  for (const rohTag of tags) {
    const tag = normalisiere(rohTag);
    if (!tag.endsWith('-only')) continue;
    const rolle = rolleAus(tag.slice(0, -'-only'.length));
    if (rolle) erlaubt.add(rolle);
  }
  return erlaubt.size > 0 ? erlaubt : null;
}

/** Ob eine Regel mit diesen Tags fuer die Rolle sichtbar ist. */
export function regelSichtbarFuer(tags: string[] | undefined, rolle: AgentRolle): boolean {
  if ((tags ?? []).some((t) => ['ueberholt', 'überholt'].includes(normalisiere(t)))) return false;
  const erlaubt = erlaubteRollen(tags ?? []);
  return erlaubt === null || erlaubt.has(rolle);
}

/**
 * Meldet Tags, bei denen eine Rollenbindung gemeint sein KOENNTE, aber nicht
 * wirksam ist. Bewusst nur ein Hinweis und kein Filter — ein falscher Verdacht
 * kostet einen Blick, ein falscher Filter versteckt Wissen, und das merkt niemand.
 *
 * Zwei Faelle:
 *   (a) "-only" gesetzt, aber die Rolle davor ist unbekannt (Tippfehler; der Tag
 *       hat nie gegriffen).
 *   (b) Ein Rollenname als Tag, ohne jede "-only"-Bindung: entweder nur das
 *       Thema gemeint — dann ist alles richtig — oder die Bindung wurde vergessen.
 */
export function tagVerdacht(tags: string[] | undefined): string[] {
  const liste = tags ?? [];
  const hinweise: string[] = [];
  const gebunden = erlaubteRollen(liste) !== null;

  for (const rohTag of liste) {
    const tag = normalisiere(rohTag);
    if (tag.endsWith('-only')) {
      if (!rolleAus(tag.slice(0, -'-only'.length))) {
        hinweiseHinzu(hinweise, `Tag "${rohTag}" endet auf -only, aber die Rolle davor ist unbekannt — dieser Tag greift nicht.`);
      }
      continue;
    }
    if (!gebunden && rolleAus(tag)) {
      hinweiseHinzu(hinweise, `Tag "${rohTag}" nennt eine Rolle, es gibt aber keine -only-Bindung — die Regel geht an ALLE Rollen. Falls Beschraenkung gewollt: "${tag}-only" ergaenzen.`);
    }
  }
  return hinweise;
}

/** Doppelte Hinweise vermeiden, wenn mehrere Tags dieselbe Rolle nennen. */
function hinweiseHinzu(hinweise: string[], text: string): void {
  if (!hinweise.includes(text)) hinweise.push(text);
}

/**
 * Woher die Rolle eines Agenten stammt. Der Wert gehoert in die Antwort, nicht nur in eine
 * interne Variable — sonst kann niemand sehen, dass geraten wurde.
 */
export type RollenQuelle = 'angegeben' | 'namensmuster' | 'standard' | 'unbekannt';

/**
 * Bestimmt die Rolle eines Agenten und sagt dazu, WOHER sie kommt.
 *
 * ⚠️ DIESE LOGIK STAND ZWEIMAL IM REPO (onboarding.ts und mcp.ts, leicht verschieden
 * geschrieben). Die zweite Kopie entstand am 05.06.2026 mit dem Commit-Text "geteilt mit
 * MCP-Server" — der Instinkt war richtig, nur wurde kopiert statt geteilt.
 *
 * ⚠️ WAS DAS RATEN KOSTET, GEMESSEN AM 02.08.2026: von 181 Identitaeten landen 179 im
 * Standard 'subagent'. Der spezialist-Zweig hat seit seiner Einfuehrung am 03.05.2026 NULL
 * Treffer, weil niemand seine Spezialisten "spezialist-*" nennt. Die Koordinator-Erkennung
 * trifft 2 von 5 — verfehlt werden Namen wie "gpt-koordinator", bei denen ein Praefix davor
 * steht. Ein Mechanismus, der in 179 von 181 Faellen denselben Wert liefert, ist keiner.
 *
 * ⚠️ BEWUSST NICHT VERBREITERT: eine Teilstring-Suche statt startsWith wuerde sofort
 * Fehltreffer erzeugen — "hook4-inspect-reader" enthaelt in "inSPECt" die Folge "spec" und
 * waere damit ein Spezialist. Geprueft am Bestand, nicht vermutet.
 *
 * Erkannt werden die Schreibweisen, die im Bestand vorkommen, als geschlossene MENGE statt
 * ueber einen kanonischen Namen: 47 der 53 Bindungen nutzen die englische Form.
 */
// Die Praefix-Tabelle wird GETEILT, nicht kopiert — sie steht weiter oben und gilt fuer Tags
// wie fuer Agentennamen. Eine zweite haette genau den Zustand erzeugt, den dieser Commit
// beseitigt (und beim Schreiben tatsaechlich kurz erzeugt: der Compiler hat es gemeldet).
export function rolleFuerAgent(
  agentId: string | undefined | null,
  angegeben?: string | null,
): { rolle: AgentRolle; quelle: RollenQuelle } {
  // ⚠️ HIER STAND EINE HARTE AUFZAEHLUNG der drei damaligen Rollen. Als am 15.08.2026 die
  // vierte (channelverwalter) dazukam, fiel sie durch diese Pruefung und landete still im
  // Standard 'subagent' — mit zwei Folgen, die wie zwei getrennte Fehler aussahen: die
  // rollenspezifische Regel wurde nie angelegt, und die per subagent-only gebundenen Regeln
  // kamen trotzdem an. Kein Fehler, keine Meldung, nur eine falsche Einstufung.
  // JETZT gegen die Praefix-Tabelle geprueft, die ohnehin die Wahrheit ueber alle Rollen haelt:
  // eine neue Rolle dort einzutragen genuegt, diese Stelle muss niemand mehr nachziehen.
  if (angegeben) {
    const roh = angegeben.trim().toLowerCase();
    const treffer = ROLLEN_PRAEFIXE.find((r) => r.rolle === roh);
    if (treffer) return { rolle: treffer.rolle, quelle: 'angegeben' };
    // ⚠️ EIN UNBEKANNTER WERT DARF NICHT SCHWEIGEN (Befund des Agenten chv-eins, 15.08.2026).
    // Vorher fiel er in den Standard-Zweig, und die Antwort meldete "weder role-Parameter noch
    // ein passender Name" — obwohl sehr wohl einer angegeben war. Der Agent arbeitet dann mit
    // fremden Regeln weiter und haelt die Auskunft fuer richtig, weil sie plausibel klingt.
    // Eigene Quelle, damit der Klartext den abgelehnten Wert NENNEN kann.
    return { rolle: 'subagent', quelle: 'unbekannt' };
  }
  const name = agentId?.toLowerCase().trim();
  if (name) {
    for (const { rolle, praefixe } of ROLLEN_PRAEFIXE) {
      for (const praefix of praefixe) {
        // Genau der Name, oder der Name gefolgt von einem Trennzeichen — nicht irgendwo drin.
        if (name === praefix || name.startsWith(`${praefix}-`) || name.startsWith(`${praefix}_`)) {
          return { rolle, quelle: 'namensmuster' };
        }
      }
    }
  }
  return { rolle: 'subagent', quelle: 'standard' };
}

/** Klartext fuer die Antwort — die KI soll lesen koennen, wie sie eingestuft wurde. */
export function rollenQuelleKlartext(
  rolle: AgentRolle,
  quelle: RollenQuelle,
  abgelehnt?: string | null,
): string {
  if (quelle === 'angegeben') return `Rolle "${rolle}" (von dir angegeben).`;
  if (quelle === 'namensmuster') return `Rolle "${rolle}" — aus deinem Namen abgeleitet, nicht angegeben.`;
  if (quelle === 'unbekannt') {
    return `⚠️ Rolle "${abgelehnt ?? '?'}" ist UNBEKANNT — du wurdest auf "${rolle}" gesetzt und `
      + `bekommst damit die Regeln dieser Rolle, nicht die erwarteten. `
      + `Gueltig sind: ${ALLE_ROLLEN.join(', ')}.`;
  }
  return `Rolle "${rolle}" — Standard, weil weder role-Parameter noch ein passender Name. `
    + `Wenn du eine andere Rolle hast, gib role bei deinem naechsten Aufruf mit.`;
}

/** Alle gueltigen Rollen — eine Quelle, damit Fehlermeldungen nicht veralten. */
export const ALLE_ROLLEN: AgentRolle[] = ROLLEN_PRAEFIXE.map((r) => r.rolle);

/** Wie viele Zeichen eine gekuerzte Regel behaelt. */
const REGEL_KURZFASSUNG_ZEICHEN = 220;

/** Tag, mit dem eine Regel den Volltext im Onboarding behaelt. */
const PFLICHT_TAG = 'pflicht';

export interface OnboardingRegel {
  name: string;
  /** Volltext — nur bei Pflicht-Regeln gesetzt. */
  content?: string;
  /** Anfang der Regel — bei allen anderen gesetzt. */
  auszug?: string;
  /** true, wenn der Volltext mitgeliefert wurde. */
  vollstaendig: boolean;
}

/**
 * Bereitet Projekt-Regeln fuer das Onboarding auf: Volltext nur dort, wo er noetig ist.
 *
 * ⚠️ WARUM GEKUERZT WIRD (Messung 02.08.2026).
 * Das Onboarding lieferte JEDE Regel im Volltext. Im Hauptprojekt sind das 34 Regeln mit
 * zusammen rund 65.000 Zeichen — und ein Agent bekommt sie nicht einmal, sondern bei jedem
 * Wechsel der Server-Kennung erneut. In der Nacht auf den 02.08. waren das fuenf Deploys in
 * neunzig Minuten, also fuenfmal das komplette Regelwerk an jeden Agenten.
 * Der groesste Teil davon ist Wissen, das dieser Agent nie braucht: die Deploy-Prozedur mit
 * SSH und Docker geht auch an einen, der weder das eine noch das andere hat.
 *
 * WAS BLEIBT: Regeln mit dem Tag "pflicht" kommen weiterhin vollstaendig — im Hauptprojekt
 * sechs Stueck mit knapp 15.000 Zeichen, darunter die Warnung, dass context-handoff.sh
 * niemals ueber die Synapse-Shell laufen darf (sie reisst sonst die Desktop-Sitzung mit).
 * Alle anderen kommen als Name plus Anfang; der Volltext ist einen Aufruf entfernt.
 *
 * ⚠️ BEWUSST KEIN NEUES ETIKETT. "pflicht" ist ein Tag, den es im Bestand schon gibt und der
 * schon benutzt wird. Ein neu erfundenes Merkmal muesste jemand an 34 Regeln nachtragen, und
 * genau das Vergessen solcher Nachtraege ist der Fehler, den diese Codebasis an anderer
 * Stelle teuer bezahlt hat.
 */
export function baueOnboardingRegeln(
  memories: Array<{ name: string; content: string; tags?: string[] }>,
): OnboardingRegel[] {
  return eindeutigeRegeln(memories).map((m) => {
    const pflicht = (m.tags ?? []).some((t) => t?.toLowerCase().trim() === PFLICHT_TAG);
    if (pflicht) return { name: m.name, content: m.content, vollstaendig: true };
    return { name: m.name, auszug: kuerzeRegel(m.content), vollstaendig: false };
  });
}

/** Ein Eintrag pro Name; der PG-Katalog wird nach Aktualität sortiert geliefert. */
function eindeutigeRegeln<T extends { name: string }>(memories: T[]): T[] {
  const namen = new Set<string>();
  return memories.filter((m) => {
    if (namen.has(m.name)) return false;
    namen.add(m.name);
    return true;
  });
}

export interface RegelVerzeichnis {
  abruf: string;
  hinweis: string;
  anzahl: Record<AgentRolle | 'alle' | 'wissen' | 'ueberholt' | 'nur_andere_rollen', number>;
  /** Nachlesbare Wissensnamen; Regeln und Überholtes werden nur gezählt. */
  wissen: string[];
  /** Regelnamen ohne Volltext (Folgeaufruf im Lauf bzw. P22-T48 Typ-Zustellung); Volltext über abruf. */
  regeln?: string[];
  /** P22-T48 Diagnose: welche Regeln aus dem Typ/Profil voll kamen, welche Namen fehlen, wie viele nur als Name. */
  typ_regeln?: { typ: { schluessel: string; revision: number } | null; aus_typ: string[]; fehlend: string[]; als_verzeichnis: number };
  /** P22-T315 (Schalter regeln_mit_inhalt): Kurzfassung je Name aus regeln (pflicht-kurz-Tag bzw. Textanfang). */
  regeln_kurz?: Array<{ name: string; kurz: string }>;
  /** P22-T315 Debug: Quelle der Kurzfassungen. */
  regeln_kurz_quelle?: { schalter: boolean; anzahl: number; aus_tag: number; aus_text: number };
}

/** Ein gemeinsamer Block für REST und stdio, auch ohne sichtbare Regeln. */
export function baueOnboardingRegelwerk(
  memories: Array<{ name: string; content: string; category: string; tags?: string[] }>,
  project: string,
  rolle: AgentRolle,
): { rules: OnboardingRegel[]; regel_verzeichnis: RegelVerzeichnis } {
  const katalog = eindeutigeRegeln(memories).map(m => m.name === 'regel-erst-suchen-dann-widersprechen' && !m.content.includes('Task-Suche')
    ? { ...m, content: m.content + ' Vor einer neuen Task außerdem search(tasks) und search(plans) bzw. plan(search), alle:true, ohne Statusfilter verwenden; Verknüpfungen mit mit_verknuepfungen:true prüfen.' }
    : m);
  const anzahl: RegelVerzeichnis['anzahl'] = {
    alle: 0, koordinator: 0, spezialist: 0, subagent: 0, channelverwalter: 0,
    wissen: 0, ueberholt: 0, nur_andere_rollen: 0,
  };
  const wissen: string[] = [];
  const sichtbar: typeof katalog = [];
  for (const m of katalog) {
    const tags = m.tags ?? [];
    const status = tags.some((t) => ['ueberholt', 'überholt'].includes(normalisiere(t)))
      ? 'ueberholt' : m.category === 'rules' ? 'regel' : 'wissen';
    const gebunden = erlaubteRollen(tags);
    const rollen: Array<AgentRolle | 'alle'> = gebunden ? [...gebunden] : ['alle'];
    if (status === 'wissen') wissen.push(m.name);
    if (status !== 'regel') { anzahl[status]++; continue; }
    for (const r of rollen) anzahl[r]++;
    if (regelSichtbarFuer(tags, rolle)) sichtbar.push(m);
    else anzahl.nur_andere_rollen++;
  }
  const abruf = `memory(action:"read", project:"${project}", name:"<name>")`;
  return {
    rules: baueOnboardingRegeln(sichtbar),
    regel_verzeichnis: {
      abruf,
      hinweis: `${anzahl.nur_andere_rollen} Regel(n) nur für andere Rollen; ${anzahl.wissen} Wissenseinträge; ${anzahl.ueberholt} überholt. Wissensnamen zum Nachlesen; Volltext bei Bedarf über ${abruf}.`,
      anzahl, wissen,
    },
  };
}

/** P22-T48: Regelnamen aus dem wirksamen Profil (Typ) einer Ausweis-Identitaet. */
export interface TypRegelAuswahl {
  /** werte.regeln des wirksamen Profils, Reihenfolge wie im Profil. */
  namen: string[];
  typ: { schluessel: string; revision: number } | null;
}

/**
 * P22-T48 (User 19.10.2026 'nicht alle Regeln auf einmal'): Ein Agent MIT Ausweis UND wirksamem Typ bekommt beim
 * Anmelden nur die Regeln seines Profils im Volltext; alle uebrigen fuer seine Rolle sichtbaren Regeln (auch
 * 'pflicht') stehen nur als Namen unter regel_verzeichnis.regeln (Abruf memory read). Typ-Regeln gelten unabhaengig
 * von '-only'-Tags, weil der Typ sie ausdruecklich benennt. Ein Name ohne Regel (category rules) im Projekt steht unter
 * typ_regeln.fehlend (Diagnose). Loest KEIN Name des Typs zu einer Regel auf, bleibt das Rollen-Regelwerk (Bestand,
 * nur typ_regeln als Diagnose): lieber die bisherigen Regeln als gar keine. Reine Funktion; ob ein Typ wirkt,
 * entscheidet agent-lauf.ts typRegelnFuer.
 */
export function wendeTypRegelnAn(
  regelwerk: { rules: OnboardingRegel[]; regel_verzeichnis: RegelVerzeichnis },
  memories: Array<{ name: string; content: string; category: string }>,
  auswahl: TypRegelAuswahl,
): { rules: OnboardingRegel[]; regel_verzeichnis: RegelVerzeichnis } {
  const katalog = new Map<string, string>();
  for (const m of eindeutigeRegeln(memories.filter((x) => x.category === 'rules'))) katalog.set(m.name, m.content);
  const ausTyp: string[] = [];
  const fehlend: string[] = [];
  const rules: OnboardingRegel[] = [];
  for (const name of [...new Set(auswahl.namen)]) {
    const content = katalog.get(name);
    if (content === undefined) { fehlend.push(name); continue; }
    ausTyp.push(name);
    rules.push({ name, content, vollstaendig: true });
  }
  const v = regelwerk.regel_verzeichnis;
  if (ausTyp.length === 0) {
    return { rules: regelwerk.rules, regel_verzeichnis: { ...v, typ_regeln: { typ: auswahl.typ, aus_typ: [], fehlend, als_verzeichnis: 0 } } };
  }
  const typNamen = new Set(ausTyp);
  const regeln = regelwerk.rules.map((r) => r.name).filter((n) => !typNamen.has(n));
  const typText = auswahl.typ ? ` "${auswahl.typ.schluessel}" (Rev ${auswahl.typ.revision})` : '';
  return {
    rules,
    regel_verzeichnis: {
      ...v,
      hinweis: `Volltext nur für die ${ausTyp.length} Regel(n) deines Typs${typText}; ${regeln.length} weitere Regel(n) nur als Name unter regeln, `
        + `Volltext bei Bedarf über ${v.abruf}. Regeln zu einer Handlung kommen mit deren Ergebnis (werkzeug_regeln, je Lauf einmal). ${v.hinweis}`,
      regeln,
      typ_regeln: { typ: auswahl.typ, aus_typ: ausTyp, fehlend, als_verzeichnis: regeln.length },
    },
  };
}

/** Anfang einer Regel, an einer Wortgrenze abgeschnitten. */
function kuerzeRegel(content: string): string {
  const text = (content ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= REGEL_KURZFASSUNG_ZEICHEN) return text;
  const roh = text.slice(0, REGEL_KURZFASSUNG_ZEICHEN);
  const letzteLuecke = roh.lastIndexOf(' ');
  return `${letzteLuecke > REGEL_KURZFASSUNG_ZEICHEN * 0.6 ? roh.slice(0, letzteLuecke) : roh} …`;
}

/**
 * Der Hinweis, wie ein Agent an den Volltext einer gekuerzten Regel kommt.
 * Ohne diesen Satz ist die Kuerzung eine Unterschlagung.
 */
export function regelFingerabdruck(name: string, content: string): string {
  return createHash('sha256').update(JSON.stringify([name, content])).digest('hex');
}

/** Kürzt ausschließlich Regeln, deren exakter Text für diesen Lauf im Startpaket belegt ist. */
export function kuerzeRegelnAusStartpaket(
  onboarding: Record<string, unknown>, project: string, belegt: readonly string[], quelle: string,
): Record<string, unknown> {
  const bekannt = new Set(belegt);
  const gekuerzt = new Set<string>();
  const kuerze = (regeln: unknown[]): unknown[] => regeln.map((regel) => {
    if (typeof regel !== 'object' || regel === null || !('name' in regel) || !('content' in regel)
        || typeof regel.name !== 'string' || typeof regel.content !== 'string'
        || !bekannt.has(regelFingerabdruck(regel.name, regel.content))) return regel;
    gekuerzt.add(regel.name);
    return { name: regel.name };
  });
  const result = { ...onboarding };
  if (Array.isArray(result.rules)) result.rules = kuerze(result.rules);
  const koordinator = result.regeln;
  if (koordinator && typeof koordinator === 'object' && 'voll' in koordinator && Array.isArray(koordinator.voll)) {
    result.regeln = { ...koordinator, voll: kuerze(koordinator.voll) };
  }
  return {
    ...result,
    regeln_im_startpaket: gekuerzt.size,
    regeln_kompakt_quelle: quelle,
    ...(gekuerzt.size ? { volltext_hinweis: baueRegelAbrufHinweis(project, gekuerzt.size, true) } : {}),
  };
}

export function baueRegelAbrufHinweis(project: string, gekuerzt: number, imStartpaket = false): string | undefined {
  if (gekuerzt <= 0) return undefined;
  return `${gekuerzt} Regel(n) sind gekuerzt. Volltext einzeln abrufen mit `
    + `memory(action:"read", project:"${project}", name:"<regel-name>"). `
    + (imStartpaket ? 'Die bereits mitgelieferten Volltexte stehen im Startpaket.' : 'Regeln mit dem Tag "pflicht" stehen vollstaendig oben.');
}
