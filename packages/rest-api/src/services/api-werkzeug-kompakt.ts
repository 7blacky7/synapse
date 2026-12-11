/**
 * P29-T8 (Koordinator 44472): Kontext-Last der API-Agenten senken. Die volle Synapse-Werkzeugliste (27 Werkzeuge) kostet ~56k Tokens je Schritt.
 * KOMPAKT: Kern-Werkzeuge behalten alle Parameter, aber mit gekuerzten Beschreibungen; seltene Werkzeuge erscheinen als Kurzfassung
 * (erster Satz + Liste der Aktionen, freie Parameter) und das Hilfswerkzeug werkzeug_info liefert Beschreibung und VOLLES Schema auf Abruf.
 * Alle Werkzeuge bleiben aufrufbar (Gate und Pruefung der Argumente laufen unveraendert serverseitig). Gilt fuer alle Anbieter.
 * NOTBREMSE: Env SYNAPSE_API_WERKZEUG_KOMPAKT=0 = volle Liste wie bisher. DEBUG: zustand().werkzeug_kompakt der Lauf-Verwaltung.
 */
import type { ApiWerkzeugDef } from '@synapse/core';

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
