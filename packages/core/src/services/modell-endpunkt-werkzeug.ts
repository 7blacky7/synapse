/**
 * MODUL: modell-endpunkt-werkzeug.ts (P33 Schritt 4, User 16.12.2026, Bauplan thought cbde2d51)
 * ZWECK: Werkzeug-Aktionen (MCP project-Tool) rund um eigene Endpunkte. Identitaet NUR aus dem Ausweis-Principal
 *   des laufenden Aufrufs (aktuellerAgentPrincipal), nie aus Tool-Argumenten.
 *   endpunkte            jede Kennung: Koordinator bekommt die volle Sicht (Konto, Verteilung, Last, letzte Nutzung, Regeln),
 *                        alle anderen nur, DASS es im Projekt freigegebene Endpunkte gibt (Name, Typ, Modelle, Variablennamen).
 *   endpunkt_freigeben   Koordinator, eigenes Projekt, NUR mit user_zustimmung (Wortlaut des Users).
 *   endpunkt_entziehen   Koordinator, eigenes Projekt.
 *   endpunkt_einrichten  NUR Hauptagent (rolle main), fuer das Konto seines Users: anlegen | aendern | testen | importieren
 *                        (gefuehrte Einrichtung mit dem User, User-Wunsch 16.12. ~11:05). Schluessel geht nie zurueck.
 */
import { getPool } from '../db/client.js';
import { aktuellerAgentPrincipal } from './agent-bezug.js';
import { EndpunktFehler, importiereModelle, speichereEndpunkt, testeEndpunkt } from './modell-endpunkte.js';
import { agentenSicht, entzieheProjekt, gibProjektFrei, koordinatorSicht, pruefeEndpunktKonto, BESTANDS_KONTO, type EndpunktAkteur } from './modell-endpunkt-zugriff.js';

export const ENDPUNKT_WERKZEUG_AKTIONEN = ['endpunkte', 'endpunkt_freigeben', 'endpunkt_entziehen', 'endpunkt_einrichten'] as const;
const fehler = (code: string, details?: Record<string, unknown>): never => { throw new EndpunktFehler(code, details); };

async function aufrufer(): Promise<{ akteur: EndpunktAkteur; rolle: string; project: string; konto: string }> {
  const p = aktuellerAgentPrincipal();
  if (!p || p.art !== 'identity') return fehler('kennung_fehlt', { hinweis: 'Nur mit Agenten-Kennung (chat anmelden).' });
  const r = await getPool().query<{ rolle: string; project: string; account_id: string | null }>(
    "SELECT rolle, project, account_id::text FROM agent_identitaeten WHERE id = $1 AND status = 'aktiv'", [p.identity_id]);
  const z = r.rows[0] ?? fehler('kennung_unbekannt');
  return { akteur: { art: 'identity', identity_id: p.identity_id }, rolle: z.rolle, project: z.project, konto: z.account_id ?? BESTANDS_KONTO };
}

/** Ergebnis immer als { success, ... }; EndpunktFehler -> { success:false, error:{code,details} } (keine Ausnahme an den MCP-Rand). */
export async function endpunktWerkzeug(action: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    const a = await aufrufer();
    switch (action) {
      case 'endpunkte': {
        if (a.rolle === 'koordinator') {
          const s = await koordinatorSicht(a.akteur, typeof args.tage === 'number' ? args.tage : 30);
          return { success: true, sicht: 'koordinator', ...s, hinweis: 'Freigeben nur nach User-Zustimmung: project(action:"endpunkt_freigeben", name, user_zustimmung:"<Wortlaut des Users>").' };
        }
        return { success: true, sicht: 'agent', project: a.project, endpunkte: await agentenSicht(a.project, a.konto),
          hinweis: 'Nutzung im shell-Befehl nur ueber die Variablen ($SYNAPSE_EP_<NAME>_URL, $SYNAPSE_EP_<NAME>_KEY); Synapse setzt sie ein. Details/Freigaben: Koordinator.' };
      }
      case 'endpunkt_freigeben':
        return { success: true, ...(await gibProjektFrei(a.akteur, { name: String(args.name ?? ''), user_zustimmung: args.user_zustimmung, grund: args.grund })) };
      case 'endpunkt_entziehen':
        return { success: true, ...(await entzieheProjekt(a.akteur, { name: String(args.name ?? '') })) };
      case 'endpunkt_einrichten': {
        if (a.rolle !== 'main') fehler('recht_fehlt', { grund: 'Endpunkte richtet nur der Hauptagent mit dem User ein (oder der User in der Web-UI).' });
        const schritt = String(args.schritt ?? 'anlegen');
        const id = typeof args.id === 'string' ? args.id : null;
        const eingabe = { name: args.name, anzeige_name: args.anzeige_name, basis_url: args.basis_url, art: args.art, typ: args.typ, rechner: args.rechner, schluessel: args.schluessel, parameter: args.parameter, aktiv: args.aktiv };
        if (schritt === 'anlegen') return { success: true, endpunkt: await speichereEndpunkt(eingabe, 'hauptagent:' + (a.akteur as { identity_id: string }).identity_id, a.konto) };
        if (!id) fehler('id_fehlt', { hinweis: 'id aus der Antwort von schritt:"anlegen"' });
        if (schritt === 'aendern') { await pruefeEndpunktKonto(id!, a.konto, true); return { success: true, endpunkt: await speichereEndpunkt({ ...eingabe, id: id! }, 'hauptagent') }; }
        if (schritt === 'testen') { await pruefeEndpunktKonto(id!, a.konto, false); return { success: true, test: await testeEndpunkt(id!) }; }
        if (schritt === 'importieren') {
          await pruefeEndpunktKonto(id!, a.konto, true);
          const nur = Array.isArray(args.modelle) ? args.modelle.filter((x): x is string => typeof x === 'string') : undefined;
          return { success: true, ...(await importiereModelle(id!, nur)) };
        }
        return fehler('schritt_ungueltig', { erlaubt: ['anlegen', 'aendern', 'testen', 'importieren'] });
      }
      default:
        return fehler('aktion_unbekannt', { erlaubt: [...ENDPUNKT_WERKZEUG_AKTIONEN] });
    }
  } catch (err) {
    if (err instanceof EndpunktFehler) return { success: false, error: { code: err.code, details: err.details ?? null } };
    throw err;
  }
}
