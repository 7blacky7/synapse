/**
 * P29-T3: API-Zugriff fuer den Dialog 'Spezialist starten'. Eigene Datei statt synapse-client.ts (dort aendert Plan 38956 schon; die Datei hat gemischte Zeilenenden).
 * Fehler tragen den Servercode (error) und den HTTP-Status; der Dialog zeigt Klartext und Code.
 */
import { apiFetch } from './auth';
import type { SpawnKoerper, SpawnOptionen } from '../components/spezialist-starten-logik';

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

/** Startet einen Spezialisten (ort=container oder pc). Der Koerper enthaelt weder Zielrechner noch Arbeitsverzeichnis noch Akteursfelder (siehe SpawnKoerper). */
export async function spawneSpezialist(project: string, koerper: SpawnKoerper): Promise<unknown> {
  const response = await apiFetch(API_BASE + '/projects/' + encodeURIComponent(project) + '/specialists/spawn', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(koerper),
  });
  if (!response.ok) throw await fehlerAus(response);
  return response.json();
}
