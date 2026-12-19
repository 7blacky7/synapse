/**
 * P29-T3: Ein privater ACP-Kanal pro Antigravity-Wrapper im CLI-Container.
 * Der Wrapper serialisiert Turns. Kein globales --continue und keine automatische
 * Freigabe lokaler Werkzeuge. Der ACP-Start entscheidet über die Anmeldung.
 */
import process from 'node:process';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';
import { leseSynapseZugang, type SynapseZugang } from '@synapse/agents/dist/api-worker/mcp-http-client.js';

type Kanal = Pick<ChildProcessByStdio<Writable, Readable, null>, 'stdin' | 'stdout' | 'kill' | 'once'>;
/** User 14.12.2026: Werkzeugschritte eines Turns fuer den Agenten-Verlauf (runtime.ts schreibt sie als tool_use/tool_result). */
export type WerkzeugEreignis =
  | { art: 'aufruf'; id: string; name: string; input: unknown }
  | { art: 'ergebnis'; id: string; text: string; fehler: boolean };

/**
 * Befund t107 (14.12.2026, Runtime t364): agy fragt im Container fuer JEDEN Aufruf eines MCP-Werkzeugs per
 * session/request_permission; die pauschale Absage fuehrte zu 'user denied permission for mcp(synapse/chat)' - der Agent
 * konnte nie antworten. Freigegeben wird NUR ein Werkzeug des eigenen MCP-Servers 'synapse' (in session/new angebunden),
 * mit der Option 'allow_once'. Alles andere (Datei, Terminal, fremde Server) bleibt abgelehnt. Rein; null = ablehnen.
 */
export const SYNAPSE_MCP_SERVER = 'synapse';
export function synapseFreigabeOption(params: unknown): string | null {
  const p = (params ?? {}) as { toolCall?: { rawInput?: { ServerName?: unknown }; title?: unknown; name?: unknown }; options?: unknown };
  const roh = p.toolCall?.rawInput;
  const server = roh && typeof roh.ServerName === 'string' ? roh.ServerName : null;
  const titelServer = typeof p.toolCall?.title === 'string' ? /^mcp\s*\(?\s*synapse\//i.test(p.toolCall.title) : false;
  if (server !== SYNAPSE_MCP_SERVER && !(server === null && titelServer)) return null;
  const optionen = Array.isArray(p.options) ? p.options as Array<{ optionId?: unknown; kind?: unknown }> : [];
  const einmal = optionen.find((o) => o.kind === 'allow_once' && typeof o.optionId === 'string');
  return einmal ? einmal.optionId as string : null;
}

/** Ergebnistext eines tool_call_update (ACP: content-Bloecke bzw. rawOutput), tolerant und gekappt. Rein. */
export function werkzeugErgebnisText(update: Record<string, unknown>): string {
  const teile: string[] = [];
  for (const c of Array.isArray(update.content) ? update.content : []) {
    const b = (c ?? {}) as { type?: unknown; text?: unknown; content?: { type?: unknown; text?: unknown } };
    if (typeof b.text === 'string') teile.push(b.text);
    else if (b.content && typeof b.content.text === 'string') teile.push(b.content.text);
  }
  if (!teile.length && update.rawOutput !== undefined) {
    teile.push(typeof update.rawOutput === 'string' ? update.rawOutput : JSON.stringify(update.rawOutput));
  }
  return teile.join('\n').slice(0, 200_000);
}
type Antwort = Record<string, unknown>;

export function agyUmgebung(env: Record<string, string | undefined>) {
  const { HOME, PATH, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } = env;
  return { HOME, PATH, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS };
}

/** P29-T28 C4: agy-Modell-ID (nackt, Effort im Namen) - nur dieses Format wird an ACP gegeben. */
const AGY_MODELL_ID = /^[a-z0-9._-]{1,80}$/;

export interface AgyEffort { stufe: string; gesperrteModelle: readonly string[] }

function effortVariante(neu: Antwort, modellId: string | null, effort: AgyEffort): string {
  const modelle = neu.models as { currentModelId?: unknown; availableModels?: unknown } | undefined;
  const aktuell = modellId ?? modelle?.currentModelId ?? neu.currentModelId;
  if (typeof aktuell !== 'string' || !AGY_MODELL_ID.test(aktuell)) throw new Error('agy_effort_modell_unbekannt');
  const familie = aktuell.replace(/-(none|low|medium|high|xhigh|max)$/, '');
  const variante = familie + '-' + effort.stufe;
  if (!AGY_MODELL_ID.test(variante)) throw new Error('agy_effort_nicht_verfuegbar');
  if (effort.gesperrteModelle.includes('*') || effort.gesperrteModelle.includes(variante)) {
    throw new Error('agy_effort_modell_gesperrt');
  }
  const katalog: Array<{ modelId?: unknown } | null> = Array.isArray(modelle?.availableModels) ? modelle.availableModels : [];
  // Einige ACP-Stände melden nur die aktuelle Modell-ID; dort entscheidet der bestätigte set_model-Aufruf.
  if (katalog.length && variante !== modelle?.currentModelId && !katalog.some(m => m?.modelId === variante)) {
    throw new Error('agy_effort_nicht_verfuegbar');
  }
  return variante;
}

export async function starteContainerAgy(cwd: string, modellId: string | null = null, effort?: AgyEffort) {
  if (modellId !== null && !AGY_MODELL_ID.test(modellId)) throw new Error('agy_modell_ungueltig');
  const env = process.env;
  if (!env.SYNAPSE_MCP_CONFIG_FILE || env.SYNAPSE_MCP_STRICT !== '1' ||
      !env.SYNAPSE_AGENT_TOKEN || !env.SYNAPSE_AGENT_NAME ||
      !env.SYNAPSE_PLATTFORM_LAUF || !env.SYNAPSE_HAUPTAGENT_MCP_BEARER) {
    throw new Error('agy_mcp_zugang_fehlt');
  }
  const zugang = await leseSynapseZugang(env);
  const kopf = zugang.kopf;
  if (kopf['X-Synapse-Agent'] !== env.SYNAPSE_AGENT_NAME ||
      kopf['x-synapse-agent-token'] !== env.SYNAPSE_AGENT_TOKEN ||
      kopf['x-synapse-plattform-lauf'] !== env.SYNAPSE_PLATTFORM_LAUF ||
      kopf.Authorization !== 'Bearer ' + env.SYNAPSE_HAUPTAGENT_MCP_BEARER) {
    throw new Error('agy_mcp_bindung_fehlt');
  }
  const prozess = spawn('/usr/local/bin/agy', [
    'acp', '--stdio', '--process-per-session', '--sandbox',
    '--disable-telemetry', '--include-default-customizations=false',
  ], { cwd, env: agyUmgebung(env), stdio: ['pipe', 'pipe', 'ignore'] });
  return verbindeAgy(prozess, cwd, zugang, modellId, effort);
}

export async function verbindeAgy(kind: Kanal, cwd: string, zugang: SynapseZugang, modellId: string | null = null, effort?: AgyEffort) {
  let nummer = 0;
  let geschlossen = false;
  let sessionId = '';
  let offen: { id: number; ok: (r: Antwort) => void; fehler: (e: Error) => void } | undefined;
  let turn: { text: string; ping: () => void; werkzeug?: (e: WerkzeugEreignis) => void; offen: Set<string> } | undefined;
  const zeilen = createInterface({ input: kind.stdout, crlfDelay: Infinity });

  function stop(grund = 'agy_acp_beendet') {
    if (geschlossen) return;
    geschlossen = true;
    offen?.fehler(new Error(grund));
    offen = undefined;
    process.off('exit', ende);
    zeilen.close();
    kind.stdin.destroy();
    kind.kill('SIGKILL');
  }
  const ende = () => stop();
  process.once('exit', ende);
  kind.once('close', ende);
  kind.once('error', ende);
  kind.stdin.once('error', ende);
  zeilen.once('error', ende);
  zeilen.once('close', ende);

  function sende(daten: Antwort) {
    kind.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...daten }) + '\n');
  }
  function frage(method: string, params: Antwort) {
    return new Promise<Antwort>((ok, fehler) => {
      if (geschlossen || offen) return fehler(new Error('agy_acp_nicht_bereit'));
      offen = { id: ++nummer, ok, fehler };
      sende({ id: nummer, method, params });
    });
  }

  zeilen.on('line', (zeile: string) => {
    if (geschlossen) return;
    try {
      const m = JSON.parse(zeile);
      if (m.jsonrpc !== '2.0') return stop('agy_acp_protokoll');
      if (m.method !== undefined) {
        // ACP-Clientfunktionen (Datei/Terminal) werden nicht angeboten.
        if (m.id !== undefined) {
          if (m.method === 'session/request_permission') {
            const option = synapseFreigabeOption(m.params);
            sende({ id: m.id, result: { outcome: option ? { outcome: 'selected', optionId: option } : { outcome: 'cancelled' } } });
          } else {
            sende({ id: m.id, error: { code: -32601, message: 'Method not found' } });
          }
          return;
        }
        if (m.method !== 'session/update') return;
        const { sessionId: ziel, update } = m.params;
        if (!sessionId || ziel !== sessionId) return stop('agy_acp_fremde_sitzung');
        if (!turn) return;
        if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
          if (typeof update.content.text !== 'string') return stop('agy_acp_protokoll');
          turn.text += update.content.text;
        }
        // User 14.12.2026: Werkzeugschritte fuer den Verlauf (Aufruf einmal je toolCallId, Ergebnis bei completed/failed).
        if (turn.werkzeug && typeof update.toolCallId === 'string') {
          try {
            if (update.sessionUpdate === 'tool_call' && !turn.offen.has(update.toolCallId)) {
              turn.offen.add(update.toolCallId);
              let name = typeof update.name === 'string' ? update.name : typeof update.title === 'string' ? update.title : 'werkzeug';
              let input: unknown = update.rawInput ?? update.args ?? null;
              // MCP-Aufrufe meldet agy als call_mcp_tool {ServerName, ToolName, Arguments}: wie bei Claude als mcp__<server>__<tool>.
              const roh = (input ?? {}) as { ServerName?: unknown; ToolName?: unknown; Arguments?: unknown };
              if (name === 'call_mcp_tool' && typeof roh.ToolName === 'string') {
                name = typeof roh.ServerName === 'string' ? 'mcp__' + roh.ServerName + '__' + roh.ToolName : roh.ToolName;
                input = roh.Arguments ?? null;
              }
              turn.werkzeug({ art: 'aufruf', id: update.toolCallId, name, input });
            }
            if ((update.status === 'completed' || update.status === 'failed') && turn.offen.has(update.toolCallId)) {
              turn.offen.delete(update.toolCallId);
              turn.werkzeug({ art: 'ergebnis', id: update.toolCallId, text: werkzeugErgebnisText(update), fehler: update.status === 'failed' });
            }
          } catch { /* Verlauf ist Beiwerk: nie den Turn stoeren */ }
        }
        turn.ping();
        return;
      }
      if (!offen || m.id !== offen.id) return stop('agy_acp_antwortfehler');
      if (m.error?.code === -32000 && typeof m.error.message === 'string'
          && /^Authentication required[.!]?$/i.test(m.error.message.trim())) {
        return stop('agy_anmeldung_fehlt');
      }
      if (m.error || !m.result || typeof m.result !== 'object') return stop('agy_acp_antwortfehler');
      const anfrage = offen;
      offen = undefined;
      anfrage.ok(m.result);
    } catch { stop('agy_acp_protokoll'); }
  });

  let gewaehltesModell = modellId;
  const startFrist = setTimeout(() => stop(effort ? 'agy_effort_zeitlimit' : 'agy_acp_start_zeitlimit'), 15_000);
  try {
    const init = await frage('initialize', { protocolVersion: 1, clientCapabilities: {},
      clientInfo: { name: 'synapse', version: '1' } });
    const caps = init.agentCapabilities as { mcpCapabilities?: { http?: boolean } } | undefined;
    if (init.protocolVersion !== 1 || caps?.mcpCapabilities?.http !== true) throw new Error('agy_acp_http_fehlt');
    const neu = await frage('session/new', { cwd, mcpServers: [{
      type: 'http', name: 'synapse', url: zugang.mcpUrl,
      headers: Object.entries(zugang.kopf).map(([name, value]) => ({ name, value })),
    }] });
    if (typeof neu.sessionId !== 'string' || !neu.sessionId.trim() || geschlossen) throw new Error('agy_acp_sitzung_fehlt');
    sessionId = neu.sessionId;
    // P29-T28 C4 (Beleg Koordinator, agy 1.5.30): session/set_model nimmt die volle ID samt Effort an (result {}), danach meldet agy
    // config_option_update. Ohne Modell bleibt agys Standard (currentModelId aus session/new). Fehler = Start scheitert (kein stiller Rueckfall).
    if (effort) {
      gewaehltesModell = effortVariante(neu, modellId, effort);
      try {
        await frage('session/set_model', { sessionId, modelId: gewaehltesModell });
      } catch (error) {
        if (error instanceof Error && error.message === 'agy_anmeldung_fehlt') throw error;
        throw new Error('agy_effort_nicht_bestaetigt');
      }
    } else if (modellId) {
      await frage('session/set_model', { sessionId, modelId: modellId });
    }
  } catch (e) { stop(); throw e; }
  finally { clearTimeout(startFrist); }

  async function prompt(text: string, ping: () => void, werkzeug?: (e: WerkzeugEreignis) => void): Promise<string> {
    if (turn) throw new Error('agy_acp_belegt');
    turn = { text: '', ping, werkzeug, offen: new Set() };
    try {
      const ende = await frage('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
      // Befund b4e0f25d: Grund mitgeben (nur Code, kein Inhalt), sonst ist der Abbruch im Container nicht diagnostizierbar.
      if (ende.stopReason !== 'end_turn') {
        throw new Error('agy_acp_turn_unvollstaendig_' + String(ende.stopReason ?? 'ohne').toLowerCase().replace(/[^a-z_]/g, '_').slice(0, 40));
      }
      // Befund t107 (14.12., agy_acp_turn_unvollstaendig_leer): agy beendet einen Turn regulaer (end_turn) oft nur mit Werkzeugaufrufen,
      // ohne Schlusstext. Das ist kein Absturz; frueher fuehrte es zu 3 Crashes in 60 s und zum Wrapper-Ende.
      return turn.text.trim() ? turn.text : '(Turn ohne Textantwort beendet)';
    } catch (e) { stop(); throw e; }
    finally { turn = undefined; }
  }
  return { prompt, beenden: ende, modellId: gewaehltesModell };
}
