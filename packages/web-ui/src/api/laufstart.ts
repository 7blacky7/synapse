import { apiFetch } from './auth';

async function senden(pfad: string, body: Record<string, unknown>) {
  const r = await apiFetch(pfad, { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body) });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d || d.success === false) {
    const code = typeof d?.error === 'string' ? d.error : d?.error?.code ?? 'HTTP ' + r.status;
    const hinweis = d?.error?.details?.hinweis;
    throw new Error(typeof hinweis === 'string' && hinweis ? code + ': ' + hinweis : code);
  }
  return d;
}

async function laufstartVorschau(pfad: string, auftrag: Record<string, unknown>) {
  const antwort = await senden(pfad, auftrag);
  if (antwort.stufe !== 'rueckfrage' || typeof antwort.bestaetigung_id !== 'string' || !antwort.vorschau) {
    throw new Error('Bestätigungsvorschau fehlt.');
  }
  return antwort;
}

function vorschauText(antwort: Awaited<ReturnType<typeof laufstartVorschau>>): string {
  const v = antwort.vorschau;
  const beschreibung = [v.name, v.startart === 'api_agent' ? 'API-Agent' : 'CLI im Container', v.ort, v.modell, v.effort]
    .filter(Boolean).join(' · ');
  return [beschreibung, v.hinweis, antwort.fall_skill ? 'Fall-Skill ' + antwort.fall_skill : ''].filter(Boolean).join('\n');
}

export async function wechsleHauptagentCli(auftrag: { runtime: string; modell?: string; effort?: string; api_beenden?: boolean }, grund: string) {
  const pfad = '/api/main-agent/wechsel';
  const antwort = await laufstartVorschau(pfad, { ...auftrag, startart: 'container_cli' });
  if (auftrag.runtime === 'agy' || auftrag.modell?.startsWith('agy/')) {
    if (!window.confirm(vorschauText(antwort) + '\n\nHauptagent-Wechsel bestätigen?')) return false;
  }
  const ergebnis = await senden(pfad, { action: 'bestaetigen', id: antwort.bestaetigung_id, grund });
  if (ergebnis.success !== true || (ergebnis.weg !== 'auftrag' && ergebnis.weg !== 'zuweisung')) {
    throw new Error('Der Server hat den Hauptagent-Wechsel nicht bestätigt.');
  }
  return true;
}

export async function laufstartMitBestaetigung(pfad: string, auftrag: Record<string, unknown>, vorgegebenerGrund?: string) {
  const antwort = await laufstartVorschau(pfad, auftrag);
  const info = vorschauText(antwort);
  const grund = vorgegebenerGrund === undefined
    ? window.prompt(info + '\n\nGrund für den Start (mindestens 10 Zeichen)')?.trim()
    : window.confirm(info + '\n\nStart bestätigen?') ? vorgegebenerGrund.trim() : null;
  if (grund === undefined || grund === null) return false;
  if (grund.length < 10) throw new Error('Der Grund braucht mindestens 10 Zeichen.');
  await senden(pfad, { action:'bestaetigen', id:antwort.bestaetigung_id, grund });
  return true;
}
