import { spawn, type ChildProcess } from 'node:child_process'
import console from 'node:console'
import { agentLaufSchluessel } from './agent-lauf.js'
import { starteClaudeMitPromptdatei } from './claude-prompt-start.js'
import { createInterface, type Interface } from 'node:readline'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { writeFile, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { loeseRuntimePfad } from './runtime-pfad.js'
import { detectClaudeCli } from './detect.js'
import type { StreamEvent, SendMessageResult } from './types.js'
import { resolveModel, cliModelArgFuer, effortFuerCli, istCodexEintrag, cliMeldetUnbekanntesModell } from './models.js'
import { claudeToolAusgabe, pruefeToolAusgabeClaudeVersion, runtimeModStartStand } from '@synapse/core'
import { agyAboLimitReset, claudeAboLimit } from './abo-limit.js'
import { runtimeModPolicyAusUmgebung } from './runtime-mod-policy.js'

interface AgentProcess {
  agentName: string
  model: string
  proc: ChildProcess
  systemPrompt: string
  sessionId: string
  busy: boolean
  stdout: Interface
  messageQueue: Array<{ message: string; resolve: (result: SendMessageResult) => void; reject: (err: Error) => void }>
}

interface StartOptions {
  cwd?: string
  allowedTools?: string[]
  /** Pflicht fuer non-claude Provider (Gemini etc.): Projekt-Pfad fuer Skill-Files */
  projectPath?: string
  /** Pflicht fuer non-claude Provider: Projekt-Name (Synapse-DB-Lookup) */
  projectName?: string
  expertise?: string
  task?: string
  /** Stufe fuer claude --effort; fehlt sie, gilt default_effort des Modells. Nur claude-Zweig. */
  effort?: string
}

interface AgentStatus {
  agentName: string
  model: string
  busy: boolean
  pid: number
  sessionId: string
}

/** Antigravity meldet init erst nach erfolgreicher ACP-Sitzung und Modellwahl. */
function warteAufAgyStart(proc: ChildProcess, stdout: Interface, effort?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const lese = (data: Buffer) => { stderr = (stderr + data.toString()).slice(-1024) }
    const empfangen = (zeile: string) => {
      try {
        const event = JSON.parse(zeile) as { type?: string; subtype?: string }
        if (event.type !== 'system' || event.subtype !== 'init') return
        aufraeumen()
        resolve()
      } catch { /* Andere Ausgabe bestätigt den Start nicht. */ }
    }
    const fehler = (grund: string) => {
      aufraeumen()
      reject(new Error(grund))
    }
    const geschlossen = () => {
      const grund = /Fataler Fehler:\s+(agy_[a-z_]+)\b/.exec(stderr)?.[1]
      fehler(grund ?? (effort ? 'agy_effort_nicht_bestaetigt' : 'agy_acp_start_fehlgeschlagen'))
    }
    const spawnFehler = () => fehler(effort ? 'agy_effort_nicht_bestaetigt' : 'agy_acp_start_fehlgeschlagen')
    const timer = setTimeout(() => fehler(effort ? 'agy_effort_zeitlimit' : 'agy_acp_start_zeitlimit'), 22_000)
    function aufraeumen() {
      clearTimeout(timer)
      stdout.off('line', empfangen)
      proc.stderr?.off('data', lese)
      proc.off('close', geschlossen)
      proc.off('error', spawnFehler)
    }
    stdout.on('line', empfangen)
    proc.stderr?.on('data', lese)
    proc.once('close', geschlossen)
    proc.once('error', spawnFehler)
  })
}

class ProcessManager extends EventEmitter {
  private processes = new Map<string, AgentProcess>()

  async start(
    agentName: string,
    model: string,
    systemPrompt: string,
    opts?: StartOptions,
  ): Promise<void> {
    if (this.processes.has(agentLaufSchluessel(agentName))) {
      throw new Error(`Agent "${agentName}" is already running`)
    }

    const sessionId = randomUUID()
    this.emit('sitzung-start', agentName, sessionId)

    const modelEntry = resolveModel(model)
    if (!modelEntry && process.env.SYNAPSE_CLI_RECHTE === 'container') {
      throw new Error(`Unbekanntes CLI-Modell: ${model}`)
    }
    const codex = istCodexEintrag(modelEntry)
    const useNodeRuntime = codex || modelEntry?.binary === 'node'

    let proc: ChildProcess

    if (useNodeRuntime && modelEntry) {
      // Non-claude Provider via node-Subprocess (z.B. Gemini)
      // Runtime liest System-Prompt aus File (zu gross fuer ENV)
      const promptFile = join(tmpdir(), `synapse-runtime-prompt-${sessionId}.txt`)
      await writeFile(promptFile, systemPrompt, 'utf-8')

      // Resolve runtime path via require.resolve (robust gegen Workspace-Layout)
      const { createRequire } = await import('node:module')
      const requireFn = createRequire(import.meta.url)
      // P7-T13: agents hat KEINE package.json-Kante mehr zu den Runtimes (Abhaengigkeitskreis).
      // Erst require.resolve, sonst Workspace-Pfad relativ zu dieser gebauten dist-Datei.
      let runtimePath: string
      try {
        runtimePath = loeseRuntimePfad(
          codex ? '@synapse/agents/codex-runtime' : (modelEntry.runtimePath ?? '@synapse/agents-gemini/runtime'),
          dirname(fileURLToPath(import.meta.url)),
          { resolve: (s) => requireFn.resolve(s), existsSync },
        )
      } catch (err) {
        throw new Error(`Provider "${modelEntry.provider}": ${err instanceof Error ? err.message : String(err)}`)
      }

      proc = spawn(
        process.execPath,
        [runtimePath],
        {
          env: {
            ...process.env,
            SYNAPSE_WRAPPER_MODE: '1',
            SYNAPSE_AGENT_NAME: agentName,
            SYNAPSE_AGENT_MODEL: model,
            ...(codex ? {
              SYNAPSE_CODEX_MODELL_ID: modelEntry.fullId,
              SYNAPSE_AGENT_EFFORT: effortFuerCli(modelEntry, opts?.effort ?? process.env.SYNAPSE_AGENT_EFFORT, model) ?? '',
            } : {}),
            SYNAPSE_PROJECT_PATH: opts?.projectPath ?? opts?.cwd ?? process.cwd(),
            SYNAPSE_PROJECT_NAME: opts?.projectName ?? '',
            SYNAPSE_SYSTEM_PROMPT_FILE: promptFile,
            SYNAPSE_SESSION_ID: sessionId,
            SYNAPSE_AGENT_EXPERTISE: opts?.expertise ?? '',
            SYNAPSE_AGENT_TASK: opts?.task ?? '',
          },
          stdio: ['pipe', 'pipe', 'pipe'],
          cwd: opts?.cwd ?? process.cwd(),
        },
      )
    } else {
      // Default: Claude CLI
      // --model: reine Aliase (opus, fable ...) unveraendert = neueste Version;
      // versionierte Registry-Aliase (opus-4.7[1m]) als volle ID, sonst waeren
      // aeltere Versionen nicht waehlbar. Unbekanntes Modell: wie uebergeben.
      const rechteContainer = process.env.SYNAPSE_CLI_RECHTE === 'container'
      const imageVerwaltet = rechteContainer && process.env.SYNAPSE_RUNTIME_MOD_POLICY === '1'
      const modStand = runtimeModStartStand(process.env)
      if (rechteContainer && modStand.aktiv && !imageVerwaltet) throw Error('runtime_synapse_mods: verwaltetes Runtime-Image erforderlich')
      // P22-T194 (t223-Nachbesserung, D0 2445a89d): SYNAPSE_RUNTIME_MOD_POLICY=1 ist nur die Faehigkeit des Images. Verwaltet
      // gestartet wird ausschliesslich bei runtime_synapse_mods EIN im API-Startstand; nur dann traegt der CLI-Prozess die
      // Marke SYNAPSE_RUNTIME_MOD_VERWALTET=1 fuer den policyHelper. Bei AUS (Standard) liefert der Helper eine leere managed
      // Policy, und der Start ist byte-gleich zum Live-Stand (--settings disableAllHooks bzw. T190-Guard ueber --settings).
      const verwaltet = imageVerwaltet && modStand.aktiv
      const startEnv: NodeJS.ProcessEnv = { ...process.env }
      delete startEnv.SYNAPSE_RUNTIME_MOD_VERWALTET
      if (verwaltet) startEnv.SYNAPSE_RUNTIME_MOD_VERWALTET = '1'
      // Lokale Vorpruefung des Imagepakets; die CLI erhaelt dieselbe Policy ueber ihren managed policyHelper.
      if (verwaltet) {
        const policy = runtimeModPolicyAusUmgebung()
        console.error('[runtime-mods:start] ' + JSON.stringify({ stand: modStand, policy: policy.managedSettings,
          messaging: 'daemon', socket_bereit: !!process.env.SYNAPSE_CACHE_MOD_SOCKET }))
      }
      const toolAusgabe = claudeToolAusgabe(startEnv, rechteContainer)
      if (toolAusgabe.aktiv) pruefeToolAusgabeClaudeVersion(detectClaudeCli().version)
      if (rechteContainer) console.error('[tool-ausgabe:claude] ' + JSON.stringify(toolAusgabe.debug))
      const args = [
        '--print',
        '--verbose',
        '--output-format', 'stream-json',
        '--input-format', 'stream-json',
        '--model', cliModelArgFuer(model, modelEntry),
        '--session-id', sessionId,
        // P22-T66: im Runtime-Container laufen die Agenten als root, dort bricht die CLI bei bypassPermissions sofort ab
        // ("--dangerously-skip-permissions cannot be used with root/sudo privileges"). Dort dieselbe Rechte-Einstellung wie
        // der Altweg (rest-api claude-driver buildClaudeCommand): keine eingebauten Werkzeuge, dontAsk, freigeschaltet nur
        // mcp__synapse__* (unten). Gesetzt von der Agentensteuerung des Containers; ohne die Variable bleibt der Befehl gleich.
        ...(rechteContainer ? toolAusgabe.flags : ['--permission-mode', 'bypassPermissions']),
      ]

      // --effort: feste Stufe statt still effortLevel aus ~/.claude/settings.json des
      // Users. Angefragt (opts.effort) oder default_effort des Modells, geprueft gegen
      // dessen effortStufen (effortFuerCli): nicht unterstuetzt = Fehler vor dem Start,
      // kein stilles Ausweichen der CLI. Modelle ohne Stufen (haiku) bekommen kein Flag.
      const effort = effortFuerCli(modelEntry, opts?.effort, model)
      if (effort) args.push('--effort', effort)

      // P22-T6 (User): im Runtime-Container keine Claude-Code-Hooks (Nachrichten stellt der Daemon zu). Gesetzt von der
      // Agentensteuerung des Containers; ohne die Variable bleibt der Befehl unveraendert.
      if (process.env.SYNAPSE_KEINE_HOOKS === '1' && !toolAusgabe.aktiv && !verwaltet) args.push('--settings', JSON.stringify({ disableAllHooks: true }))

      if (opts?.allowedTools?.length) {
        for (const tool of opts.allowedTools) {
          args.push('--allowedTools', tool)
        }
      } else if (rechteContainer) {
        args.push('--allowedTools', 'mcp__synapse__*')
      }

      // Werkzeuge des INNEREN Claude ueber eine eigene MCP-Konfiguration
      // (Schritt 3b, auf Bitte von mcp-http). Ohne die Variable aendert sich
      // NICHTS — der heutige stdio-Weg bleibt Zeichen fuer Zeichen gleich.
      // Gesetzt wird sie allein vom Spawner und nur bei
      // SYNAPSE_AGENT_MCP_TRANSPORT=http. Fehlt sie, laeuft der innere Agent
      // weiter ueber die stdio-Konfiguration des Projekts.
      // ⚠️ Nur hier, nicht im node-Zweig: die Gemini-Runtime kennt --mcp-config
      // nicht und wuerde am unbekannten Schalter scheitern.
      if (process.env.SYNAPSE_MCP_CONFIG_FILE) {
        args.push('--mcp-config', process.env.SYNAPSE_MCP_CONFIG_FILE)
        if (process.env.SYNAPSE_MCP_STRICT === '1') args.push('--strict-mcp-config')
      }

      proc = await starteClaudeMitPromptdatei({
        agentName, sessionId, systemPrompt, args,
        env: { ...startEnv, ...toolAusgabe.env },
        cwd: opts?.cwd ?? process.cwd(),
        projectPath: opts?.projectPath ?? opts?.cwd ?? process.cwd(),
      })
    }

    const stdout = createInterface({ input: proc.stdout! })
    if (modelEntry?.provider === 'antigravity' && process.env.SYNAPSE_CLI_RECHTE === 'container') {
      try { await warteAufAgyStart(proc, stdout, opts?.effort) }
      catch (err) {
        stdout.close()
        if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
        throw err
      }
    }

    const agent: AgentProcess = {
      agentName,
      model,
      proc,
      systemPrompt,
      sessionId,
      busy: false,
      stdout,
      messageQueue: [],
    }

    proc.stderr?.on('data', (data: Buffer) => {
      this.emit('stderr', agentName, data.toString())
    })

    proc.on('exit', (code, signal) => {
      this.processes.delete(agentLaufSchluessel(agentName))
      this.emit('exit', agentName, code, signal)
    })

    proc.on('error', (err) => {
      this.processes.delete(agentLaufSchluessel(agentName))
      this.emit('error', agentName, err)
    })

    this.processes.set(agentLaufSchluessel(agentName), agent)
    this.emit('started', agentName)
  }

  async sendMessage(
    agentName: string,
    message: string,
  ): Promise<SendMessageResult> {
    const agent = this.getAgent(agentName)

    if (agent.busy) {
      return new Promise<SendMessageResult>((resolve, reject) => {
        agent.messageQueue.push({ message, resolve, reject })
      })
    }

    agent.busy = true

    try {
      return await this.writeAndCollect(agent, message)
    } finally {
      agent.busy = false
      void this.processQueue(agentName)
    }
  }

  /** Letzte Frist des Wrappers: ausschließlich sein eigenes Kind beenden. */
  forceStop(agentName: string): void {
    this.processes.get(agentLaufSchluessel(agentName))?.proc.kill('SIGKILL')
  }

  async stop(agentName: string): Promise<void> {
    const agent = this.processes.get(agentLaufSchluessel(agentName))
    if (!agent) return

    // Reject any queued messages
    for (const queued of agent.messageQueue) {
      queued.reject(new Error(`Agent "${agentName}" was stopped`))
    }
    agent.messageQueue = []

    agent.stdout.close()
    agent.proc.stdin?.end()
    agent.proc.kill('SIGTERM')

    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        agent.proc.kill('SIGKILL')
        resolve()
      }, 5000)

      agent.proc.once('exit', () => {
        clearTimeout(timeout)
        resolve()
      })
    })

    this.processes.delete(agentLaufSchluessel(agentName))
  }

  isRunning(agentName: string): boolean {
    return this.processes.has(agentLaufSchluessel(agentName))
  }

  getStatus(): Map<string, AgentStatus> {
    const status = new Map<string, AgentStatus>()
    for (const [name, agent] of this.processes) {
      status.set(name, {
        agentName: agent.agentName,
        model: agent.model,
        busy: agent.busy,
        pid: agent.proc.pid!,
        sessionId: agent.sessionId,
      })
    }
    return status
  }

  async stopAll(): Promise<void> {
    const names = [...this.processes.keys()]
    await Promise.all(names.map((name) => this.stop(name)))
  }

  private getAgent(agentName: string): AgentProcess {
    const agent = this.processes.get(agentLaufSchluessel(agentName))
    if (!agent) {
      throw new Error(`Agent "${agentName}" is not running`)
    }
    return agent
  }

  private writeAndCollect(
    agent: AgentProcess,
    message: string,
    timeoutMs: number = 120_000,
  ): Promise<SendMessageResult> {
    return new Promise((resolve, reject) => {
      const contentParts: string[] = []
      let inputTokens = 0
      let outputTokens = 0
      let lastEventTs = Date.now()
      let eventCount = 0
      let ablehnungGemeldet = false

      // Sliding timeout: resets on every event (120s without ANY event = stuck)
      let timeoutId = setTimeout(onTimeout, timeoutMs)

      function onTimeout() {
        cleanup()
        reject(
          new Error(
            `Agent "${agent.agentName}" Timeout nach ${timeoutMs / 1000}s ohne Event (${eventCount} Events total, letztes vor ${Math.round((Date.now() - lastEventTs) / 1000)}s)`,
          ),
        )
      }

      function resetTimeout() {
        clearTimeout(timeoutId)
        timeoutId = setTimeout(onTimeout, timeoutMs)
      }

      const onLine = (line: string) => {
        if (!line.trim()) return
        lastEventTs = Date.now()
        eventCount++
        resetTimeout()

        let event: StreamEvent
        try {
          event = JSON.parse(line)
        } catch {
          console.error(`[ProcessManager:${agent.agentName}] Non-JSON stdout: ${line.slice(0, 200)}`)
          return
        }

        console.error(`[ProcessManager:${agent.agentName}] Event: ${event.type}${event.type === 'result' ? ` (${event.usage?.input_tokens ?? 0}in/${event.usage?.output_tokens ?? 0}out)` : ''}`)

        // P22-T194: passive metadata observer; no hook, model call or stream mutation.
        this.emit('cli-stream', agent.agentName, event, agent.sessionId, Date.now())
        // Emit activity event for wrapper to track
        this.emit('activity', agent.agentName, event.type, eventCount)

        // P22-T58: Abo-Kontingent an den Wrapper (Claude stream-json rate_limit_event; codex-runtime sendet dasselbe Format).
        if (event.type === 'rate_limit_event') {
          const info = (event as unknown as { rate_limit_info?: Record<string, unknown> }).rate_limit_info
          if (!String(info?.rateLimitType ?? '').match(/context|kontext/i)) this.emit('kontingent', agent.agentName, info)
        } else if (event.type === 'result' && process.env.SYNAPSE_CLI_RECHTE === 'container'
          && resolveModel(agent.model)?.provider === 'antigravity') {
          const reset = agyAboLimitReset(event.result)
          if (reset) this.emit('kontingent', agent.agentName, { status: 'rejected', resetsAt: reset, rateLimitType: 'individual_quota' })
          else if (typeof event.result === 'string' && /^(?:⚠|individual quota)/i.test(event.result.trim())) {
            console.error('[ProcessManager] agy: Abo-Limit-Hinweis ohne unterstütztes Resetformat')
          }
        } else if (event.type === 'result' && (event as unknown as { is_error?: boolean }).is_error
          && typeof event.result === 'string' && resolveModel(agent.model)?.provider === 'anthropic') {
          const limit = claudeAboLimit(event.result)
          if (limit) {
            if (!limit.resetsAt) console.error('[ProcessManager] Claude Code: Abo-Limit ohne erkennbare Resetzeit')
            this.emit('kontingent', agent.agentName, { status: 'rejected', resetsAt: limit.resetsAt, rateLimitType: 'usage_limit_text' })
          } else if (/^You(?:'|’)ve hit your limit\b|\busage limit reached\b/i.test(event.result)) {
            console.error('[ProcessManager] Claude Code: Abo-Limit-Hinweis in unbekanntem Format')
          }
        }

        // P30-T9: Ablehnung (Claude stop_reason refusal; Codex-Sperrmeldung als ablehnung_event) hoechstens einmal je Turn melden.
        // KEIN Modellsprung: der Wrapper meldet nur, die API benachrichtigt den Koordinator.
        const roh = event as unknown as { type: string; stop_reason?: unknown; message?: { stop_reason?: unknown }; ablehnung?: { grund?: unknown } }
        if (!ablehnungGemeldet && (roh.type === 'ablehnung_event' || roh.stop_reason === 'refusal' || roh.message?.stop_reason === 'refusal')) {
          ablehnungGemeldet = true
          this.emit('ablehnung', agent.agentName, { grund: typeof roh.ablehnung?.grund === 'string' ? roh.ablehnung.grund : 'refusal', anfrage: message.slice(0, 500) })
        }

        if (event.type === 'assistant' && event.message?.content) {
          for (const block of event.message.content) {
            if (block.type === 'text') {
              contentParts.push(block.text)
            }
          }
        }

        if (event.type === 'result') {
          const ergebnis = event as StreamEvent & { is_error?: boolean; errors?: unknown[] }
          if (ergebnis.is_error && [ergebnis.result, ...(Array.isArray(ergebnis.errors) ? ergebnis.errors : [])].some(cliMeldetUnbekanntesModell)) {
            const grund = `CLI erkennt das konfigurierte Modell "${agent.model}" nicht (unrecognized_model)`
            cleanup()
            this.emit('modell-startfehler', agent.agentName, grund)
            reject(new Error(grund))
            return
          }
          inputTokens = event.usage?.input_tokens ?? 0
          outputTokens = event.usage?.output_tokens ?? 0
          cleanup()
          resolve({
            content: event.result ?? contentParts.join(''),
            inputTokens,
            outputTokens,
          })
        }
      }

      const onExit = (code: number | null) => {
        cleanup()
        reject(
          new Error(
            `Agent "${agent.agentName}" exited unexpectedly (code: ${code})`,
          ),
        )
      }

      const onError = (err: Error) => {
        cleanup()
        reject(err)
      }

      const cleanup = () => {
        clearTimeout(timeoutId)
        agent.stdout.off('line', onLine)
        agent.proc.off('exit', onExit)
        agent.proc.off('error', onError)
      }

      agent.stdout.on('line', onLine)
      agent.proc.once('exit', onExit)
      agent.proc.once('error', onError)

      this.emit('turn-beginn', agent.agentName, agent.sessionId, Date.now())
      const inputMsg = JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'text', text: message }],
        },
      })
      const ok = agent.proc.stdin!.write(inputMsg + '\n')
      if (!ok) {
        agent.proc.stdin!.once('drain', () => {})
      }
    })
  }

  private async processQueue(agentName: string): Promise<void> {
    const agent = this.processes.get(agentLaufSchluessel(agentName))
    if (!agent || agent.busy || agent.messageQueue.length === 0) return

    const next = agent.messageQueue.shift()!
    agent.busy = true

    try {
      const result = await this.writeAndCollect(agent, next.message)
      next.resolve(result)
    } catch (err) {
      next.reject(err instanceof Error ? err : new Error(String(err)))
    } finally {
      agent.busy = false
      void this.processQueue(agentName)
    }
  }
}

export const processManager = new ProcessManager()
export { ProcessManager }
