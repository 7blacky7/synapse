/**
 * MODUL: cli-katalog-ausfuehrung.ts (P29-T3 S2, CLI-Katalog)
 * ZWECK: Fuehrt eine Katalog-Aktion in einem laufenden Runtime-Container aus: `synapse-runtime cli update|rollback|list <cli> ...`
 *        ueber docker exec (derselbe Weg wie das CLI-Update F5, runtime-beobachtung.ts). Die Installation selbst entscheidet die
 *        feste Allow-List im Daemon (cli-katalog-allowlist.ts); hier wird nur ein bekannter, auswaehlbarer Katalogeintrag
 *        (installer_art npm) mit validiertem Versionsziel angestossen. Nur eigene, laufende Container mit Agent-Runtime-Image.
 *        Schluessel werden hier NIE uebergeben (Tresor-Weg ist ein eigener Schritt, Konzept 0c6c27ac Punkt 4).
 */
import { getPool, pruefeInstanzBekannt, normalisiereInstanz, pruefeVersionsZiel, speichereInstallErgebnis, CliKatalogFehler } from '@synapse/core';
import { runtimeZugriff } from './container-zugriff.js';
import { AGENT_RUNTIME_IMAGE_LABEL, istAgentRuntimeImage } from './runtime-container-spez.js';

export type KatalogAktion = 'install' | 'update' | 'rollback' | 'list';

export interface KatalogAktionErgebnis {
  ok: boolean; container: string; cli_id: string; aktion: KatalogAktion; exit_code: number | null;
  ergebnis: unknown; ausgabe: string; fehler: string | null;
  /** false = das Aktionsergebnis konnte nicht in cli_container_auswahl gespeichert werden (frueher still verschluckt). */
  ergebnis_gespeichert?: boolean;
}

export function baueKatalogBefehl(aktion: KatalogAktion, cli: string, ziel: string | null, akteur: string): string[] {
  const von = 'katalog:' + akteur.replace(/[^A-Za-z0-9_.@-]/g, '_').slice(0, 60);
  switch (aktion) {
    // install und update: neue Version daneben installieren UND den Launcher umschalten ('cli update' legt bei leerem Stand an).
    case 'install':
    case 'update': return ['synapse-runtime', 'cli', 'update', cli, ziel ?? 'latest', '--akteur', von];
    case 'rollback': return ['synapse-runtime', 'cli', 'rollback', cli, '--akteur', von];
    case 'list': return ['synapse-runtime', 'cli', 'list', cli];
  }
}

export async function fuehreKatalogAktionAus(o: {
  container: unknown; ort?: unknown; knoten_id?: unknown; cli_id: unknown; aktion: unknown; ziel?: unknown; akteur: string; timeout_ms?: number;
}): Promise<KatalogAktionErgebnis> {
  // P29-T3 Y1 (Opus-Auflage A1): Knoten-Aktionen sind noch nicht verdrahtet (Y2). NIE im gleichnamigen Server-Container ausfuehren.
  const wunsch = normalisiereInstanz(o.container, { ort: o.ort, knoten_id: o.knoten_id });
  if (wunsch.ort === 'knoten') throw new CliKatalogFehler('knoten_aktion_fehlt', 'Aktionen fuer Tray-Knoten-Instanzen sind noch nicht verfuegbar (Y2)');
  const instanz = await pruefeInstanzBekannt(wunsch);
  const container = instanz.container;
  if (typeof o.cli_id !== 'string') throw new CliKatalogFehler('cli_ungueltig', 'cli_id fehlt');
  if (o.aktion !== 'install' && o.aktion !== 'update' && o.aktion !== 'rollback' && o.aktion !== 'list') {
    throw new CliKatalogFehler('aktion_ungueltig', 'aktion muss install, update, rollback oder list sein');
  }
  const aktion: KatalogAktion = o.aktion;
  const k = await getPool().query('SELECT id, installer_art, aktiv FROM cli_katalog WHERE id = $1', [o.cli_id]);
  const eintrag = k.rows[0] as { id: string; installer_art: string; aktiv: boolean } | undefined;
  if (!eintrag || !eintrag.aktiv) throw new CliKatalogFehler('cli_unbekannt', `CLI "${o.cli_id}" ist nicht im Katalog`);
  if ((aktion === 'install' || aktion === 'update') && eintrag.installer_art !== 'npm') {
    throw new CliKatalogFehler('nicht_installierbar', `"${o.cli_id}" ist ueber die Allow-List noch nicht installierbar (installer_art ${eintrag.installer_art})`);
  }
  if (eintrag.installer_art === 'nativ') throw new CliKatalogFehler('bestand_cli', `"${o.cli_id}" wird vom Runtime-Daemon verwaltet (Bundle/Autoupdate), nicht ueber den Katalog`);
  const ziel = pruefeVersionsZiel(o.ziel);
  const zeile = await getPool().query("SELECT runtime FROM agent_runtime_instances WHERE container_name = $1 AND COALESCE(ort, 'server') = 'server' AND COALESCE(knoten_id, '') = '' ORDER BY runtime LIMIT 1", [container]);
  const rt = ((zeile.rows[0] as { runtime?: string } | undefined)?.runtime === 'codex' ? 'codex' : 'claude') as 'claude' | 'codex';
  const z = runtimeZugriff(rt);
  if (!z) throw new CliKatalogFehler('zugriff_fehlt', 'Kein Container-Zugriff fuer diese Runtime');
  await z.aufloesen?.();
  const info = await z.inspiziere(container);
  const labels = info.Config?.Labels ?? {};
  if (labels['synapse.agent-runtime'] !== 'true') throw new CliKatalogFehler('fremder_container', 'Container gehoert nicht zur Agenten-Runtime');
  if (!info.State?.Running) throw new CliKatalogFehler('container_laeuft_nicht', 'Container laeuft nicht');
  if (!(labels['synapse.runtime-image'] === AGENT_RUNTIME_IMAGE_LABEL || istAgentRuntimeImage(info.Config?.Image))) {
    throw new CliKatalogFehler('kein_agent_runtime_image', 'Container nutzt nicht das Agent-Runtime-Image');
  }
  const befehl = baueKatalogBefehl(aktion, o.cli_id, ziel, o.akteur);
  const r = await z.execCapture(container, befehl, [], o.timeout_ms ?? 900_000);
  const ausgabe = (r.stdout + (r.stderr ? '\n' + r.stderr : '')).slice(-4000);
  let ergebnis: unknown = null;
  try { ergebnis = JSON.parse(r.stdout); } catch { /* Rohausgabe bleibt in 'ausgabe' */ }
  const ok = r.exitCode === 0 && (ergebnis as { success?: boolean } | null)?.success !== false;
  const antwort: KatalogAktionErgebnis = {
    ok, container, cli_id: o.cli_id, aktion, exit_code: r.exitCode, ergebnis, ausgabe,
    fehler: ok ? null : ((ergebnis as { message?: string } | null)?.message ?? 'Aktion fehlgeschlagen (Exit ' + String(r.exitCode) + ')').slice(0, 500),
  };
  if (aktion !== 'list') antwort.ergebnis_gespeichert = await speichereInstallErgebnis(instanz, o.cli_id, { aktion, ok, exit_code: r.exitCode, ziel, fehler: antwort.fehler, zeit: new Date().toISOString() }).catch(() => false);
  return antwort;
}
