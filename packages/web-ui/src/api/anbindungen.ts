/** P30-T3: Zugriff auf /api/anbindungen/* (rest-api routes/anbindungen.ts) und die vorhandenen Kosten-/Key-Routen. */
import { apiFetch } from './auth';
import { fehlerMeldung, type AbgleichStand, type BudgetStandAnbieter, type AnbindungAnbieter, type AnbindungContainer, type ApiKosten } from '../views/anbindungen/anbindungen-logik';
import type { ApiBudgetStand, ApiKeyStand } from '../components/api-budget-logik';
import type { VeniceKeyStand, VeniceKeyTest } from '../views/anbindungen/venice-key-logik';
import type { KatalogAktionAntwort, KatalogStand, AuswahlZeile } from '../views/anbindungen/cli-katalog-logik';
import type { CliContainerAntwort, CliLadeErgebnis } from '../views/anbindungen/cli-container-logik';
import type { EndpunkteAntwort, EndpunktSicht, EndpunktTest, VerteilungAntwort } from '../views/anbindungen/endpunkt-logik';

async function json<T>(pfad: string, init?: RequestInit): Promise<T> {
  const r = await apiFetch(pfad, init);
  const d = await r.json().catch(() => null) as (T & { success?: boolean; error?: { code?: string; message?: string } }) | null;
  if (!r.ok || !d || d.success === false) throw new Error(fehlerMeldung(d?.error?.code ?? '', d?.error?.message ?? 'HTTP ' + r.status));
  return d;
}
const koerper = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export interface SchalterKurz { aktiv: boolean; quelle: string }
export const ladeContainer = () => json<{ schalter: SchalterKurz; container_ansicht?: { aktiv: boolean; quelle: string }; container: AnbindungContainer[] }>('/api/anbindungen/container');
export interface GoogleKeyStand {
  vorhanden: boolean; gespeichert: boolean; quelle: 'webui' | null; letzte4: string | null;
  schalter: { aktiv: boolean }; tresor: { vorhanden: boolean }; fehler: string | null;
}
export const ladeGoogleKey = () => json<{ google_key: GoogleKeyStand }>('/api/anbindungen/google-key');
export const sendeGoogleKey = (methode: 'PUT' | 'DELETE', body: Record<string, unknown>) =>
  json<{ google_key: GoogleKeyStand }>('/api/anbindungen/google-key', koerper(methode, { ...body, grund: 'Seite Anbindungen: Gemini-API-Schlüssel' }));
export const testeGoogleKey = () => json<{ test: { ok: boolean; text: string } }>('/api/anbindungen/google-key/testen', koerper('POST', {}));
export const setzeGoogleModellpreis = (modell: string, preis_ein: number, preis_aus: number) =>
  json('/api/anbindungen/modelle/' + encodeURIComponent(modell) + '/preis', koerper('PUT', { preis_ein, preis_aus, grund: 'Geprüfter Gemini-API-Tarif' }));
export const ladeModelle = () => json<{ schalter: SchalterKurz; anbieter: AnbindungAnbieter[] }>('/api/anbindungen/modelle');
/** Schalter der Seite (Sidebar-Eintrag); Lesefehler = AUS. */
export const ladeSeitenSchalter = (): Promise<boolean> =>
  json<{ seite?: SchalterKurz }>('/api/anbindungen/freigaben').then((r) => r.seite?.aktiv === true).catch(() => false);
export const setzeFreigabe = (anbieter: string, modell: string | null, frei: boolean | null) =>
  json('/api/anbindungen/freigaben', koerper('PUT', { anbieter, modell, frei, grund: 'Seite Anbindungen' }));
export const starteNeu = (runtime: string) => json('/api/anbindungen/container/' + encodeURIComponent(runtime) + '/neustart', { method: 'POST' });
export const ladeLogs = (runtime: string) => json<{ text: string }>('/api/anbindungen/container/' + encodeURIComponent(runtime) + '/logs?tail=200');
export const ladeKosten = () => {
  const jetzt = new Date();
  return json<ApiKosten>('/api/main-agent/api/kosten?seit=' + encodeURIComponent(new Date(jetzt.getFullYear(), jetzt.getMonth(), 1).toISOString()));
};
export const ladeAbgleich = () => json<AbgleichStand>('/api/anbindungen/abgleich');
export const starteAbgleich = () => json<AbgleichStand>('/api/anbindungen/abgleich', { method: 'POST' });
export const setzeSchwelle = (usd: number) => json('/api/anbindungen/guthaben-schwelle', koerper('PUT', { guthaben_schwelle_usd: usd }));
export const ladeVeniceKey = () => json<{ venice_key: VeniceKeyStand }>('/api/anbindungen/venice-key');
export const sendeVeniceKey = (methode: 'PUT' | 'DELETE', body: Record<string, unknown>) => json<{ venice_key: VeniceKeyStand }>('/api/anbindungen/venice-key', koerper(methode, body));
export const testeVeniceKey = () => json<{ test: VeniceKeyTest }>('/api/anbindungen/venice-key/testen', koerper('POST', {}));
export const ladeBudgets = () => json<BudgetStandAnbieter>('/api/anbindungen/budgets');
export const setzeBudget = (anbieter: string, grenze_usd: number | null, zeitraum: string) =>
  json<BudgetStandAnbieter>('/api/anbindungen/budgets', koerper('PUT', { anbieter, grenze_usd, zeitraum, grund: 'Seite Anbindungen: Anbieter-Budget' }));
/** P29-T3 S3: CLI-Katalog (Schalter cli_katalog); bei AUS liefert die API schalter.aktiv=false und nichts weiter. */
export const ladeKatalog = (container: string | null) =>
  json<KatalogStand>('/api/anbindungen/cli-katalog' + (container ? '?container=' + encodeURIComponent(container) : ''));
export const setzeKatalogAuswahl = (b: { container: string; cli_id: string; installieren: boolean; version_wunsch: string | null }) =>
  json<{ auswahl: AuswahlZeile }>('/api/anbindungen/cli-katalog/auswahl', koerper('PUT', b));
export const fuehreKatalogAktion = (b: { container: string; cli_id: string; aktion: string; ziel: string | null }) =>
  json<KatalogAktionAntwort>('/api/anbindungen/cli-katalog/aktion', koerper('POST', b));
/**
 * P29-T12: Zustand des gemeinsamen CLI-Containers (nur lesend, Rechte wie spawn-optionen). Wirft nie: Fehler kommen als { code, status };
 * 401/403 bleiben fuer die Anzeige stumm (cli-container-logik stumm()).
 */
export async function ladeCliContainerZustand(project: string, neu = false): Promise<CliLadeErgebnis> {
  if (!project) return { antwort: null, fehler: { code: 'kein_projekt', status: 0 } };
  try {
    const r = await apiFetch('/api/projects/' + encodeURIComponent(project) + '/cli-container-zustand' + (neu ? '?neu=1' : ''));
    const d = await r.json().catch(() => null) as (CliContainerAntwort & { error?: string }) | null;
    if (!r.ok || !d || d.success === false) return { antwort: null, fehler: { code: typeof d?.error === 'string' ? d.error : 'http_' + r.status, status: r.status } };
    return { antwort: d, fehler: null };
  } catch {
    return { antwort: null, fehler: { code: 'netz', status: 0 } };
  }
}
export const ladeApiStand = () => json<{ budget: ApiBudgetStand; api_key: ApiKeyStand }>('/api/main-agent/api');
export const sendeApiKey = (pfad: string, methode: string, body: Record<string, unknown>) =>
  json(pfad, koerper(methode, { ...body, grund: 'Seite Anbindungen: API-Schluessel' }));

// P33-T2: eigene Modell-Endpunkte (Schalter modell_endpunkte; nur User-Sitzung).
const EP = '/api/anbindungen/endpunkte';
export const ladeEndpunkte = () => json<EndpunkteAntwort>(EP);
export const speichereEndpunkt = (id: string | null, body: Record<string, unknown>) =>
  json<{ endpunkt: EndpunktSicht }>(id ? EP + '/' + encodeURIComponent(id) : EP, koerper(id ? 'PUT' : 'POST', body));
export const loescheEndpunkt = (id: string) => json<{ geloescht: boolean; modelle_entfernt: number }>(EP + '/' + encodeURIComponent(id), { method: 'DELETE' });
export const testeEndpunkt = (id: string) => json<{ test: EndpunktTest }>(EP + '/' + encodeURIComponent(id) + '/test', { method: 'POST' });
export const ladeEndpunktVerteilung = () => json<VerteilungAntwort>(EP + '/verteilung');
export const gibEndpunktFrei = (name: string, project: string) => json<{ freigegeben: boolean; schon_frei: boolean }>(EP + '/' + encodeURIComponent(name) + '/projekte', koerper('POST', { project }));
export const entzieheEndpunkt = (name: string, project: string) =>
  json<{ entzogen: number }>(EP + '/' + encodeURIComponent(name) + '/projekte/' + encodeURIComponent(project), { method: 'DELETE' });
export const importiereEndpunktModelle = (id: string, modelle: string[]) =>
  json<{ importiert: string[]; aktualisiert: string[] }>(EP + '/' + encodeURIComponent(id) + '/importieren', koerper('POST', { modelle }));
