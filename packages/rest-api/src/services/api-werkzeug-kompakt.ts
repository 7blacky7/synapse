/**
 * P29-T8 (Koordinator 44472): Kontext-Last der API-Agenten senken. Die volle Synapse-Werkzeugliste (27 Werkzeuge) kostet ~56k Tokens je Schritt.
 * KOMPAKT: Kern-Werkzeuge behalten alle Parameter, aber mit gekuerzten Beschreibungen; seltene Werkzeuge erscheinen als Kurzfassung
 * (erster Satz + Liste der Aktionen, freie Parameter) und das Hilfswerkzeug werkzeug_info liefert Beschreibung und VOLLES Schema auf Abruf.
 * Alle Werkzeuge bleiben aufrufbar (Gate und Pruefung der Argumente laufen unveraendert serverseitig). Gilt fuer alle Anbieter.
 * NOTBREMSE: Env SYNAPSE_API_WERKZEUG_KOMPAKT=0 = volle Liste wie bisher. DEBUG: zustand().werkzeug_kompakt der Lauf-Verwaltung.
 */
import type { ApiWerkzeugDef, ApiNachricht } from '@synapse/core';

type Schema = Record<string, unknown>;
const objekt = (v: unknown): v is Schema => !!v && typeof v === 'object' && !Array.isArray(v);

export const WERKZEUG_INFO_NAME = 'werkzeug_info';
/** Behalten alle Parameter (gekuerzt). Alles andere: Kurzfassung + werkzeug_info. */
export const KERN_WERKZEUGE: ReadonlySet<string> = new Set(['chat', 'thought', 'files', 'code_intel', 'shell', 'plan', 'channel', 'memory', 'docs', 'search']);
const KERN_BESCHREIBUNG = 120;
const STUB_BESCHREIBUNG = 140;
const PARAMETER_BESCHREIBUNG = 40;
/** Ab dieser Verschachtelungstiefe (Feld in einem Listen-/Objektfeld) entfallen die Beschreibungen; Namen, Typen, enum und required bleiben. */
const TIEFE_OHNE_BESCHREIBUNG = 2;

export const kompaktStand = {
  letzte_liste: null as null | { aktiv: boolean; werkzeuge: number; kern: number; kurz: number; voll_zeichen: number; kompakt_zeichen: number; ca_tokens_voll: number; ca_tokens_kompakt: number },
  info_aufrufe: 0,
  info_unbekannt: 0,
  anmeldung: null as null | { vorher_zeichen: number; nachher_zeichen: number },
};
export const kompaktAktiv = (env: NodeJS.ProcessEnv = process.env): boolean => env.SYNAPSE_API_WERKZEUG_KOMPAKT !== '0';

/** Hoechstens max Zeichen, bevorzugt an einem Satzende. */
export function kurzText(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const stueck = t.slice(0, max);
  const ende = Math.max(stueck.lastIndexOf('. '), stueck.lastIndexOf('! '), stueck.lastIndexOf('? '));
  return ende >= 40 ? stueck.slice(0, ende + 1) : stueck.slice(0, max - 1).trimEnd() + '…';
}

/** Beschreibungen aller Felder kuerzen, Titel/Beispiele entfernen; Typen, enum, required und Struktur bleiben. */
export function kuerzeSchema(knoten: unknown, max = PARAMETER_BESCHREIBUNG, tiefe = 0): unknown {
  if (Array.isArray(knoten)) return knoten.map(k => kuerzeSchema(k, max, tiefe));
  if (!objekt(knoten)) return knoten;
  const aus: Schema = {};
  for (const [k, v] of Object.entries(knoten)) {
    if (k === 'examples' || k === 'title' || k === '$comment') continue;
    if (k === 'description' && typeof v === 'string') {
      if (tiefe < TIEFE_OHNE_BESCHREIBUNG) aus[k] = kurzText(v, max);
    } else if (k === 'properties' && objekt(v)) aus[k] = Object.fromEntries(Object.entries(v).map(([n, s]) => [n, kuerzeSchema(s, max, tiefe + 1)]));
    else aus[k] = kuerzeSchema(v, max, k === 'items' || k === 'oneOf' || k === 'anyOf' || k === 'allOf' ? tiefe + 1 : tiefe);
  }
  return aus;
}

function kurzfassung(d: ApiWerkzeugDef): ApiWerkzeugDef {
  const aktion = objekt(d.schema.properties) ? d.schema.properties.action : undefined;
  return {
    name: d.name,
    beschreibung: kurzText(d.beschreibung, STUB_BESCHREIBUNG) + ` Parameter und Aktionen: ${WERKZEUG_INFO_NAME}.`,
    schema: { type: 'object', properties: aktion ? { action: kuerzeSchema(aktion) } : {}, additionalProperties: true },
  };
}

export function infoWerkzeug(praefix: string): ApiWerkzeugDef {
  return {
    name: praefix + WERKZEUG_INFO_NAME,
    beschreibung: 'Liefert Beschreibung und vollstaendiges Parameter-Schema eines Synapse-Werkzeugs. Aufrufen, bevor du ein Werkzeug nutzt, das nur als Kurzfassung angeboten wird.',
    schema: { type: 'object', properties: { name: { type: 'string', description: 'Werkzeugname, z. B. admin oder files' } }, required: ['name'] },
  };
}

const groesse = (liste: ApiWerkzeugDef[]): number => liste.reduce((s, d) => s + d.name.length + d.beschreibung.length + JSON.stringify(d.schema).length, 0);

export function kompakteListe(voll: ApiWerkzeugDef[], praefix: string): ApiWerkzeugDef[] {
  const kompakt = voll.map(d => {
    const roh = d.name.startsWith(praefix) ? d.name.slice(praefix.length) : d.name;
    return KERN_WERKZEUGE.has(roh)
      ? { name: d.name, beschreibung: kurzText(d.beschreibung, KERN_BESCHREIBUNG), schema: kuerzeSchema(d.schema) as Schema }
      : kurzfassung(d);
  });
  const liste = [...kompakt, infoWerkzeug(praefix)];
  const vz = groesse(voll), kz = groesse(liste);
  kompaktStand.letzte_liste = {
    aktiv: true, werkzeuge: voll.length, kern: voll.filter(d => KERN_WERKZEUGE.has(d.name.slice(praefix.length))).length,
    kurz: voll.filter(d => !KERN_WERKZEUGE.has(d.name.slice(praefix.length))).length,
    voll_zeichen: vz, kompakt_zeichen: kz, ca_tokens_voll: Math.round(vz / 3.5), ca_tokens_kompakt: Math.round(kz / 3.5),
  };
  return liste;
}

/**
 * Anmeldetext (chat anmelden) als Systemprompt-Teil schlank: Ereignis-/Shell-/Warteschlangen-/Skill-Rauschen, Design-Hinweise und das
 * Regelverzeichnis entfallen (die Regeln selbst, Profil, Handoff-Hinweis und gebundene Aufgaben bleiben; Regeln nachlesen per memory read).
 * Kein JSON: unveraendert.
 */
const ANMELDUNG_RAUSCHEN = ['pending_events', 'shell_activity', 'warteschlangen_stau', 'skill_suggestions', 'skills', 'skill_hook_metrics', 'skill_hook_skipped_due_to_load',
  'design_vorlieben', 'erklaerung_faelle', 'neuinstanz_hinweis', 'ausweis_projekte_hinweis', 'abloesung', 'open_plans', 'unreadChat'];
export function anmeldeSchlank(text: string): string {
  let o: unknown;
  try { o = JSON.parse(text); } catch { return text; }
  if (!objekt(o)) return text;
  const aus: Schema = { ...o };
  for (const k of ANMELDUNG_RAUSCHEN) delete aus[k];
  const onb = objekt(aus.agentOnboarding) ? { ...aus.agentOnboarding } : null;
  if (onb) {
    for (const k of ANMELDUNG_RAUSCHEN) delete onb[k];
    if (objekt(onb.regel_verzeichnis)) {
      const n = Array.isArray(onb.regel_verzeichnis.regeln) ? onb.regel_verzeichnis.regeln.length : 0;
      onb.regel_verzeichnis = { anzahl: n, abruf: 'memory(action:"list") bzw. memory(action:"read", name)' };
    }
    if (Array.isArray(onb.rules)) onb.rules = onb.rules.map(r => (objekt(r) ? { name: r.name, content: r.content } : r));
    if (Array.isArray(onb.gebundene_tasks)) onb.gebundene_tasks = onb.gebundene_tasks.map(t => (objekt(t) ? { task_id: t.task_id, titel: t.titel, status: t.status } : t));
    aus.agentOnboarding = onb;
  }
  const neu = JSON.stringify(aus);
  kompaktStand.anmeldung = { vorher_zeichen: text.length, nachher_zeichen: neu.length };
  return neu.length < text.length ? neu : text;
}

/**
 * P29-T8 (Koordinator 44491): Werkzeugergebnisse FRUEHERER Turns (vor der letzten User-Textnachricht) gekuerzt an den Anbieter schicken,
 * Bilder dort entfernt. Die Ergebnisse des laufenden Turns bleiben voll, damit der Anbieter-Cache innerhalb eines Turns haelt.
 * Gespeichert wird weiter das Original; Notbremse SYNAPSE_API_VERLAUF_KUERZEN=0.
 */
export const ALTES_ERGEBNIS_MAX_ZEICHEN = 800;
export const verlaufKuerzStand = { turns: 0, ergebnisse: 0, zeichen_gespart: 0 };
export function kuerzeAlteErgebnisse(verlauf: ApiNachricht[], env: NodeJS.ProcessEnv = process.env): ApiNachricht[] {
  if (env.SYNAPSE_API_VERLAUF_KUERZEN === '0') return verlauf;
  let letzte = -1;
  verlauf.forEach((n, i) => { if (n.rolle === 'user' && n.inhalt.some(b => b.typ === 'text')) letzte = i; });
  if (letzte <= 0) return verlauf;
  let gekuerzt = 0, gespart = 0;
  const aus = verlauf.map((n, i) => {
    if (i >= letzte || n.rolle !== 'user') return n;
    return { ...n, inhalt: n.inhalt.map(b => {
      if (b.typ !== 'werkzeug_ergebnis') return b;
      const hatBild = b.inhalt.some(x => x.typ === 'bild');
      const text = b.inhalt.map(x => (x.typ === 'bild' ? '[Bild entfernt]' : x.text)).join('\n');
      if (!hatBild && text.length <= ALTES_ERGEBNIS_MAX_ZEICHEN) return b;
      const neu = text.length > ALTES_ERGEBNIS_MAX_ZEICHEN
        ? text.slice(0, ALTES_ERGEBNIS_MAX_ZEICHEN) + `\n[... gekuerzt: ${text.length} Zeichen; bei Bedarf das Werkzeug erneut aufrufen]` : text;
      gekuerzt += 1; gespart += Math.max(0, b.inhalt.reduce((s, x) => s + (x.typ === 'text' ? x.text.length : 0), 0) - neu.length);
      return { ...b, inhalt: [{ typ: 'text' as const, text: neu }] };
    }) };
  });
  if (gekuerzt) { verlaufKuerzStand.turns += 1; verlaufKuerzStand.ergebnisse += gekuerzt; verlaufKuerzStand.zeichen_gespart += gespart; }
  return gekuerzt ? aus : verlauf;
}

/** Antwort des Hilfswerkzeugs aus der vollen Liste. */
export function infoAntwort(voll: ApiWerkzeugDef[], praefix: string, eingabe: Record<string, unknown>): { text: string; fehler: boolean } {
  const roh = typeof eingabe.name === 'string' ? eingabe.name.trim() : '';
  const name = roh.startsWith(praefix) ? roh.slice(praefix.length) : roh;
  const d = voll.find(x => x.name === praefix + name);
  kompaktStand.info_aufrufe += 1;
  if (!d) {
    kompaktStand.info_unbekannt += 1;
    return { text: `Unbekanntes Werkzeug "${roh}". Verfuegbar: ${voll.map(x => x.name.slice(praefix.length)).join(', ')}.`, fehler: true };
  }
  return { text: JSON.stringify({ name: d.name, beschreibung: d.beschreibung, schema: d.schema }), fehler: false };
}
