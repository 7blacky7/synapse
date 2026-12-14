#!/usr/bin/env node
/**
 * MODUL: runtime-multi.ts (P29-T3, Variante A)
 * ZWECK: Einstieg des GEMEINSAMEN CLI-Containers (synapse-runtime-cli): startet je Runtime in SYNAPSE_RUNTIME_NAMES
 *        (Standard claude,codex) einen eigenen runtime-main-Prozess mit SYNAPSE_RUNTIME_NAME=<name>. Alle Daemons melden sich
 *        ueber SYNAPSE_RUNTIME_HOST als ein Host. Absturz eines Kindes -> Neustart mit Backoff (2 s, bis 60 s; nach 5 min
 *        Laufzeit zurueckgesetzt); SIGTERM/SIGINT werden an alle Kinder weitergereicht, Ende erst wenn alle beendet sind.
 *        Ohne SYNAPSE_RUNTIME_NAMES startet nur ein Kind mit dem vorhandenen SYNAPSE_RUNTIME_NAME (Verhalten wie runtime-main).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export function runtimeNamenAusEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const roh = (env.SYNAPSE_RUNTIME_NAMES ?? '').trim();
  if (!roh) return [(env.SYNAPSE_RUNTIME_NAME ?? '').trim()].filter(Boolean);
  const erlaubt = new Set(['claude', 'codex', 'antigravity']);
  const namen = [...new Set(roh.split(',').map((s) => s.trim()).filter(Boolean))];
  const falsch = namen.filter((n) => !erlaubt.has(n));
  if (falsch.length) throw new Error(`SYNAPSE_RUNTIME_NAMES enthaelt Unbekanntes: ${falsch.join(', ')} (erlaubt: claude, codex, antigravity)`);
  return namen;
}

export function neustartWartezeitMs(fehlversuche: number): number {
  return Math.min(60_000, 2_000 * 2 ** Math.max(0, fehlversuche - 1));
}

/**
 * Eigene Umgebung je Kind im gemeinsamen Container (mehrere Namen): eigener State-Pfad (status.json), eigener Run-Pfad (daemon.pid:
 * Single-Instance-Schutz je Daemon, sonst beendet sich der zweite Daemon mit exit 0) und nur die eigene CLI (SYNAPSE_RUNTIME_CLIS:
 * kein gleichzeitiges Bundle-Kopieren/Autoupdate beider Daemons). Bei genau einem Namen bleibt alles unveraendert.
 */
export function kindEnv(env: NodeJS.ProcessEnv, name: string, mehrere: boolean): NodeJS.ProcessEnv {
  const basis: NodeJS.ProcessEnv = { ...env, SYNAPSE_RUNTIME_NAME: name };
  if (!mehrere) return basis;
  const state = (env.SYNAPSE_RUNTIME_STATE_DIR ?? '').trim() || '/state/executor';
  const run = (env.SYNAPSE_RUNTIME_RUN_DIR ?? '').trim() || '/tmp/synapse-runtime';
  // Pilot-Befund df0489e4: je Daemon eigenes config.json (synapse_api_token ist je Runtime-Scope ausgestellt) -> eigenes Konfigverzeichnis.
  const home = (env.HOME ?? '').trim() || '/root';
  const eigen: NodeJS.ProcessEnv = { SYNAPSE_RUNTIME_STATE_DIR: state + '/' + name, SYNAPSE_RUNTIME_RUN_DIR: run + '/' + name, SYNAPSE_DAEMON_CONFIG_DIR: home + '/.synapse/file-watcher/' + name };
  if (name === 'claude' || name === 'codex') eigen.SYNAPSE_RUNTIME_CLIS = name;
  return { ...basis, ...eigen };
}

export function starteMulti(env: NodeJS.ProcessEnv = process.env, log: (z: string) => void = (z) => console.log(z)): { beende: () => void } {
  const namen = runtimeNamenAusEnv(env);
  if (namen.length === 0) throw new Error('runtime-multi: weder SYNAPSE_RUNTIME_NAMES noch SYNAPSE_RUNTIME_NAME gesetzt.');
  const haupt = path.join(path.dirname(fileURLToPath(import.meta.url)), 'runtime-main.js');
  let beenden = false;
  const kinder = new Map<string, ChildProcess>();
  const fehlversuche = new Map<string, number>();
  const offen = new Set<string>(namen);

  const start = (name: string): void => {
    const t0 = Date.now();
    const kind = spawn(process.execPath, [haupt], { env: kindEnv(env, name, namen.length > 1), stdio: 'inherit' });
    kinder.set(name, kind);
    log(`[runtime-multi] ${name} gestartet (pid ${kind.pid})`);
    kind.on('exit', (code, signal) => {
      kinder.delete(name);
      if (beenden) { offen.delete(name); if (offen.size === 0) process.exit(0); return; }
      const lief = Date.now() - t0;
      const n = lief > 300_000 ? 1 : (fehlversuche.get(name) ?? 0) + 1;
      fehlversuche.set(name, n);
      const warte = neustartWartezeitMs(n);
      log(`[runtime-multi] ${name} beendet (code ${code}, signal ${signal}) - Neustart in ${warte} ms`);
      setTimeout(() => { if (!beenden) start(name); }, warte);
    });
  };

  for (const n of namen) start(n);
  const beende = (): void => {
    if (beenden) return;
    beenden = true;
    if (kinder.size === 0) process.exit(0);
    for (const k of kinder.values()) k.kill('SIGTERM');
    // Notbremse: Kinder, die nicht auf SIGTERM hoeren.
    setTimeout(() => { for (const k of kinder.values()) k.kill('SIGKILL'); }, 20_000).unref();
  };
  return { beende };
}

// Pilot-Befund df0489e4: /opt/synapse/current ist ein Symlink auf das Revisionsverzeichnis. import.meta.url ist der aufgeloeste (Real-)Pfad,
// process.argv[1] der Symlinkpfad -> der Vergleich war false und der Launcher beendete sich still mit Exit 0. Beide Seiten per realpath aufloesen.
export function istHauptmodul(argv1: string | undefined, modulUrl: string): boolean {
  if (!argv1) return false;
  try { return fs.realpathSync(fileURLToPath(modulUrl)) === fs.realpathSync(path.resolve(argv1)); } catch { return false; }
}
const eigenerStart = istHauptmodul(process.argv[1], import.meta.url);
if (eigenerStart) {
  const { beende } = starteMulti();
  process.on('SIGTERM', beende);
  process.on('SIGINT', beende);
}
