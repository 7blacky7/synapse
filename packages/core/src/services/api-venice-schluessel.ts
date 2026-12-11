/**
 * P29-T10 Nachtrag (Koordinator 44510, User: Schluessel nur in der Oberflaeche, nie per Chat): Venice-API-Key in der Web-UI hinterlegen,
 * ersetzen, entfernen. Nur der User setzt; der Wert verlaesst den Server nie (keine Antwort, kein Log, kein Audit). Sichtbar sind nur
 * vorhanden ja/nein, Quelle (Web-UI|Env), gesetzt am und die letzten 4 Zeichen.
 * SPEICHER (Schema 190): api_venice_schluessel, genau eine Zeile (id 1), Chiffre im Server-Tresor agent-token-tresor.ts (AES-256-GCM,
 *   Schluessel nur aus Env SYNAPSE_AGENT_TOKEN_SCHLUESSEL, kein Klartext-Fallback); AAD bindet die Chiffre an 'server-geheimnis:venice_api_key'.
 * SCHALTER: derselbe wie fuer den Anthropic-Key, 'hauptagent_api_key_webui' (Standard AUS). AUS = nur Env, Hinterlegen abgelehnt (funktion_aus).
 * VORRANG (Schalter EIN): Web-UI-Key vor Env (SYNAPSE_VENICE_API_KEY, Rueckfall VENICE_API_KEY); Entfernen faellt auf Env zurueck.
 *   Ist die Chiffre nicht lesbar (Tresorschluessel fehlt oder gewechselt), gilt Env und der Fehler steht im Stand.
 * Den Klartext braucht nur der Transport/Abgleich/Key-Test ueber aktuellerVeniceKey().
 */
import { getPool } from '../db/client.js';
import { verschluesseleAgentToken, entschluesseleAgentToken, tokenSchluesselStand, TokenTresorFehler } from './agent-token-tresor.js';
import { ProfilVerwaltungFehler, pflichtText } from './agent-profil-verwalter.js';
import type { AusweisAkteur } from './agent-profil-vertrag.js';
import { leseApiKeySchalter, type ApiKeySchalterStand } from './api-schluessel-dienst.js';

export const VENICE_KEY_ENV = 'SYNAPSE_VENICE_API_KEY' as const;
export const VENICE_KEY_RUECKFALL_ENV = 'VENICE_API_KEY' as const;
/** Venice-Keys haben kein festes Praefix: mindestens 16 Zeichen aus Buchstaben, Ziffern, '.', '_' und '-' (Leerzeichen/Zeilenumbrueche werden abgeschnitten). */
export const VENICE_KEY_FORM = /^[A-Za-z0-9_.-]{16,300}$/;
const TRESOR_ID = 'server-geheimnis:venice_api_key';

/** Umgebungsvariablen; Standard = Prozessumgebung. */
type Umgebung = Record<string, string | undefined>;
const prozessUmgebung = (): Umgebung => (globalThis as { process?: { env?: Umgebung } }).process?.env ?? {};

function fehler(code: string, details?: Record<string, unknown>): never { throw new ProfilVerwaltungFehler(code, details); }
const letzte4 = (k: string): string => k.slice(-4);
const envKey = (env: Umgebung): { key: string | null; name: string | null } => {
  const a = env[VENICE_KEY_ENV]?.trim();
  if (a) return { key: a, name: VENICE_KEY_ENV };
  const b = env[VENICE_KEY_RUECKFALL_ENV]?.trim();
  return b ? { key: b, name: VENICE_KEY_RUECKFALL_ENV } : { key: null, name: null };
};

interface Zeile { chiffre: string; schluessel_id: string; letzte4: string; grund: string; gesetzt_von: string; gesetzt_am: Date }
async function leseZeile(): Promise<Zeile | null> {
  const r = await getPool().query<Zeile>('SELECT chiffre, schluessel_id, letzte4, grund, gesetzt_von, gesetzt_am FROM api_venice_schluessel WHERE id = 1');
  return r.rows[0] ?? null;
}

export interface VeniceKeyAufloesung {
  /** Klartext NUR fuer Transport, Abgleich und Key-Test; nie in Antworten, Logs oder Audit. */
  key: string | null;
  quelle: 'webui' | 'env' | null;
  fehler: string | null;
}

/** Wirksamer Key: Schalter EIN und lesbare Web-UI-Zeile -> Web-UI, sonst Env, sonst keiner. */
export async function aktuellerVeniceKey(env: Umgebung = prozessUmgebung()): Promise<VeniceKeyAufloesung> {
  const e = envKey(env);
  const schalter = await leseApiKeySchalter();
  let fehlerCode: string | null = schalter.letzter_fehler;
  if (schalter.aktiv) {
    let z: Zeile | null = null;
    try { z = await leseZeile(); } catch { fehlerCode = 'zeile_nicht_lesbar'; }
    if (z) {
      try {
        return { key: entschluesseleAgentToken(z.chiffre, TRESOR_ID, z.schluessel_id, env), quelle: 'webui', fehler: null };
      } catch (err) {
        fehlerCode = err instanceof TokenTresorFehler ? err.code : 'tresor_fehler';
      }
    }
  }
  return { key: e.key, quelle: e.key ? 'env' : null, fehler: fehlerCode };
}

export interface VeniceKeyStand {
  vorhanden: boolean;
  quelle: 'webui' | 'env' | null;
  gesetzt_am: string | null;
  letzte4: string | null;
  webui: { gespeichert: boolean; gesetzt_am: string | null; letzte4: string | null; lesbar: boolean };
  env: { vorhanden: boolean; name: string | null; letzte4: string | null };
  schalter: ApiKeySchalterStand;
  tresor: { vorhanden: boolean };
  fehler: string | null;
  /** Debugzeile: woher der Key kommt und warum. Nie ein Key-Wert. */
  debug: string;
}

/** Stand ohne Geheimnis. Fehlt die Tabelle, gilt 'keine Zeile' mit fehler zeile_nicht_lesbar. */
export async function leseVeniceKeyStand(env: Umgebung = prozessUmgebung()): Promise<VeniceKeyStand> {
  const e = envKey(env);
  const tresor = tokenSchluesselStand(env);
  let z: Zeile | null = null;
  let zeilenFehler: string | null = null;
  try { z = await leseZeile(); } catch { zeilenFehler = 'zeile_nicht_lesbar'; }
  const a = await aktuellerVeniceKey(env);
  const fehlerCode = a.fehler ?? zeilenFehler;
  const schalter = await leseApiKeySchalter();
  const wirksam4 = a.quelle === 'webui' ? z?.letzte4 ?? null : a.quelle === 'env' && e.key ? letzte4(e.key) : null;
  return {
    vorhanden: !!a.key, quelle: a.quelle, gesetzt_am: a.quelle === 'webui' && z ? z.gesetzt_am.toISOString() : null, letzte4: wirksam4,
    webui: { gespeichert: !!z, gesetzt_am: z ? z.gesetzt_am.toISOString() : null, letzte4: z?.letzte4 ?? null, lesbar: a.quelle === 'webui' },
    env: { vorhanden: !!e.key, name: e.name, letzte4: e.key ? letzte4(e.key) : null },
    schalter, tresor: { vorhanden: tresor.vorhanden }, fehler: fehlerCode,
    debug: 'quelle=' + (a.quelle ?? 'keine') + ' schalter=' + (schalter.aktiv ? 'EIN' : 'AUS') + '(' + schalter.quelle + ')'
      + ' webui_zeile=' + (z ? 'ja' : 'nein') + ' tresor=' + (tresor.vorhanden ? 'ja' : 'nein') + ' env=' + (e.key ? 'ja' : 'nein') + (fehlerCode ? ' fehler=' + fehlerCode : ''),
  };
}

/** Nur der User, nur bei Schalter EIN. Hinterlegt oder ersetzt den Key (verschluesselt); Antwort ist der Stand ohne Wert. */
export async function setzeVeniceKey(akteur: AusweisAkteur | null, e: { key: unknown; grund: unknown }, env: Umgebung = prozessUmgebung()): Promise<VeniceKeyStand> {
  if (!akteur || akteur.art !== 'user') fehler('recht_fehlt', { grund: 'Den API-Key hinterlegt nur der User' });
  if (!(await leseApiKeySchalter()).aktiv) fehler('funktion_aus', { funktion: 'hauptagent_api_key_webui' });
  const grund = pflichtText(e.grund, 'grund_fehlt');
  const key = typeof e.key === 'string' ? e.key.trim() : '';
  if (!VENICE_KEY_FORM.test(key)) fehler('api_key_ungueltig', { erwartet: "mindestens 16 Zeichen: Buchstaben, Ziffern, '.', '_' und '-'" });
  let v: { chiffre: string; schluessel_id: string };
  try {
    v = verschluesseleAgentToken(key, TRESOR_ID, env);
  } catch (err) {
    return fehler(err instanceof TokenTresorFehler ? err.code : 'tresor_fehler', { tresor: 'SYNAPSE_AGENT_TOKEN_SCHLUESSEL' });
  }
  await getPool().query(
    `INSERT INTO api_venice_schluessel (id, chiffre, schluessel_id, letzte4, grund, gesetzt_von, gesetzt_am) VALUES (1, $1, $2, $3, $4, 'user', NOW())
     ON CONFLICT (id) DO UPDATE SET chiffre=EXCLUDED.chiffre, schluessel_id=EXCLUDED.schluessel_id, letzte4=EXCLUDED.letzte4,
       grund=EXCLUDED.grund, gesetzt_von=EXCLUDED.gesetzt_von, gesetzt_am=EXCLUDED.gesetzt_am`,
    [v.chiffre, v.schluessel_id, letzte4(key), grund]);
  return leseVeniceKeyStand(env);
}

/** Nur der User (auch bei Schalter AUS, zum Aufraeumen). Danach gilt wieder Env. */
export async function entferneVeniceKey(akteur: AusweisAkteur | null, e: { grund: unknown }, env: Umgebung = prozessUmgebung()): Promise<VeniceKeyStand> {
  if (!akteur || akteur.art !== 'user') fehler('recht_fehlt', { grund: 'Den API-Key entfernt nur der User' });
  pflichtText(e.grund, 'grund_fehlt');
  await getPool().query('DELETE FROM api_venice_schluessel WHERE id = 1');
  return leseVeniceKeyStand(env);
}
