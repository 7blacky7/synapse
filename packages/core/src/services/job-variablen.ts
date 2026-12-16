/**
 * MODUL: job-variablen.ts (P33 Schritt 3, Kern der ENV-Ebene P34; Vorgaben thought cbde2d51 + 37b741d0)
 * ZWECK: Variablen, die Synapse selbst verwaltet und beim Ausfuehren eines shell-Jobs in dessen Umgebung setzt.
 *   Im Befehl steht nur $NAME; Werte kennt der Agent nicht und sieht sie nie (sie gehen in die Ausgabe-Maske).
 * QUELLEN (erweiterbar, je Quelle eine Funktion; eine fehlerhafte Quelle blockiert nie den Job):
 *   - endpunkte (P33): SYNAPSE_EP_<NAME>_URL/_KEY/_MODELLE fuer Endpunkte, die fuer das Projekt freigegeben sind.
 *   - geheimnisse (P34, folgt): SYNAPSE_SEC_* aus der ENV-Ebene.
 * ORT: serverseitig (Synapse-API) beim Kontext eines geclaimten Jobs (shell-exec-kontext.ts); der Daemon bekommt nur die Werte.
 * GRENZE: nur fuer Jobs mit bekannter Kennung (owner_identity_id) und nur im Heimatprojekt der Kennung
 *   (Visum-Jobs in fremden Projekten bekommen keine Variablen - deren Freigaben gelten dort nicht).
 */
import { leseEndpunkteSchalter } from './modell-endpunkte.js';
import { variablenWerte } from './modell-endpunkt-zugriff.js';

export interface JobVariablenQuelle { quelle: string; namen: string[]; fehler?: string }
export interface JobVariablen { werte: Record<string, string>; quellen: JobVariablenQuelle[] }

/** Oeffentliche Basisadresse der API fuer URL-Variablen (wie Ansicht-Links): SYNAPSE_PUBLIC_URL. */
export function oeffentlicheBasis(env: NodeJS.ProcessEnv = process.env): string | null {
  const roh = (env.SYNAPSE_PUBLIC_URL ?? '').trim();
  try { const u = new URL(roh); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? (u.origin + u.pathname).replace(/\/+$/, '') : null; } catch { return null; }
}

/** Rein, testbar: Variablennamen, die eine Shell-Umgebung nie von Synapse bekommen darf (Schutz vor Ueberschreiben). */
export function darfSetzen(name: string): boolean {
  return /^SYNAPSE_(EP|SEC)_[A-Z0-9_]{1,120}$/.test(name);
}

/**
 * Rein, testbar. LAN-Regel (User 16.12.2026, thought 0a054a78): Der Server liefert URL-Variablen mit der oeffentlichen Adresse
 * (SYNAPSE_PUBLIC_URL der eigenen Instanz). Der ausfuehrende Rechner setzt seine EIGENE API-Adresse ein, die der Tray gewaehlt hat
 * (im LAN die LAN-Adresse, sonst die oeffentliche). Weicht sie ab, bleibt die oeffentliche als <NAME>_INTERNET (Rueckfall).
 * Nur Werte mit dem Durchleitungspfad '/api/endpunkte/' werden umgeschrieben; ohne eigene Adresse bleibt alles unveraendert.
 */
export function passeUrlVariablenAn(werte: Record<string, string>, eigeneBasis: string | null | undefined): Record<string, string> {
  const basis = (eigeneBasis ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/.test(basis)) return { ...werte };
  const aus: Record<string, string> = { ...werte };
  for (const [name, wert] of Object.entries(werte)) {
    if (!/^SYNAPSE_EP_[A-Z0-9_]+_URL$/.test(name)) continue;
    const i = wert.indexOf('/api/endpunkte/');
    if (i < 0) continue;
    const neu = basis + wert.slice(i);
    if (neu !== wert) { aus[name] = neu; aus[name + '_INTERNET'] = wert; }
  }
  return aus;
}

export async function ladeJobVariablen(o: { project: string; identity_id: string | null | undefined; identity_project?: string | null }): Promise<JobVariablen> {
  const aus: JobVariablen = { werte: {}, quellen: [] };
  if (!o.identity_id) return aus;
  if (o.identity_project && o.identity_project !== o.project) return aus;
  // Quelle 1: eigene Endpunkte (P33)
  try {
    const s = await leseEndpunkteSchalter();
    if (s.aktiv) {
      const basis = oeffentlicheBasis();
      if (!basis) aus.quellen.push({ quelle: 'endpunkte', namen: [], fehler: 'SYNAPSE_PUBLIC_URL fehlt oder ungueltig' });
      else {
        const w = await variablenWerte(o.identity_id, basis);
        const namen = Object.keys(w).filter(darfSetzen);
        for (const n of namen) aus.werte[n] = w[n]!;
        aus.quellen.push({ quelle: 'endpunkte', namen });
      }
    }
  } catch (err) {
    aus.quellen.push({ quelle: 'endpunkte', namen: [], fehler: (err as { code?: string }).code ?? (err instanceof Error ? err.message.slice(0, 120) : 'fehler') });
  }
  // Quelle 2: Geheimnisse der ENV-Ebene (P34) - hier einhaengen.
  return aus;
}
