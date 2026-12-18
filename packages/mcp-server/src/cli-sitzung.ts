import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

export function meldeLokalenCliLauf(lauf_id: string | null | undefined, ausweis: unknown): void {
  ausweis ??= process.env.SYNAPSE_AGENT_TOKEN;
  if (!lauf_id || typeof ausweis !== 'string') return;
  const sitzungs_id = process.env.SYNAPSE_CLI_SESSION_ID;
  const bind_beleg = process.env.SYNAPSE_CLI_BIND_BELEG;
  if (!sitzungs_id || !bind_beleg || !/^[0-9a-f]{64}$/.test(sitzungs_id) || !/^[0-9a-f]{64}$/.test(bind_beleg)) return;

  const bindung = JSON.stringify({ ausweis, sitzungs_id, bind_beleg, lauf_id }) + '\n';
  if (process.platform === 'win32') {
    const helfer = process.env.SYNAPSE_CLI_WRAPPER_EXE;
    if (!helfer) return;
    const kind = spawn(helfer, ['--synapse-bind-lauf'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    kind.once('error', () => { /* Ohne Bindekanal bleibt die CLI lokal nutzbar. */ });
    kind.stdin.on('error', () => { /* Helfer hat bereits beendet. */ });
    kind.stdin.end(bindung);
    return;
  }
  if (process.platform !== 'linux' && process.platform !== 'darwin') return;

  const ordner = join(homedir(), '.synapse', 'file-watcher', 'cli-sitzungen');
  const pfad = join(ordner, 'binden.sock');
  try {
    const uid = process.getuid?.();
    const info = lstatSync(ordner);
    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o777) !== 0o700) return;
    const datei = lstatSync(pfad);
    if (!datei.isSocket() || datei.uid !== uid || (datei.mode & 0o777) !== 0o600) return;
    const socket = connect(pfad);
    socket.setTimeout(1500, () => socket.destroy());
    socket.once('error', () => socket.destroy());
    socket.once('connect', () => socket.end(bindung));
  } catch { /* Die CLI kann auch ohne lokalen Bindesocket benutzt werden. */ }
}
