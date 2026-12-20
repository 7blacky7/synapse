/**
 * P30-T8: Ausfuehrung der Auto-Router-Wechsel ueber die vorhandenen Wege - CLI-Ziel: Plattform-Modellwechsel (mit Beenden eines
 * API-Laufs), API-Ziel: API-Laufwahl (beendet den CLI-Lauf selbst). Die Kostenbestaetigung stammt aus der ausdruecklich
 * eingetragenen Stufe (thought 42dd66f2); Rechte prueft jeder Weg erneut mit dem gespeicherten Akteur.
 */
import {
  ANBINDUNG_API_ANBIETER, listWrapperStatus, schreibeWechselZeile, stufenName, wechslePlattformAgentModell, type RouterDienste,
} from '@synapse/core';
import { beendeApiAuswahl, starteApiAuswahl } from './api-agent-auswahl.js';

const istApi = (anbieter: string): boolean => (ANBINDUNG_API_ANBIETER as readonly string[]).includes(anbieter);
const AUFTRAG = 'Der Auto-Router hat dein Modell gewechselt. Lies deine Uebergabe und arbeite an deinen offenen Aufgaben weiter.';

export const routerDienste: RouterDienste = {
  laeuft: async (z) => (await listWrapperStatus(z.project)).some((a) => a.identityId === z.identity_id && ['running', 'idle'].includes(a.status ?? '')),
  wechsle: async (w) => {
    const anlass = 'Auto-Router: ' + w.anlass;
    const grund = anlass + ' (P30-T8)';
    const api = (modell: string) => starteApiAuswahl({ identity_id: w.identity_id, modell, grund, auftrag: AUFTRAG, kosten_bestaetigt: true, wechsel_bestaetigt: true }, w.akteur, { autoRouter:true });
    if (istApi(w.nach.anbieter)) {
      await api(w.nach.modell);
      await schreibeWechselZeile(w.identity_id, { von: stufenName(w.von), nach: stufenName(w.nach), anlass, modell: w.nach.modell });
      return;
    }
    const vonApi = istApi(w.von.anbieter);
    const r = await wechslePlattformAgentModell({ identity_id: w.identity_id, runtime: w.nach.anbieter, modell: w.nach.modell, grund }, w.akteur, {
      quelle: 'auto-router', anlass,
      vorAusfuehrung: vonApi ? async () => ({ ...(await beendeApiAuswahl(w.identity_id, grund, w.akteur, { autoRouter:true })) }) : undefined,
      // Scheitert der Container-Start, laeuft der Agent mit genau dem bisherigen API-Modell weiter.
      nachFehlschlag: vonApi ? async () => ({ ...(await api(w.von.modell)) }) : undefined,
    });
    if (r.success === false) throw Object.assign(new Error(String(r.error ?? 'wechsel_fehlgeschlagen')), { code: String(r.error ?? 'wechsel_fehlgeschlagen') });
  },
};
