/**
 * P29-T3: API-Zugriff fuer den Dialog 'Spezialist starten'. Eigene Datei statt synapse-client.ts (dort aendert Plan 38956 schon; die Datei hat gemischte Zeilenenden).
 * Fehler tragen den Servercode (error) und den HTTP-Status; der Dialog zeigt Klartext und Code.
 */
import { apiFetch } from './auth';
import type { SpawnKoerper, SpawnOptionen, StartErgebnis, StartVorschau } from '../components/spezialist-starten-logik';

const API_BASE = '/api';

export class SpawnFehler extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = 'SpawnFehler';
    this.code = code;
    this.status = status;
  }
}

async function fehlerAus(response: Response): Promise<SpawnFehler> {
  const daten = (await response.json().catch(() => ({}))) as { error?: unknown; message?: unknown };
  const e = daten.error;
  const objekt = e && typeof e === 'object' ? (e as { code?: unknown; message?: unknown }) : null;
  const code = typeof e === 'string' && e ? e : typeof objekt?.code === 'string' && objekt.code ? objekt.code : 'http_' + response.status;
  const nachricht = typeof daten.message === 'string' && daten.message ? daten.message : typeof objekt?.message === 'string' && objekt.message ? objekt.message : code;
  return new SpawnFehler(code, response.status, nachricht);
}

/** Lesevertrag des Servers: Schalter, Orte, Modelle samt Bereitschaft je Ort, Namensregel (codex-astra, ahorn L1 bis L3). */
export async function getSpawnOptionen(project: string): Promise<SpawnOptionen> {
  const response = await apiFetch(API_BASE + '/projects/' + encodeURIComponent(project) + '/specialists/spawn-optionen');
  if (!response.ok) throw await fehlerAus(response);
  return (await response.json()) as SpawnOptionen;
}

async function startAnfrage<T>(project: string, body: unknown, gueltig: (d: Record<string, unknown>) => boolean): Promise<T> {
  const response = await apiFetch(API_BASE + '/projects/' + encodeURIComponent(project) + '/specialists/spawn', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const daten: Record<string, unknown> | null = await response.clone().json().catch(() => null);
  if (!response.ok || !daten) throw await fehlerAus(response);
  if (!gueltig(daten)) throw daten.error ? await fehlerAus(response) : new SpawnFehler('antwort_ungueltig', response.status, 'Antwort ohne Startdaten');
  return daten as T;
}

export function pruefeAgentenStart(project: string, agents: SpawnKoerper[]): Promise<StartVorschau> {
  return startAnfrage(project, { action: 'spawn', agents }, d => d.stufe === 'rueckfrage' && typeof d.bestaetigung_id === 'string' && Array.isArray(d.agents));
}

export function bestaetigeAgentenStart(project: string, id: string, grund: string): Promise<StartErgebnis> {
  return startAnfrage(project, { action: 'bestaetigen', id, grund }, d => Array.isArray(d.results));
}
