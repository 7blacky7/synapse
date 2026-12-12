import { istGueltigerHost, ProjectRestoreService } from '@synapse/core';

export const DAEMON_HOSTBINDUNG_PFAD = '/api/project-init/restore/host-binding';

export function istPcDaemonScope(scope: string | null | undefined): boolean {
  return scope === 'daemon' || scope?.startsWith('daemon:') === true;
}

export async function daemonHostFuerToken(tokenHash: string): Promise<string | null> {
  const host = await new ProjectRestoreService().daemonHost(tokenHash);
  return istGueltigerHost(host) ? host : null;
}
