#!/usr/bin/env node
/**
 * Synapse Antigravity (agy) Specialist Runtime
 *
 * Treibt den OFFIZIELLEN `agy` CLI (Google Antigravity) headless via `agy -p`.
 *
 * ABRECHNUNG: Pro-Abo-Quota/Credits ueber die OS-Keyring-Session — KEIN API-Key.
 * Strikt getrennt vom Gemini-Adapter (@synapse/agents-gemini), der GOOGLE_API_KEY
 * (Pay-per-Token) nutzt. Provider hier: 'antigravity'. Haertung: GOOGLE_API_KEY /
 * GEMINI_API_KEY werden aus dem agy-Subprozess-env ENTFERNT, damit agy unter keinen
 * Umstaenden auf API-Key-Billing ausweichen kann.
 *
 * Zwei Modi:
 *  (A) STANDALONE (Default): `node dist/runtime.js "<prompt>"` — einmal agy -p.
 *  (B) WRAPPER_MODE (SYNAPSE_WRAPPER_MODE=1): vom Synapse-Wrapper gespawnt.
 *      Spricht das Claude-CLI-Stream-JSON-Protokoll auf stdout, liest Messages
 *      zeilenweise von stdin. Pro Inbound-Message ein `agy -p` (Folge-Turns via
 *      --continue). System-Prompt wird beim ersten Turn vorangestellt (agy hat
 *      kein --system-prompt-Flag).
 *      ENV: SYNAPSE_AGENT_NAME, SYNAPSE_AGENT_MODEL, SYNAPSE_PROJECT_PATH,
 *           SYNAPSE_PROJECT_NAME, SYNAPSE_SYSTEM_PROMPT_FILE, SYNAPSE_SESSION_ID,
 *           SYNAPSE_AGENT_EXPERTISE (optional), SYNAPSE_AGENT_TASK (optional)
 *
 * HINWEIS Kontext/Token: agy laeuft auf der Pro-Quota (nicht Token-billed) und
 * verwaltet seinen Kontext selbst. Synapses Token-Korridor/Auto-Handoff ist daher
 * fuer agy deaktiviert (corridorMin hoch); das JSONL-Token-Log ist nur eine grobe
 * Schaetzung fuer wrapper.ts:syncTokensFromHistory.
 *
 * P29-T3: Im Container stattdessen eine eigene ACP-Sitzung pro Wrapper mit HTTP-MCP.
 * CAVEAT (v1, nur lokal): Folge-Turns nutzen `agy --continue` ("juengste Conversation"). Mehrere
 * agy-Spezialisten parallel auf demselben Host koennen sich so die Conversation
 * streitig machen (Race). Fuer echte Parallelitaet braucht es spaeter pro-Agent
 * isolierte agy-Profile (eigenes Config-Home). Fuer einen einzelnen Spezialisten ok.
 */

import process from 'node:process';
import { spawn } from 'node:child_process';
import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { resolveModel } from '@synapse/agents';

const isWrapperMode = process.env.SYNAPSE_WRAPPER_MODE === '1';

/** Stream-JSON-Event auf stdout schreiben (Claude-CLI-Format) */
function emitStdout(event: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(event) + '\n');
}

/** Claude CLI nutzt '-home-blacky-dev-synapse' fuer '/home/blacky/dev/synapse' */
function dashedPath(p: string): string {
  return p.replace(/\//g, '-');
}

interface AgyResult {
  text: string;
  code: number;
}

/**
 * Ruft `agy -p` einmal auf und liefert den Antworttext.
 * firstTurn=false haengt --continue an (Folge-Turn der juengsten Conversation).
 * GOOGLE_API_KEY/GEMINI_API_KEY werden aus dem env entfernt (Trennung Pro-Abo vs API-Key).
 */
function runAgy(
  prompt: string,
  opts: { projectPath: string; firstTurn: boolean },
): Promise<AgyResult> {
  return new Promise((resolve) => {
    const args = ['-p', prompt, '--dangerously-skip-permissions', '--add-dir', opts.projectPath];
    if (!opts.firstTurn) args.push('--continue');

    const env = { ...process.env };
    delete env.GOOGLE_API_KEY;
    delete env.GEMINI_API_KEY;

    const proc = spawn('agy', args, { env, cwd: opts.projectPath, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    proc.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    proc.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    proc.on('error', (e) => {
      resolve({ text: `agy-Start fehlgeschlagen: ${e instanceof Error ? e.message : String(e)} (ist 'agy' im PATH?)`, code: 127 });
    });
    proc.on('exit', (code) => {
      if ((code ?? 0) !== 0 && !out.trim()) {
        resolve({ text: `agy exit ${code}: ${err.trim() || '(keine Ausgabe)'}`, code: code ?? 1 });
      } else {
        resolve({ text: out.trim(), code: code ?? 0 });
      }
    });
  });
}

// ---------------------------------------------------------------------------
// (A) Standalone — Direkt-Test ohne Wrapper
// ---------------------------------------------------------------------------

async function runStandalone(): Promise<void> {
  const prompt = process.argv.slice(2).join(' ') || 'Antworte mit exakt: ANTIGRAVITY_RUNTIME_OK';
  const { text, code } = await runAgy(prompt, { projectPath: process.cwd(), firstTurn: true });
  process.stdout.write(text + '\n');
  process.exit(code);
}

// ---------------------------------------------------------------------------
// (B) Wrapper Mode — vom Synapse-Wrapper gespawnt
// ---------------------------------------------------------------------------

interface WrapperEnv {
  agentName: string;
  modelAlias: string;
  projectPath: string;
  projectName: string;
  systemPromptFile?: string;
  expertise?: string;
  task?: string;
  sessionId: string;
}

function readWrapperEnv(): WrapperEnv {
  const required = (key: string): string => {
    const v = process.env[key];
    if (!v) {
      console.error(`FEHLER: ENV ${key} nicht gesetzt (WRAPPER_MODE=1 erfordert das)`);
      process.exit(1);
    }
    return v;
  };
  return {
    agentName: required('SYNAPSE_AGENT_NAME'),
    modelAlias: required('SYNAPSE_AGENT_MODEL'),
    projectPath: required('SYNAPSE_PROJECT_PATH'),
    projectName: process.env.SYNAPSE_PROJECT_NAME ?? '',
    systemPromptFile: process.env.SYNAPSE_SYSTEM_PROMPT_FILE,
    expertise: process.env.SYNAPSE_AGENT_EXPERTISE,
    task: process.env.SYNAPSE_AGENT_TASK,
    sessionId: required('SYNAPSE_SESSION_ID'),
  };
}

function extractUserInput(line: string): string {
  try {
    const msg = JSON.parse(line) as
      | string
      | { text?: string; message?: { content?: Array<{ type: string; text?: string }> } };
    if (typeof msg === 'string') return msg;
    if (msg.message?.content) {
      return msg.message.content.filter(b => b.type === 'text').map(b => b.text ?? '').join('');
    }
    if (msg.text) return msg.text;
    return JSON.stringify(msg);
  } catch {
    return line;
  }
}

async function runWrapperMode(): Promise<void> {
  const env = readWrapperEnv();
  const model = resolveModel(env.modelAlias);
  const fullId = model?.fullId ?? env.modelAlias;

  // System-Prompt: process.ts schreibt ihn IMMER in SYNAPSE_SYSTEM_PROMPT_FILE.
  let systemPrompt = '';
  if (env.systemPromptFile) {
    try { systemPrompt = await readFile(env.systemPromptFile, 'utf-8'); } catch { /* tolerant */ }
  }

  // P29-T3: Erst nach erfolgreichem ACP-Handshake als bereit melden. Kein -p-Fallback.
  if (process.env.SYNAPSE_CLI_RECHTE === 'container') {
    if (!systemPrompt.trim()) throw new Error('agy_systemprompt_fehlt');
    const { starteContainerAgy } = await import('./container-acp.js');
    // P29-T28 C4: 'agy/<id>' waehlt das agy-Modell per ACP; 'antigravity' (Sammel-Alias) laesst agys Standard.
    const agyModell = env.modelAlias.startsWith('agy/') ? env.modelAlias.slice(4) : null;
    const stufe = process.env.SYNAPSE_AGENT_EFFORT?.trim();
    let effort: import('./container-acp.js').AgyEffort | undefined;
    if (stufe) {
      const gesperrte: unknown = JSON.parse(process.env.SYNAPSE_AGY_EFFORT_GESPERRTE_MODELLE ?? 'null');
      if (!Array.isArray(gesperrte) || !gesperrte.every(z => typeof z === 'string')) throw new Error('agy_effort_startvertrag_fehlt');
      effort = { stufe, gesperrteModelle: gesperrte };
    }
    const sitzung = await starteContainerAgy(env.projectPath, agyModell, effort);
    try {
      await bedieneWrapper(env, sitzung.modellId ?? fullId, systemPrompt, sitzung.prompt);
    } finally {
      sitzung.beenden();
    }
    return;
  }
  await bedieneWrapper(env, fullId, systemPrompt);
}

async function bedieneWrapper(
  env: WrapperEnv, fullId: string, systemPrompt: string,
  acp?: (text: string, fortschritt: () => void, werkzeug?: (e: import('./container-acp.js').WerkzeugEreignis) => void) => Promise<string>,
): Promise<void> {
  // Init-Event MUSS die allererste stdout-Zeile sein.
  emitStdout({ type: 'system', subtype: 'init', session_id: env.sessionId, cwd: env.projectPath, model: fullId });

  // JSONL-Token-Log (Stub) fuer wrapper.ts:syncTokensFromHistory.
  const claudeProjectsDir = join(homedir(), '.claude', 'projects', dashedPath(env.projectPath));
  await mkdir(claudeProjectsDir, { recursive: true });
  const jsonlPath = join(claudeProjectsDir, `${env.sessionId}.jsonl`);
  await writeFile(jsonlPath, '');

  const stdinReader = createInterface({ input: process.stdin });
  let firstTurn = true;

  for await (const line of stdinReader) {
    if (!line.trim()) continue;
    const userInput = extractUserInput(line);

    // Beim ersten Turn System-Prompt voranstellen (agy hat kein --system-prompt-Flag).
    const prompt = firstTurn && systemPrompt
      ? `${systemPrompt}\n\n--- AUFGABE ---\n\n${userInput}`
      : userInput;

    // Ping-Heartbeat: Manager killt nach 120s ohne Event. agy-Tasks dauern laenger.
    // Ein hängendes ACP darf den Wrapper-Wächter nicht mit künstlichen Pings täuschen.
    const ping = () => emitStdout({ type: 'ping' });
    const pingTimer = acp ? undefined : setInterval(ping, 30_000);

    let result: AgyResult;
    // User 14.12.2026: Werkzeugschritte des Turns in Reihenfolge, fuer den Agenten-Verlauf (tool_use/tool_result unten).
    const schritte: import('./container-acp.js').WerkzeugEreignis[] = [];
    try {
      result = acp
        ? { text: await acp(prompt, ping, (e) => { schritte.push(e); }), code: 0 }
        : await runAgy(prompt, { projectPath: env.projectPath, firstTurn });
    } finally {
      clearInterval(pingTimer);
    }
    firstTurn = false;

    emitStdout({ type: 'assistant', message: { content: [{ type: 'text', text: result.text }] } });

    // P35-T37: Der Container meldet ohne CLI-Messwert keine Token-Usage.
    const usage = process.env.SYNAPSE_CLI_RECHTE === 'container' ? undefined : {
      input_tokens: Math.ceil(prompt.length / 4),
      output_tokens: Math.ceil(result.text.length / 4),
    };
    // User 14.12.2026: Der Agenten-Verlauf der Web-UI liest diese Datei im Claude-JSONL-Format (verlauf-melden.ts
    // sitzungsEintraegeAus: uuid, type user|assistant, timestamp, message.content). Frueher nur ein usage-Stub -> Antworten
    // von Antigravity erschienen nie. Eingabe ohne Startprompt; usage an der Antwort (syncTokens liest message.usage).
    const jetzt = new Date().toISOString();
    // Werkzeugschritte wie Claude Code: Aufruf als assistant tool_use, Ergebnis als user tool_result (verlauf-melden.ts).
    const werkzeugZeilen = schritte.map((s) => JSON.stringify(s.art === 'aufruf'
      ? { uuid: randomUUID(), type: 'assistant', timestamp: jetzt, sessionId: env.sessionId,
          message: { id: 'agy-' + randomUUID(), role: 'assistant', model: fullId, content: [{ type: 'tool_use', id: s.id, name: s.name, input: s.input }] } }
      : { uuid: randomUUID(), type: 'user', timestamp: jetzt, sessionId: env.sessionId,
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: s.id, content: s.text, is_error: s.fehler }] } }) + '\n').join('');
    await appendFile(jsonlPath,
      JSON.stringify({ uuid: randomUUID(), type: 'user', timestamp: jetzt, sessionId: env.sessionId,
        message: { role: 'user', content: [{ type: 'text', text: userInput }] } }) + '\n'
      + werkzeugZeilen
      + JSON.stringify({ uuid: randomUUID(), type: 'assistant', timestamp: new Date().toISOString(), sessionId: env.sessionId,
        message: { id: 'agy-' + randomUUID(), role: 'assistant', model: fullId, content: [{ type: 'text', text: result.text }],
          ...(usage ? { usage: { ...usage, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } : {}) } }) + '\n');

    // Result-Event: Turn-Ende-Signal fuer wrapper.ts.
    emitStdout({ type: 'result', result: result.text, ...(usage ? { usage } : {}) });
  }
}

async function main(): Promise<void> {
  if (isWrapperMode) await runWrapperMode();
  else await runStandalone();
}

main().catch((err) => {
  // Niemals RPC-Nutzdaten, Zugangsdaten oder ACP-Diagnosen ins Wrapper-Log übernehmen.
  const fehler = process.env.SYNAPSE_CLI_RECHTE !== 'container' ? err
    : err instanceof Error && /^agy_[a-z_]+$/.test(err.message) ? err.message : 'agy_container_fehler';
  console.error('[Antigravity Runtime] Fataler Fehler:', fehler);
  process.exit(1);
});
