/**
 * P29-T15 (A1/Frage 1, ahorn 39002): EINE Quelle fuer die Statusprobe von Antigravity im gemeinsamen CLI-Container.
 * Der Spawn-Check des Daemons (file-watcher-daemon-ts specialist-job-worker, 'agy login --status') ruft /usr/local/bin/agy mit genau diesen sechs
 * Umgebungsvariablen aus seinem eigenen Prozess-Env auf. Die API-Probe baut dieselbe Whitelist aus dem Env des Containers (docker exec erbt es,
 * der Daemon wurde mit demselben Container-Env gestartet): env -i + nur diese Schluessel, nur wenn gesetzt. Kein Netz, keine Importe (strip-types testbar).
 * Ein Test (agy-status-p29-t15) belegt aus dem Quelltext des Workers, dass Schluessel, Pfad und Argumente gleich bleiben.
 */
export const AGY_STATUS_PFAD = '/usr/local/bin/agy';
export const AGY_STATUS_ARGS = ['login', '--status'] as const;
export const AGY_STATUS_ENV = ['HOME', 'PATH', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'] as const;

/** Befehl fuer docker exec (Env-Liste leer lassen): reduziert das Container-Env auf die Whitelist und ruft agy login --status auf. */
export function baueAgyStatusBefehl(): string[] {
  const teile = AGY_STATUS_ENV.map((k) => '${' + k + ':+"' + k + '=$' + k + '"}').join(' ');
  return ['/bin/sh', '-c', 'exec /usr/bin/env -i ' + teile + ' ' + AGY_STATUS_PFAD + ' ' + AGY_STATUS_ARGS.join(' ')];
}
