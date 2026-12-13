#!/usr/bin/env node
import {DEFAULT_PORT} from './config.js';
import {entferneTeilprojektAuszug, listeTeilprojektAuszuege, teilprojektWurzel} from './teilprojekt-inventar.js';

const HILFE = [
  'synapse-teilprojekt inventar [--port PORT]',
  'synapse-teilprojekt entfernen PROJEKT AUSZUG-ID [--gruppe NAME | --rest NAME] [--bestaetigung CODE] [--port PORT]',
  'Vor dem Entfernen eigene Tests und Installationen beenden. --rest nur mit Namen aus dem Inventar.',
  'Ohne --bestaetigung wird nur angezeigt, welche Gruppe oder welcher Auszug entfernt würde.',
];

async function ausfuehren(args: string[]) {
  const [aktion, ...werte] = args;
  if (aktion === '--help' && werte.length === 0) return {hilfe: HILFE};
  // Nur der Paketstart im Worker liefert einen Beleg. Kein Shell-Argument, kein Diensttoken.
  if (aktion === 'holen' && !werte.length && !process.stdin.isTTY) {
    let eingabe = '';
    for await (const teil of process.stdin) {
      eingabe += teil.toString();
      if (eingabe.length > 1024) throw new Error('teilprojekt_beleg_ungueltig');
    }
    let auftrag;
    try { auftrag = JSON.parse(eingabe); } catch { throw new Error('teilprojekt_beleg_ungueltig'); }
    const {port,id,daemonId,beleg} = auftrag ?? {};
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof beleg !== 'string' || !/^[a-f0-9]{64}$/.test(beleg)) {
      throw new Error('teilprojekt_beleg_ungueltig');
    }
    const r = await fetch('http://127.0.0.1:' + port + '/teilprojekt/holen', {
      method:'POST', redirect:'error', headers:{'content-type':'application/json'},
      body: JSON.stringify({id,daemonId,beleg}),
    });
    if (!r.ok) throw new Error('teilprojekt_abgelehnt');
    return {};
  }
  const positionen: string[] = [];
  const optionen = new Map<string, string>();
  for (let n = 0; n < werte.length; n++) {
    const arg = werte[n];
    if (!arg.startsWith('--')) {
      positionen.push(arg);
      continue;
    }
    const wert = werte[++n];
    if (!['--port', '--gruppe', '--rest', '--bestaetigung'].includes(arg) || !wert || wert.startsWith('--') || optionen.has(arg)) {
      throw new Error('teilprojekt_option_ungueltig');
    }
    optionen.set(arg, wert);
  }
  const inventar = aktion === 'inventar' && positionen.length === 0 && !optionen.has('--rest') && !optionen.has('--gruppe') && !optionen.has('--bestaetigung');
  const entfernen = aktion === 'entfernen' && positionen.length === 2;
  const port = Number(optionen.get('--port') ?? DEFAULT_PORT);
  if ((!inventar && !entfernen) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('teilprojekt_aufruf_ungueltig');

  const wurzel = teilprojektWurzel();
  // V2: Anzeigen bleibt auch ohne erreichbare Projektlaufwerke möglich.
  if (inventar) return listeTeilprojektAuszuege(wurzel);
  const antwort = await fetch('http://127.0.0.1:' + port + '/teilprojekt/wurzel-pruefen', {
    method: 'POST',
    redirect: 'error',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({wurzel}),
    signal: AbortSignal.timeout(5000),
  });
  const pruefung = await antwort.json() as {success?: boolean; error?: string};
  if (!antwort.ok || pruefung.success !== true) throw new Error(pruefung.error ?? 'teilprojekt_daemon_pruefung_fehlgeschlagen');
  const [projekt, auszug_id] = positionen;
  return entferneTeilprojektAuszug(wurzel, {projekt, auszug_id, rest: optionen.get('--rest'), gruppe: optionen.get('--gruppe')}, optionen.get('--bestaetigung'));
}

ausfuehren(process.argv.slice(2)).then(antwort => {
  console.log(JSON.stringify({success: true, ...antwort}));
}).catch(error => {
  console.log(JSON.stringify({success: false, error: (error as Error).message, hilfe: HILFE}));
  process.exitCode = 1;
});
