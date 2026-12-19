/**
 * Synapse MCP - Specialist, Channel & Inbox Tools
 * Wrapper-Funktionen fuer die @synapse/agents Integration
 */

import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { writeFile, mkdir, rm, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { stoppeLokalenWrapper, removeInboxForAgent, removeWrapperStatus, upsertWrapperStatus, setzeHeartbeatBeimSpawn, EFFORT_STUFEN, beginneSitzung, registriereWrapperSkript, leseVeralteteInbox, pruefeEffort, istSkillAgentName } from '@synapse/core';
import type { WrapperStopOptionen } from '@synapse/core';

// P9-T27 Welle 2: PG-Schritte ueber austauschbaren Datenweg (Vorgabe PG; Daemon-API-Weg setzt 'api').
import { agentLaufSchluessel } from '@synapse/agents';
import { spezialistenDatenweg, holeAgentStartUmgebung } from './spezialisten-datenweg.js';
export { mitSpezialistenDatenweg, setzeAgentStartQuelle, setzeSpezialistenDatenweg, spezialistenDatenweg, pgSpezialistenDatenweg } from './spezialisten-datenweg.js';
export type { SpezialistenDatenweg, WrapperStatusZeile } from './spezialisten-datenweg.js';

import {
  bereiteMcpBrueckeVor,
  selbsttestHinweis,
  widerrufeWrapperTokens,
  McpBrueckeFehler,
} from './mcp-bruecke.js';

import {
  detectClaudeCli,
  canSpawn,
  ensureAgentDir,
  erzeugeWissen,
  readSkill,
  readStatus,
  updateSpecialist,
  removeSpecialist,
  purgeAgentDir,
  buildSpecialistPrompt,
  heartbeatController,
  ensureGeneralChannel,
  joinChannel,
  leaveChannel,
  removeAgentFromAllChannels,
  unregisterAgent,
  createChannel,
  postMessage,
  getMessages,
  listChannels,
  getChannelMembers,
  postToInbox,
  checkInbox,
  readAllSkillFiles,
  appendToSkillFile,
  readSkillFile,
  writeSkillFile,
  migrateSkillMd,
  createInitialAgent,
  effortFuerCli,
  agentLaufIdentitaet,
  leseStartFehler,
  loescheStartFehler,
  resolveModel as resolveModelAusCache,
  listAliases as listAliasesAusCache,
  type SkillFile,
  type SpecialistConfig,
  type SpecialistStatus,
} from '@synapse/agents';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Klassische Spezialisten-Runtimes und der bisherige Anthropic-API-Worker.
const SPEZIALISTEN_ANBIETER = ['anthropic', 'anthropic-api', 'google', 'antigravity', 'openai'] as const;

function resolveWrapperPath(): string {
  // ESM-compatible resolution: use createRequire to locate the wrapper binary
  const require = createRequire(import.meta.url);
  return require.resolve('@synapse/agents/dist/wrapper.js');
}

// P22-T71 B1: die Prozesspruefung beim Stop erwartet genau das Skript, das der Spawn startet (pnpm-Layout im Runtime-Image).
try {
  registriereWrapperSkript(resolveWrapperPath());
} catch (err) {
  console.error(`[Synapse] Wrapper-Skript nicht aufloesbar, Stop-Pruefung nutzt den Monorepo-Pfad: ${err}`);
}

function jsonResult(data: Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

// ---------------------------------------------------------------------------
// spawn_specialist
// ---------------------------------------------------------------------------

export async function spawnSpecialistTool(
  name: string, model: SpecialistConfig['model'] | string, expertise: string, task: string,
  project: string, projectPath: string, cwd?: string, channel?: string, allowedTools?: string[],
  keepAlive?: boolean, effort?: string, optionen?: { agyGesperrteModelle?: readonly string[]; heartbeat?: Parameters<ReturnType<typeof spezialistenDatenweg>['heartbeatBeimSpawn']>[2] },
) {
  const { mitAgentLaufUmgebung } = await import('@synapse/agents');
  const startEnv = { ...spezialistenDatenweg().wrapperUmgebung(), ...await holeAgentStartUmgebung(name, project),
    SYNAPSE_AGY_EFFORT_GESPERRTE_MODELLE: JSON.stringify(optionen?.agyGesperrteModelle ?? null) };
  return mitAgentLaufUmgebung(name, project, startEnv, () => spawnSpecialistMitUmgebung(
    name, model, expertise, task, project, projectPath, cwd, channel, allowedTools, keepAlive, effort, startEnv, optionen?.heartbeat));
}

async function spawnSpecialistMitUmgebung(
  name: string,
  model: SpecialistConfig['model'] | string,
  expertise: string,
  task: string,
  project: string,
  projectPath: string,
  cwd?: string,
  channel?: string,
  allowedTools?: string[],
  keepAlive?: boolean,
  effort?: string,
  agentStartUmgebung: Record<string,string> = {},
  heartbeat?: Parameters<ReturnType<typeof spezialistenDatenweg>['heartbeatBeimSpawn']>[2],
) {
  // 1. Modell aufloesen + provider-spezifische Checks
  const { resolveModel, listAliases, loadFromDb } = await import('@synapse/agents');
  // DB-Registry einmal laden (danach No-op). Ohne das kennt der Spawn nur
  // STATIC_FALLBACK, und ein Alias, der nur in model_registry steht, ist
  // "unbekannt". DB-Fehler: STATIC_FALLBACK mit Log.
  await loadFromDb();
  const modelEntry = resolveModel(model);
  if (!modelEntry) {
    return jsonResult({
      success: false,
      message: `Unbekanntes Modell-Alias "${model}". Verfuegbar: ${listAliases(SPEZIALISTEN_ANBIETER).join(', ')}`,
    });
  }

  // 1b. Effort pruefen, bevor irgendetwas angelegt wird. Wirksame Stufe: angefragt
  //     oder default_effort des Modells; undefined = kein Flag (haiku, Gemini).
  const agyContainer = modelEntry.provider === 'antigravity' && process.env.SYNAPSE_CLI_RECHTE === 'container';
  let effortWirksam: string | undefined;
  try {
    effortWirksam = agyContainer ? pruefeEffort(effort) : effortFuerCli(modelEntry, effort, model);
  } catch (err) {
    return jsonResult({ success: false, message: err instanceof Error ? err.message : String(err) });
  }
  const effortHinweis = effort && !effortWirksam
    ? `effort "${effort}" ignoriert: Modell "${model}" laeuft nicht ueber die claude-CLI (Runtime ohne --effort).`
    : undefined;

  // 2a. Provider-spezifischer Binary-Check
  if (modelEntry.binary === 'claude') {
    const cliInfo = detectClaudeCli();
    if (!cliInfo.available) {
      return jsonResult({
        success: false,
        message: 'Claude CLI nicht gefunden. Installiere claude (npm i -g @anthropic-ai/claude-code) und stelle sicher, dass "claude" im PATH ist.',
      });
    }
  }
  // (binary='node': process.ts macht require.resolve, eigene Error wenn fail)

  // 2b. ENV-Pre-Spawn-Check (S4 — verhindert Endlos-Respawn-Loop bei fehlendem API-Key)
  if (modelEntry.envRequired.length > 0) {
    const useEmbeddingKey = (process.env.SYNAPSE_GEMINI_USE_EMBEDDING_KEY ?? 'true').toLowerCase() !== 'false';
    const missing = modelEntry.envRequired.filter(envName => {
      // Wenn USE_EMBEDDING_KEY=true, ist GOOGLE_API_KEY ueber ENV verfuegbar
      // Sonst muss er in provider_credentials stehen (Check passiert in der Runtime)
      if (envName === 'GOOGLE_API_KEY' && useEmbeddingKey) {
        return !process.env.GOOGLE_API_KEY;
      }
      return !process.env[envName];
    });
    if (missing.length > 0) {
      return jsonResult({
        success: false,
        message: `Modell "${model}" (provider: ${modelEntry.provider}) benoetigt ENV-Variablen: ${missing.join(', ')}. Setze sie oder konfiguriere SYNAPSE_GEMINI_USE_EMBEDDING_KEY=false + provider_credentials-Tabelle.`,
      });
    }
  }

  // 3. Limit pruefen
  const spawnCheck = await canSpawn(projectPath);
  if (!spawnCheck.ok) {
    return jsonResult({
      success: false,
      message: spawnCheck.reason ?? 'Specialist-Limit erreicht.',
    });
  }

  // 3. Agent-Verzeichnis erstellen
  // Bleibt auch im api-Modus: hier liegen die Wrapper-Logs (Schritt 9), und die
  // schreibt dieser Prozess, nicht der Wrapper. Das Verzeichnis ist damit kein
  // Wissensspeicher mehr, sondern nur noch ein Logordner.
  // P22-T66: im Runtime-Container gibt es /projects/<name> ohne Checkout nicht; der Projektordner ist aber der Arbeitsordner
  // der CLI (fehlt er, meldet Node nur "spawn claude ENOENT"). Gesetzt von der Agentensteuerung des Containers; idempotent.
  if (process.env.SYNAPSE_PROJEKTORDNER_ANLEGEN === '1') await mkdir(join(projectPath, '.synapse', 'agents'), { recursive: true });
  await ensureAgentDir(projectPath, name);

  // 3b. Wissensschicht: woher kommt das Wissen dieses Spezialisten?
  //     Vorgabe 'datei' — dann passiert unten Zeichen fuer Zeichen dasselbe wie
  //     bisher (dieselben Funktionen aus @synapse/agents, kein Nachbau).
  const wissen = erzeugeWissen({
    projekt: project,
    projektPfad: projectPath,
    promptPfad: join(projectPath, '.synapse', 'agents', name, 'system-prompt.txt'),
    log: (msg, ...args) => console.error(`[Synapse][wissen] ${msg}`, ...args),
  });

  // 4. Wissen anlegen (nur falls neu) und lesen.
  //    ⚠️ Das Anlegen entscheidet die Schicht selbst und ruehrt vorhandenes
  //    Wissen NICHT an. Vorher stand hier eine Fallunterscheidung beim Aufrufer
  //    ('nichts gelesen? dann anlegen') — die ist ueber zwei Aufrufe ein
  //    Wettlauf, den zwei gleichzeitige Spawns desselben Namens verlieren
  //    koennen, und der Verlierer waere das gelernte Wissen.
  const angelegt = await wissen.legeAn(name, model, expertise);
  const gelesen = await wissen.liesAlles(name);
  if (!gelesen) {
    return jsonResult({
      success: false,
      message:
        `Spawn abgebrochen — Wissen fuer "${name}" ist auch nach dem Anlegen nicht lesbar ` +
        `(Quelle: ${wissen.art}, anlegen: ${angelegt.grund}). Ohne Wissen bekaeme der Agent einen ` +
        `leeren Kopf, und das faellt spaeter niemandem auf.`,
    });
  }
  const skill = gelesen.text;

  // 5. System-Prompt bauen (memory entfaellt — context.md ist Teil der Skills)
  // model wird widened auf string fuer Provider-Erweiterung; SpecialistConfig
  // hat noch closed Claude-Union, deshalb hier cast.
  const config: SpecialistConfig = {
    name,
    model: model as SpecialistConfig['model'],
    expertise,
    task,
    project,
    cwd,
    channel,
    allowedTools,
    effort: effortWirksam,
  };
  // Nur der Daemon installiert diese Quelle; keine Token in Job-Args/Antworten.
  // Startumgebung wurde vor dem ersten Wissenszugriff bezogen.
  const tokenAnmeldung = !!agentStartUmgebung.SYNAPSE_AGENT_TOKEN;
  let systemPrompt = buildSpecialistPrompt(config, skill, tokenAnmeldung);

  // 6b. MCP-Bruecke (Schritt 3b): bekommt der INNERE Claude seine Werkzeuge ueber
  //     HTTP statt ueber einen lokalen stdio-Prozess mit Datenbankverbindung?
  //     Vorgabe bleibt stdio. Schlaegt der verlangte HTTP-Weg fehl, bricht der
  //     Spawn hier ab — ein tauber Agent waere nicht als Defekt erkennbar.
  let mcpBruecke;
  try {
    mcpBruecke = await bereiteMcpBrueckeVor(projectPath, name, tokenAnmeldung);
  } catch (err) {
    if (err instanceof McpBrueckeFehler) {
      return jsonResult({
        success: false,
        message: `Spawn abgebrochen — MCP-Bruecke nicht benutzbar: ${err.message}`,
      });
    }
    throw err;
  }
  if (mcpBruecke.aktiv && mcpBruecke.werkzeuge) {
    systemPrompt += selbsttestHinweis(mcpBruecke.werkzeuge);
  }

  // 7. System-Prompt ablegen (zu gross fuer eine Umgebungsvariable).
  //    'datei': dieselbe Datei wie bisher. 'api': ueber die Wissens-Routen — dann
  //    liegt auf der Platte nichts mehr, was der Wrapper zum Starten braucht.
  const promptFile = join(projectPath, '.synapse', 'agents', name, 'system-prompt.txt');
  await wissen.legeSystemPromptAb(name, systemPrompt);

  // 8. General-Channel sicherstellen und Agent joinen
  const datenweg = spezialistenDatenweg();
  await datenweg.generalChannel(project, name, name);
  if (channel && channel !== `${project}-general`) {
    await datenweg.channelBeitreten(project, channel, name);
  }

  // 8b. P15-T32: Spawn = NEUE Sitzung, auch wenn der Name noch eine aktive Vorsitzung hat (Stop ohne Purge,
  //     Neu-Spawn unter altem Namen): Broadcasts von vorher sind nicht offen, Fehlermuster frisch; an den
  //     Namen adressierte Events bleiben. Die Rotation (wrapper.ts rotateAgent) und der keep_alive-Neustart
  //     laufen NICHT hier durch und behalten ihre unquittierten Events. Der System-Prompt (prompts.ts) ist
  //     bei Spawn und Rotation derselbe - nur hier ist das Ereignis eindeutig. PG-Ausfall blockiert nicht.
  try {
    await datenweg.sitzungNeu(name, project);
  } catch (err) {
    console.error(`[Synapse] Sitzungsbeginn fuer "${name}" nicht gesetzt (non-fatal): ${err}`);
  }

  // 9. Wrapper als DETACHED Prozess starten
  const { agentLaufIdentitaet, agentLaufPfad } = await import('@synapse/agents');
  const identityId = agentLaufIdentitaet(name);
  const socketDir = identityId ? agentLaufPfad(projectPath, name) : join(projectPath, '.synapse', 'sockets');
  await mkdir(socketDir, { recursive: true });
  const socketPath = join(socketDir, `${name}.sock`);

  const wrapperPath = resolveWrapperPath();

  // Log-Datei fuer Wrapper-Stderr (Debugging)
  const logDir = join(agentLaufPfad(projectPath, name), 'logs');
  await mkdir(logDir, { recursive: true });
  const { openSync } = await import('node:fs');
  const logFd = openSync(join(logDir, 'wrapper.log'), 'a');

  const wrapperUmgebung = { ...process.env, ...datenweg.wrapperUmgebung(), ...agentStartUmgebung };
  // Nie einen Ausweis oder dessen Varianten vom Elternprozess erben, auch bei AUS.
  // Nur die ausdrueckliche Startquelle darf den Ausweis dieses Kindes setzen.
  for (const key of Object.keys(wrapperUmgebung)) {
    if (key === 'SYNAPSE_AGENT_TOKEN' || key.startsWith('SYNAPSE_AGENT_TOKEN_') || key === 'SYNAPSE_AGENT_IDENTITY_ID') delete wrapperUmgebung[key];
  }
  if (tokenAnmeldung) wrapperUmgebung.SYNAPSE_AGENT_TOKEN = agentStartUmgebung.SYNAPSE_AGENT_TOKEN;
  if (identityId) wrapperUmgebung.SYNAPSE_AGENT_IDENTITY_ID = identityId;
  // P22-T66: hoechstens EIN Wrapper je Identitaet. Ein alter (z. B. nach CLI-Startfehler haengengebliebener) liefe sonst
  // neben dem neuen weiter; der neue loescht dessen Socket, der alte bliebe als unerreichbare Leiche stehen.
  if (identityId) await beendeAltenIdentitaetsWrapper(projectPath, name);
  await loescheStartFehler(projectPath, name);
  // P22-T66: Hauptagent im Runtime-Container: Synapse-Werkzeuge wie im Altweg ueber eine eigene MCP-Config (http zur API,
  //          Werkzeugprofil main-synapse). P22-T82: ebenso jeder Spezialist im Container (eigener Bearer, kein Werkzeugprofil). Die Datei traegt KEIN Geheimnis: Bearer und Ausweis stehen als Env-Referenz darin
  //          und kommen nur ueber die Wrapper-Umgebung. Ohne Zugang kein Start - ein Main ohne Werkzeuge waere nutzlos.
  let hauptagentMcp: { configPfad: string; bearer: string } | null = null;
  // P22-T117 (R2): Lauf-Nachweis dieses Plattform-Laufs. Rohwert nur in der Wrapper-Umgebung (Header-Referenz in der Config),
  // nach aussen nur der Hash (Spawn-Ergebnis -> startrezept.plattform_modell.lauf_hash). Externe Ausweis-Uebernahmen haben ihn nicht.
  const plattformLauf = randomBytes(24).toString('hex');
  const datenwegMcp = spezialistenDatenweg();
  if (!mcpBruecke.aktiv && identityId && tokenAnmeldung && process.env.SYNAPSE_CLI_RECHTE === 'container' && datenwegMcp.hauptagentMcp) {
    try {
      const zugang = await datenwegMcp.hauptagentMcp(name, project);
      // P22-T82: Spezialisten im Container bekommen denselben Weg ohne Werkzeugprofil (Rechte aus dem Ausweis).
      const profil = zugang.werkzeugprofil === undefined ? 'main-synapse' : zugang.werkzeugprofil;
      const configPfad = join(socketDir, 'mcp-hauptagent.json');
      await writeFile(configPfad, JSON.stringify({
        mcpServers: {
          synapse: {
            type: 'http',
            url: zugang.url,
            headers: {
              Authorization: 'Bearer ${SYNAPSE_HAUPTAGENT_MCP_BEARER}',
              ...(profil ? { 'X-Synapse-Werkzeugprofil': profil } : {}),
              'X-Synapse-Agent': name,
              'x-synapse-agent-token': '${SYNAPSE_AGENT_TOKEN}',
              'x-synapse-plattform-lauf': '${SYNAPSE_PLATTFORM_LAUF}',
            },
          },
        },
      }, null, 2), { encoding: 'utf-8', mode: 0o600 });
      hauptagentMcp = { configPfad, bearer: zugang.bearer };
    } catch (err) {
      return jsonResult({
        success: false,
        message: `Spawn abgebrochen — MCP-Zugang des Hauptagenten nicht verfuegbar: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
  const wrapper = spawn('node', [wrapperPath], {
    env: {
      ...wrapperUmgebung,
      SYNAPSE_AGENT_NAME: name,
      SYNAPSE_AGENT_MODEL: model,
      // Immer ausdruecklich setzen: ein Spawn aus einem Spezialisten heraus erbt sonst
      // ueber ...process.env dessen Stufe. Leer = Standard des Modells bzw. kein Flag.
      SYNAPSE_AGENT_EFFORT: effortWirksam ?? '',
      SYNAPSE_PROJECT_NAME: project,
      SYNAPSE_PROJECT_PATH: projectPath,
      SYNAPSE_SOCKET_PATH: socketPath,
      // ⚠️ Den Pfad gibt es nur im Vorgabe-Weg. Im api-Modus wird er BEWUSST nicht
      // gesetzt: ein alter Wrapper (eigener Prozess, laedt seinen Code beim Start —
      // die laufen nach einer Aenderung tagelang weiter) scheitert dann sofort und
      // sichtbar an validateEnv, statt still die Platte zu lesen und dabei wie eine
      // gelungene Umstellung auszusehen.
      ...(wissen.art === 'datei' ? { SYNAPSE_SYSTEM_PROMPT_FILE: promptFile } : {}),
      SYNAPSE_AGENT_CWD: cwd ?? projectPath,
      ...(allowedTools?.length ? { SYNAPSE_ALLOWED_TOOLS: allowedTools.join(',') } : {}),
      ...(keepAlive ? { SYNAPSE_KEEP_ALIVE: '1' } : {}),
      // Schritt 3b: eigene MCP-Konfiguration fuer den inneren Claude. Der Wrapper
      // reicht sie als --mcp-config <datei> --strict-mcp-config an die CLI weiter
      // (packages/agents/src/process.ts). Ist die Variable nicht gesetzt, gilt der
      // heutige Weg: die CLI erbt die .mcp.json der Maschine.
      ...(mcpBruecke.aktiv && mcpBruecke.configPfad
        ? { SYNAPSE_MCP_CONFIG_FILE: mcpBruecke.configPfad, SYNAPSE_MCP_STRICT: '1' }
        : {}),
      // P22-T66: Identitaets-MCP-Config des Hauptagenten im Container (Bearer nur hier, Referenz in der Datei).
      ...(hauptagentMcp
        ? { SYNAPSE_MCP_CONFIG_FILE: hauptagentMcp.configPfad, SYNAPSE_MCP_STRICT: '1', SYNAPSE_HAUPTAGENT_MCP_BEARER: hauptagentMcp.bearer, SYNAPSE_PLATTFORM_LAUF: plattformLauf }
        : {}),
    },
    // P22-T71: im Projektordner starten (wie die Prozesspruefung beim Stop erwartet), nicht im cwd des Daemons.
    cwd: projectPath,
    detached: true,
    stdio: ['ignore', 'ignore', logFd],
  });
  wrapper.unref();

  const wrapperPid = wrapper.pid ?? 0;

  // 10. Kurz warten und dann verbinden
  await new Promise((resolve) => setTimeout(resolve, 1500));

  try {
    await heartbeatController.connectToWrapper(name, socketPath);
  } catch (err) {
    // Verbindung fehlgeschlagen — Wrapper koennte noch starten
    console.error(`[Synapse] Konnte nicht sofort zu Wrapper "${name}" verbinden: ${err}`);
  }

  // 10b. P22-T66: Identitaets-Laeufe (Hauptagent im Container): pruefen, ob der Wrapper den CLI-Start ueberlebt. Ein
  //      Startfehler (Rechte als root, Projektordner, Login) beendet ihn; dann den Grund melden statt eines scheinbar
  //      gestarteten Agenten (sonst nur "main_turn_fehlgeschlagen" ohne Ursache beim naechsten Turn).
  if (identityId && wrapperPid) {
    const agyEffort = agyContainer && effortWirksam;
    const grund = agyContainer
      ? await pruefeWrapperStart(projectPath, name, wrapperPid, 30_000, socketPath,
        agyEffort ? 'agy_effort_zeitlimit' : 'agy_acp_start_zeitlimit')
      : await pruefeWrapperStart(projectPath, name, wrapperPid);
    if (grund) {
      await heartbeatController.disconnectFromWrapper(name).catch(() => undefined);
      if (agyContainer && wrapper.exitCode === null && wrapper.signalCode === null) wrapper.kill('SIGTERM');
      if (agyContainer && /\bagy_anmeldung_fehlt\b/.test(grund)) {
        return jsonResult({ success: false, error: 'agy_anmeldung_fehlt',
          message: 'Antigravity meldet fehlende Anmeldung. Im Terminal dieses CLI-Containers anmelden und den Start erneut anfordern.' });
      }
      if (agyEffort) {
        const code = /\b(agy_effort_[a-z_]+)\b/.exec(grund)?.[1] ?? 'agy_effort_nicht_bestaetigt';
        const hinweis = code === 'agy_effort_modell_gesperrt' ? 'Die passende Antigravity-Variante ist in Anbindungen gesperrt.'
          : `Antigravity hat Effort "${effortWirksam}" nicht bestätigt. Modellvarianten mit agy models prüfen und ggf. als agy/<id> auswählen.`;
        return jsonResult({ success: false, error: code, message: hinweis });
      }
      const agyCode = agyContainer ? /\b(agy_acp_[a-z_]+)\b/.exec(grund)?.[1] : undefined;
      return jsonResult({ success: false, ...(agyCode ? { error: agyCode } : {}), message: `Spawn von "${name}" fehlgeschlagen: ${grund}` });
    }
  }

  // 11. Status aktualisieren — provider + modelFullId mit ablegen
  await updateSpecialist(projectPath, name, {
    name,
    model,
    status: 'running',
    pid: wrapperPid,
    wrapperPid,
    socket: socketPath,
    tokens: { input: 0, output: 0, percent: 0 },
    contextCeiling: modelEntry.contextWindow,
    lastActivity: new Date().toISOString(),
    channels: [channel ?? `${project}-general`],
    currentTask: task,
    provider: modelEntry.provider,
    modelFullId: modelEntry.fullId,
    effort: effortWirksam,
  } as Partial<SpecialistStatus>);

  // 11b. Initiale PG-Zeile schreiben (sofortige Cross-Process-Visibility).
  //      Wrapper ueberschreibt diese Row beim naechsten Heartbeat mit
  //      aktuellen Token-Werten. Try/catch: PG-Down darf Spawn nicht blockieren.
  try {
    await datenweg.wrapperStatus({
      agentName: name,
      project,
      wrapperPid,
      socketPath,
      model,
      modelFullId: modelEntry.fullId,
      provider: modelEntry.provider,
      effort: effortWirksam ?? null,
      status: 'running',
      busy: false,
      currentTask: task,
      contextCeiling: modelEntry.contextWindow,
      tokensInput: 0,
      tokensOutput: 0,
      tokensPercent: 0,
      channels: [channel ?? `${project}-general`],
      connectedMcp: false,
    });
    // P7-T25: kein alter Wrapperstatus als Vorgabe. P35-T41: gesetzte Identitätswerte gelten weiter.
    await datenweg.heartbeatBeimSpawn(project, name, heartbeat);
  } catch (err) {
    console.error(`[Synapse] PG-Status-Init fuer "${name}" fehlgeschlagen (non-fatal): ${err}`);
  }

  return jsonResult({
    success: true,
    specialist: {
      name,
      model,
      modelFullId: modelEntry.fullId,
      provider: modelEntry.provider,
      effort: effortWirksam ?? null,
      expertise,
      task,
      project,
      wrapperPid,
      socket: socketPath,
      channel: channel ?? `${project}-general`,
      ...(hauptagentMcp ? { plattform_lauf_hash: createHash('sha256').update(plattformLauf).digest('hex') } : {}),
      mcpBruecke,
    },
    ...(effortHinweis ? { effortHinweis } : {}),
    message:
      `Spezialist "${name}" (${model} → ${modelEntry.fullId}, provider: ${modelEntry.provider}, effort: ${effortWirksam ?? 'kein Flag'}) gestartet. ` +
      `PID: ${wrapperPid}. Werkzeuge des inneren Agenten: ${mcpBruecke.grund}`,
  });
}

// ---------------------------------------------------------------------------
// stop_specialist
// ---------------------------------------------------------------------------

/**
 * Lebt der Prozess noch?
 *
 * process.kill(pid, 0) wirft bei totem Prozess (ESRCH) — aber AUCH bei einem
 * fremden, sehr lebendigen Prozess (EPERM). Wer nur auf "wirft" prueft, haelt
 * einen laufenden Fremdprozess faelschlich fuer tot. Deshalb wird der Fehlercode
 * unterschieden.
 */
function prozessLebt(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/**
 * P22-T66: Beendet einen noch lebenden Wrapper derselben Identitaet (PID aus status.json im Laufordner), bevor ein neuer
 * startet. Nur wenn /proc die PID als Wrapper ausweist (keine fremde, wiederverwendete PID; ohne /proc nichts). SIGTERM,
 * nach 10 s die ganze Prozessgruppe (Wrapper laeuft detached als Gruppenfuehrer, das CLI-Kind haengt darin) mit SIGKILL.
 */
async function beendeAltenIdentitaetsWrapper(projectPath: string, name: string): Promise<void> {
  const pid = (await readStatus(projectPath)).specialists[agentLaufSchluessel(name)]?.wrapperPid;
  if (!pid || pid === process.pid || !prozessLebt(pid)) return;
  let befehl = '';
  try { befehl = (await readFile(`/proc/${pid}/cmdline`, 'utf-8')).replace(/\0/g, ' '); } catch { return; }
  if (!befehl.includes('wrapper.js')) return;
  console.error(`[Synapse] Alter Wrapper von "${name}" laeuft noch (PID ${pid}) — wird vor dem Neustart beendet.`);
  try { process.kill(pid, 'SIGTERM'); } catch { /* schon beendet */ }
  if (await warteAufProzessTod(pid, 10_000)) return;
  try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* schon beendet */ } }
  await warteAufProzessTod(pid, 2000);
}

/**
 * P22-T66: Lebt der Wrapper einige Sekunden nach dem Spawn noch? Stirbt er (Startfehler der CLI, Projektordner fehlt),
 * kommt der Grund aus start-fehler.txt im Laufordner (agents start-fehler.ts). null = laeuft.
 */
async function pruefeWrapperStart(projectPath: string, name: string, pid: number, fristMs = 8000,
  warteAufSocket?: string, zeitlimitGrund = 'agy_effort_zeitlimit'): Promise<string | null> {
  const ende = Date.now() + fristMs;
  while (Date.now() < ende) {
    if (!prozessLebt(pid)) {
      return (await leseStartFehler(projectPath, name)) ?? 'Wrapper hat sich beim Start beendet (Grund im wrapper.log des Laufordners)';
    }
    if (warteAufSocket && await heartbeatController.connectToWrapper(name, warteAufSocket).then(() => true, () => false)) return null;
    await new Promise(r => setTimeout(r, 250));
  }
  return warteAufSocket ? zeitlimitGrund : null;
}

/** Wartet bis zur Frist auf den Tod des Prozesses. Rueckgabe: ist er tot? */
async function warteAufProzessTod(pid: number, fristMs: number): Promise<boolean> {
  const ende = Date.now() + fristMs;
  while (Date.now() < ende) {
    if (!prozessLebt(pid)) return true;
    await new Promise(r => setTimeout(r, 100));
  }
  return !prozessLebt(pid);
}

/**
 * Beendet den Wrapper-Prozess verbindlich: erst warten (ein vorheriger sendStop
 * soll wirken), dann SIGTERM, dann SIGKILL. Protokolliert in steps und liefert,
 * ob der Prozess nachweislich tot ist — geraten wird nicht.
 */
async function beendeWrapperProzess(pid: number, steps: Record<string, unknown>): Promise<boolean> {
  let tot = await warteAufProzessTod(pid, 5000);

  if (!tot) {
    try {
      process.kill(pid, 'SIGTERM');
      steps.signal_term = 'gesendet';
    } catch (err) {
      steps.signal_term = `Fehler: ${err}`;
    }
    tot = await warteAufProzessTod(pid, 3000);
  }

  if (!tot) {
    try {
      process.kill(pid, 'SIGKILL');
      steps.signal_kill = 'gesendet';
    } catch (err) {
      steps.signal_kill = `Fehler: ${err}`;
    }
    tot = await warteAufProzessTod(pid, 2000);
  }

  steps.prozess_beendet = tot;
  return tot;
}

/** Einheitlicher Satz zum Prozesstod fuer stop UND purge (P2-T387). */
export function prozessTodMeldung(steps: Record<string, unknown>): string {
  return steps.prozess_beendet === true
    ? 'Prozess nachweislich beendet, Auto-Respawn unmoeglich.'
    : 'Prozesstod UNGEPRUEFT (keine Wrapper-PID bekannt) — Prozess von Hand pruefen.';
}

export async function stopSpecialistTool(
  name: string,
  projectPath: string,
  project?: string,
  /** P22-T71: z. B. Runtime-Wechsel des Main: SIGUSR2 (ohne Speicher-Runde), Frist, erwartete PID. */
  opt?: WrapperStopOptionen,
) {
  const result = await spezialistenDatenweg().stoppeWrapper(name, projectPath, project, opt);
  if (result.success === true) {
    await heartbeatController.disconnectFromWrapper(name);
    await updateSpecialist(projectPath, name, {
      status: 'stopped', lastActivity: new Date().toISOString(), currentTask: undefined,
    });
  }
  return jsonResult(result);
}

// ---------------------------------------------------------------------------
// purge_specialist — stop + komplette Entfernung (FS + DB + Channels)
// ---------------------------------------------------------------------------

export async function purgeSpecialistTool(
  name: string,
  projectPath: string,
  project?: string,
  projektShare?: boolean,
) {
  const steps: Record<string, unknown> = {};
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..') || name === '.') {
    return jsonResult({ success: false, error: 'agent_ungueltig', steps });
  }

  // 1. Wrapper-PID merken VOR dem Stop (fuer PID-Wait-Loop)
  let wrapperPid: number | null = null;
  try {
    const status = await readStatus(projectPath);
    wrapperPid = status.specialists[agentLaufSchluessel(name)]?.wrapperPid ?? null;
  } catch { /* ignore */ }

  // 2. Stop wie bisher (Wrapper-Prozess beenden)
  try {
    if (heartbeatController.isConnected(name)) {
      await heartbeatController.sendStop(name);
    }
    await heartbeatController.disconnectFromWrapper(name);
    steps.stop = 'ok';
  } catch (err) {
    steps.stop = `Fehler: ${err}`;
  }

  // 2b. Auf Wrapper-Prozess-Tod warten — Wrapper schreibt waehrend Shutdown
  // updateSpecialist({ status: 'stopped' }) und wuerde unseren removeSpecialist
  // ueberschreiben. Polling: max 5s warten bis PID tot ist.
  //
  // ⚠️ GEMESSEN AM 02.08.2026 an rollen-pruefer: sendStop lief in einen Timeout UND
  // der Wrapper ignorierte SIGTERM (er brauchte SIGKILL). Vorher wurde danach trotzdem
  // abgeraeumt: Channels, Chat, Verzeichnis, status.json und PG-Eintrag waren weg,
  // waehrend Wrapper und Claude-Prozess weiterliefen. Der ueberlebende Wrapper legte
  // sein Verzeichnis in derselben Sekunde neu an (jeder Schreibvorgang geht durch
  // ensureAgentDir). Uebrig blieb ein Agent, den kein Werkzeug mehr findet — status
  // meldete "nicht gefunden", stop und wake brauchen einen Registry-Eintrag — der aber
  // weiterlief, Kontext belegte und in ein Verzeichnis schrieb, das es offiziell nicht
  // mehr gab. Deshalb wird jetzt eskaliert (TERM, dann KILL) und im Zweifel ABGEBROCHEN,
  // statt einen unerreichbaren Geist zu hinterlassen.
  if (wrapperPid && wrapperPid > 0) {
    const tot = await beendeWrapperProzess(wrapperPid, steps);

    // ABBRUCH statt Geist: solange der Prozess lebt, wird NICHTS entfernt. Ein
    // adressierbarer Spezialist mit falschem Status ist reparierbar — ein laufender
    // ohne Registry-Eintrag ist es nicht.
    if (!tot) {
      return jsonResult({
        success: false,
        message: `Spezialist "${name}" NICHT entfernt: Wrapper-Prozess ${wrapperPid} lebt noch, `
          + `SIGTERM und SIGKILL blieben wirkungslos. Es wurde nichts geloescht — Registry, `
          + `Verzeichnis, Channels und PG-Eintrag bleiben erhalten, damit der Agent `
          + `adressierbar bleibt. Prozess von Hand pruefen, dann erneut purgen.`,
        wrapper_pid: wrapperPid,
        steps,
      });
    }

    // Sicherheitspuffer fuer letzten async write
    await new Promise(r => setTimeout(r, 200));
  } else {
    steps.prozess_beendet = 'keine Wrapper-PID bekannt — Prozesstod UNGEPRUEFT';
    await new Promise(r => setTimeout(r, 500));
  }

  // 2. Aus allen Channels entfernen (DB)
  try {
    const removed = await spezialistenDatenweg().ausAllenChannels(name, project);
    steps.channels_removed = removed;
  } catch (err) {
    steps.channels_removed = `Fehler: ${err}`;
  }

  // 3. Chat-Session abmelden (DB)
  try {
    await spezialistenDatenweg().chatAbmelden(name, project);
    steps.chat_unregistered = 'ok';
  } catch (err) {
    steps.chat_unregistered = `Fehler: ${err}`;
  }

  // 4. Agent-Verzeichnis komplett loeschen (FS)
  // Sicherheits-Check ist in purgeAgentDir selbst (verhindert path traversal)
  if (projektShare) steps.fs_share_pfad = join(projectPath, '.synapse', 'agents', name);
  try {
    steps.fs_pfade = await purgeAgentDir(projectPath, name, projektShare);
    steps.fs_purged = 'ok';
  } catch (err) {
    steps.fs_purged = `Fehler: ${err}`;
  }

  const containerPurge = projektShare && agentLaufIdentitaet(name) !== null;

  // 4c. Wissens-Ablage entfernen, wenn sie nicht auf der Platte liegt.
  // Im Vorgabe-Weg ist das mit Schritt 4 bereits erledigt — dort waere ein
  // zweiter Aufruf nur ein zweites rm auf dasselbe Verzeichnis. Im api-Weg
  // bliebe das Wissen sonst in der Datenbank stehen: der Spezialist ist weg,
  // sein Wissen nicht, und beim naechsten Spawn desselben Namens erbt ein
  // fremder Agent die alten Regeln. Das waere kein Fehler, den man sieht.
  if (project && !containerPurge) {
    try {
      const wissen = erzeugeWissen({
        projekt: project,
        projektPfad: projectPath,
        log: (msg, ...args) => console.error(`[Synapse][wissen] ${msg}`, ...args),
      });
      if (wissen.art !== 'datei') {
        // ⚠️ ZAHL UND WEG, nicht nur der Weg. Vorher stand hier allein wissen.art
        // ('api') — das sagt WO geloescht wurde, aber nicht OB etwas da war. Ein
        // purge, der ins Leere greift, sah damit aus wie einer, der aufgeraeumt
        // hat, und ein still wachsender Bestand zu entfernten Agenten waere
        // niemandem aufgefallen. Die Einheit steht dabei, weil sie am Weg haengt.
        const anzahl = await wissen.loescheAlles(name);
        steps.wissen_geloescht = { weg: wissen.art, anzahl, einheit: 'zeilen' };
      }
    } catch (err) {
      steps.wissen_geloescht = `Fehler: ${err}`;
    }
  }

  // 4b. Socket entfernen — blieb bisher liegen und liess einen entfernten
  // Spezialisten im Dateisystem wie einen laufenden aussehen.
  try {
    await rm(join(projectPath, '.synapse', 'sockets', `${name}.sock`), { force: true });
    steps.socket_removed = 'ok';
  } catch (err) {
    steps.socket_removed = `Fehler: ${err}`;
  }

  // Ein Container ohne lokalen Status soll durch purge keine status.json bekommen.
  try {
    const status = await readStatus(projectPath);
    if (Object.hasOwn(status.specialists, agentLaufSchluessel(name))) {
      await removeSpecialist(projectPath, name);
      steps.status_removed = 'ok';
    } else {
      steps.status_removed = 'uebersprungen';
    }
  } catch (err) {
    steps.status_removed = `Fehler: ${err}`;
  }

  // 7. Inbox-Zeilen dieses Agenten entfernen.
  // Sie blieben bisher liegen, obwohl die Erfolgsmeldung "PG" in ihrer Aufzaehlung
  // fuehrte — wieder eine Meldung, die mehr sagt als sie haelt. Gefunden am
  // 02.08.2026 beim Nachpruefen eines purge, das "komplett entfernt" meldete:
  // zwei Waisen blieben stehen, darunter eine unverarbeitete Wake-Nachricht.
  // Die ANZAHL steht ausdruecklich in steps, damit man sieht was passiert ist,
  // statt es glauben zu muessen.
  try {
    steps.inbox_removed = await spezialistenDatenweg().inboxEntfernen(name, project);
  } catch (err) {
    steps.inbox_removed = `Fehler: ${err}`;
  }

  // 8. Token dieses Agenten widerrufen (Scope wrapper:<name>).
  // Ohne diesen Schritt bleibt pro Spawn ein Token mit 180 Tagen Laufzeit liegen —
  // fuer einen Agenten, den es nicht mehr gibt. Es geht dabei nichts kaputt, es
  // waechst nur still die Zahl gueltiger Schluessel; genau die Sorte Rest, die bei
  // einer Erfolgsmeldung niemand nachzaehlt. Deshalb steht hier die ANZAHL.
  // Nur sinnvoll, wenn ueberhaupt ueber HTTP gearbeitet wird.
  const mcpUrl = (process.env.SYNAPSE_AGENT_MCP_URL ?? process.env.SYNAPSE_API_URL ?? '').trim();
  const mcpAusweis = (process.env.SYNAPSE_API_TOKEN ?? '').trim();
  if ((process.env.SYNAPSE_AGENT_MCP_TRANSPORT ?? '').trim().toLowerCase() === 'http' && mcpUrl && mcpAusweis) {
    try {
      steps.wrapper_token_revoked = await widerrufeWrapperTokens(mcpUrl, mcpAusweis, name);
    } catch (err) {
      steps.wrapper_token_revoked = `Fehler: ${err}`;
    }
  }

  // Erfolg wird aus den Schritten ABGELEITET, nicht behauptet. Vorher stand hier ein
  // fest verdrahtetes success:true samt "Auto-Respawn unmoeglich" — auch dann, wenn
  // in steps ein Fehler protokolliert war. Genau daran war der Ausfall vom 02.08.2026
  // von aussen nicht zu erkennen.
  //
  // Erst nach erfolgreichem Aufräumen in PG als entfernt anzeigen.
  steps.pg_status_removed = 'uebersprungen';
  const dateifehler = Object.entries(steps).some(([schritt, wert]) =>
    schritt !== 'stop' && typeof wert === 'string' && wert.startsWith('Fehler:'));
  if (project && !dateifehler) {
    const datenweg = spezialistenDatenweg();
    try {
      if (containerPurge) {
        if (!datenweg.containerPurgeAbschliessen) throw new Error('container_purge_datenweg_fehlt');
        const { schritt, geloeschteZeilen } = await datenweg.containerPurgeAbschliessen(name, project);
        steps.pg_status_removed = schritt;
        steps.wissen_geloescht = { weg: 'api', anzahl: geloeschteZeilen, einheit: 'zeilen' };
      } else {
        steps.pg_status_removed = await datenweg.wrapperStatusEntfernen(name, project) ?? 'ok';
      }
    } catch (err) {
      steps[containerPurge ? 'wissen_geloescht' : 'pg_status_removed'] = `Fehler: ${err}`;
    }
  }
  const fehlgeschlagen = Object.entries(steps)
    .filter(([schritt, wert]) => schritt !== 'stop' && typeof wert === 'string' && wert.startsWith('Fehler:'))
    .map(([schritt]) => schritt);

  return jsonResult({
    success: fehlgeschlagen.length === 0,
    message: fehlgeschlagen.length === 0
      ? `Spezialist "${name}" komplett entfernt (Stop + Channels + Chat + Status + FS + Socket + Inbox${project ? ' + PG' : ''}). ${prozessTodMeldung(steps)}`
      : `Spezialist "${name}" nur TEILWEISE entfernt. Fehlgeschlagen: ${fehlgeschlagen.join(', ')}. `
        + `${steps.prozess_beendet === true ? 'Der Prozess ist nachweislich beendet' : 'Prozesstod UNGEPRUEFT'}, aber Reste bleiben liegen — steps pruefen und von Hand nachraeumen.`,
    steps,
  });
}

// ---------------------------------------------------------------------------
// specialist_status
// ---------------------------------------------------------------------------

export async function specialistStatusTool(
  projectPath: string,
  name?: string,
) {
  if (!name) {
    // Alle Spezialisten
    const status = await readStatus(projectPath);
    return jsonResult({
      success: true,
      specialists: status.specialists,
      maxSpecialists: status.maxSpecialists,
      runningCount: Object.values(status.specialists).filter(s => s.status === 'running').length,
      lastUpdate: status.lastUpdate,
    });
  }

  // Einzelner Spezialist
  const status = await readStatus(projectPath);
  const specialist = status.specialists[agentLaufSchluessel(name)];
  if (!specialist) {
    return jsonResult({
      success: false,
      message: `Spezialist "${name}" nicht gefunden.`,
    });
  }

  // Wrapper-Status holen wenn verbunden
  let wrapperStatus: Record<string, unknown> = {};
  if (heartbeatController.isConnected(name)) {
    try {
      wrapperStatus = await heartbeatController.getWrapperStatus(name);
    } catch {
      wrapperStatus = { connected: false, error: 'Konnte Wrapper-Status nicht abrufen' };
    }
  }

  // SKILL.md lesen
  const skill = await readSkill(projectPath, name);

  return jsonResult({
    success: true,
    specialist,
    wrapperStatus,
    skill: skill ?? '(keine SKILL.md vorhanden)',
    connected: heartbeatController.isConnected(name),
  });
}

// ---------------------------------------------------------------------------
// wake_specialist
// ---------------------------------------------------------------------------

export async function wakeSpecialistTool(
  name: string,
  message: string,
  /** P9-T27 Welle 2: Projekt fuer den Inbox-Rueckfall im Daemon-API-Weg (optional). */
  project?: string,
  /** P22-T73: Absender des Inbox-Rueckfalls (Main-Chat: 'user'); ohne Angabe wie bisher 'koordinator'. */
  absender = 'koordinator',
  /** P22-T114: Frist fuer die Wake-Antwort (Schalter main_turn_wake_frist im Aufrufer); ohne Angabe 30 s wie bisher. */
  wakeFristMs?: number,
) {
  if (!heartbeatController.isConnected(name)) {
    // P22-T66: Identitaets-Lauf mit Startfehler -> Grund mitgeben (Laufordner haengt nur an der Identitaet, nicht am Pfad).
    const startFehler = agentLaufIdentitaet(name) ? await leseStartFehler('', name) : null;
    return jsonResult({
      success: false,
      message: `Spezialist "${name}" ist nicht verbunden.${startFehler ? ` Letzter Startfehler: ${startFehler}.` : ''} Verwende spawn_specialist um ihn zu starten.`,
    });
  }

  try {
    const result = await heartbeatController.sendWake(name, message, { timeoutMs: wakeFristMs });
    return jsonResult({
      success: true,
      ...(wakeFristMs ? { debug: { wake_frist_ms: wakeFristMs } } : {}),
      response: result.content,
      tokens: {
        input: result.inputTokens,
        output: result.outputTokens,
        ...(result.kontextTokens ? { kontext: result.kontextTokens } : {}),
      },
    });
  } catch (err) {
    // Agent busy → auto-fallback to inbox (delivered on next heartbeat poll)
    const errMsg = err instanceof Error ? err.message : String(err);
    if (errMsg.includes('Agent is busy')) {
      try {
        const inboxResult = await spezialistenDatenweg().inboxPost(absender, name, message, project);
        return jsonResult({
          success: true,
          queued: true,
          // P22-T73: damit der Aufrufer die spaetere Antwort auf genau diese Nachricht zuordnen kann (Einwurf im Main-Chat).
          inbox_id: inboxResult.id,
          message: `Spezialist "${name}" ist beschaeftigt. Nachricht in Inbox zugestellt (ID: ${inboxResult.id}) — wird beim naechsten Heartbeat verarbeitet.`,
        });
      } catch (inboxErr) {
        return jsonResult({
          success: false,
          message: `Spezialist "${name}" ist beschaeftigt und Inbox-Fallback fehlgeschlagen: ${inboxErr}`,
        });
      }
    }

    return jsonResult({
      success: false,
      message: `Fehler beim Aufwecken von "${name}": ${err}`,
      // P22-T114 Debug: welche Frist galt (ohne Angabe die feste 30-s-Frist).
      debug: { wake_frist_ms: wakeFristMs ?? null, frist_quelle: wakeFristMs ? 'aufrufer' : 'standard_30s' },
    });
  }
}

// ---------------------------------------------------------------------------
// update_specialist_skill
// ---------------------------------------------------------------------------

export async function updateSpecialistSkillTool(
  name: unknown,
  projectPath: string,
  section: 'regeln' | 'fehler' | 'patterns' | undefined,
  action: 'add' | 'remove',
  content: string,
  file?: SkillFile,
  project = '',
) {
  if (!istSkillAgentName(name)) {
    throw new Error('skill_agent_name_ungueltig: Für update_skill ist der gültige Name des Zielagenten erforderlich.');
  }
  // Auto-Migration: falls meta.yaml nicht existiert, migrieren.
  // Nur der Dateiweg kennt eine SKILL.md — in der Ablage gibt es sie nie.
  const wissen = erzeugeWissen({
    projekt: project,
    projektPfad: projectPath,
    log: (msg, ...args) => console.error(`[Synapse][wissen] ${msg}`, ...args),
  });
  if (wissen.art === 'datei' && !wissen.quelle) {
    await migrateSkillMd(projectPath, name);
  }

  // Legacy-Mapping: section → file
  const fileMap: Record<string, SkillFile> = {
    regeln: 'rules',
    fehler: 'errors',
    patterns: 'patterns',
  };
  const targetFile: SkillFile = file ?? (section ? fileMap[section] : undefined) ?? 'rules';

  if (action === 'add') {
    await wissen.haengeAn(name, targetFile, content);
    return jsonResult({
      success: true,
      message: `Eintrag zu "${targetFile}" hinzugefuegt fuer "${name}".`,
      file: targetFile,
      quelle: wissen.quelle ?? wissen.art,
    });
  }

  if (action === 'remove') {
    // Die ZAHL statt eines blossen Erfolgs: 'nichts passte' und 'eine Zeile
    // entfernt' sahen vorher am Aufrufer gleich aus, sobald man nicht genau
    // hinsah — und das Filtern selbst liegt jetzt dort, wo die Daten liegen.
    const entfernt = await wissen.entferneEintraege(name, targetFile, content);

    if (entfernt === 0) {
      return jsonResult({
        success: false,
        message: `Eintrag "${content}" nicht gefunden in "${targetFile}" von "${name}" (oder "${targetFile}" existiert nicht).`,
        quelle: wissen.quelle ?? wissen.art,
      });
    }

    return jsonResult({
      success: true,
      message: `Eintrag aus "${targetFile}" entfernt fuer "${name}" (${entfernt} Zeile(n)).`,
      file: targetFile,
      entfernte_zeilen: entfernt,
      quelle: wissen.quelle ?? wissen.art,
    });
  }

  return jsonResult({ success: false, message: `Unbekannte Aktion: ${action}` });
}

// ---------------------------------------------------------------------------
// Channel Tools
// ---------------------------------------------------------------------------

export async function createChannelTool(
  name: string,
  project: string,
  description: string,
  createdBy: string,
) {
  try {
    const channel = await createChannel(project, name, description, createdBy);
    return jsonResult({
      success: true,
      channel,
      message: `Channel "${name}" erstellt.`,
    });
  } catch (err) {
    return jsonResult({ success: false, message: `Fehler: ${err}` });
  }
}

export async function joinChannelTool(project: string, channelName: string, agentName: string) {
  try {
    const joined = await joinChannel(project, channelName, agentName);
    if (!joined) {
      return jsonResult({ success: false, message: `Channel "${channelName}" nicht gefunden.` });
    }
    return jsonResult({ success: true, message: `"${agentName}" ist Channel "${channelName}" beigetreten.` });
  } catch (err) {
    return jsonResult({ success: false, message: `Fehler: ${err}` });
  }
}

export async function leaveChannelTool(project: string, channelName: string, agentName: string) {
  try {
    const left = await leaveChannel(project, channelName, agentName);
    if (!left) {
      return jsonResult({ success: false, message: `"${agentName}" war nicht in Channel "${channelName}".` });
    }
    return jsonResult({ success: true, message: `"${agentName}" hat Channel "${channelName}" verlassen.` });
  } catch (err) {
    return jsonResult({ success: false, message: `Fehler: ${err}` });
  }
}

export async function postToChannelTool(project: string, channelName: string, sender: string, content: string) {
  try {
    const result = await postMessage(project, channelName, sender, content);
    if (!result) {
      return jsonResult({ success: false, message: `Channel "${channelName}" nicht gefunden.` });
    }
    return jsonResult({
      success: true,
      message: `Nachricht in "${channelName}" gepostet.`,
      messageId: result.id,
      createdAt: result.createdAt.toISOString(),
    });
  } catch (err) {
    return jsonResult({ success: false, message: `Fehler: ${err}` });
  }
}

export async function getChannelFeedTool(project: string, channelName: string, limit?: number, sinceId?: number, preview?: boolean) {
  try {
    const messages = await getMessages(project, channelName, { limit, sinceId, preview });
    return jsonResult({
      success: true,
      channel: channelName,
      count: messages.length,
      messages: messages.map(m => ({
        id: m.id,
        sender: m.sender,
        content: m.content,
        createdAt: m.createdAt.toISOString(),
        // P22-T80 Teil 3: wie REST - Nachricht eines archivierten Agenten zeigt auf den Archiv-Eintrag.
        ...(m.absenderArchiv ? { absenderArchiv: m.absenderArchiv } : {}),
      })),
    });
  } catch (err) {
    return jsonResult({ success: false, message: `Fehler: ${err}` });
  }
}

export async function listChannelsTool(
  project?: string,
) {
  try {
    const channels = await listChannels(project);
    return jsonResult({
      success: true,
      count: channels.length,
      channels,
    });
  } catch (err) {
    return jsonResult({ success: false, message: `Fehler: ${err}` });
  }
}

// ---------------------------------------------------------------------------
// Inbox Tools
// ---------------------------------------------------------------------------

export async function postToInboxTool(
  fromAgent: string,
  toAgent: string,
  content: string,
  project: string,
) {
  try {
    // P22-T210: Tool-Eingang prueft den Empfaenger (Schalter inbox_empfaenger_pruefen); Debug empfaenger in der Antwort.
    const result = await postToInbox(fromAgent, toAgent, content, project, { pruefeEmpfaenger: true });
    return jsonResult({
      success: true,
      message: `Nachricht von "${fromAgent}" an "${toAgent}" gesendet.`,
      messageId: result.id,
      createdAt: result.createdAt.toISOString(),
      ...(result.empfaenger ? { empfaenger: result.empfaenger } : {}),
    });
  } catch (err) {
    const e = err as { code?: unknown; details?: Record<string, unknown> };
    if (e?.code === 'empfaenger_unbekannt') return jsonResult({ success: false, error: 'empfaenger_unbekannt', ...(e.details ?? {}) });
    return jsonResult({ success: false, message: `Fehler: ${err}` });
  }
}

export async function checkInboxTool(
  agentName: string,
  project: string,
  veraltet = false,
  limit?: number,
  vorId?: number,
) {
  try {
    const messages = veraltet ? await leseVeralteteInbox(agentName, project, limit, vorId) : await checkInbox(agentName, project);
    return jsonResult({
      success: true,
      agent: agentName,
      count: messages.length,
      messages: messages.map(m => ({
        id: m.id,
        from: m.fromAgent,
        content: m.content,
        createdAt: m.createdAt.toISOString(),
      })),
    });
  } catch (err) {
    return jsonResult({ success: false, message: `Fehler: ${err}` });
  }
}

// ---------------------------------------------------------------------------
// Utility: get_agent_capabilities
// ---------------------------------------------------------------------------

export function getAgentCapabilitiesTool(daemons?: unknown[]) {
  const cliInfo = detectClaudeCli();
  return jsonResult({
    success: true,
    claudeCli: cliInfo,
    ...(daemons ? {daemons} : {}),
    // Effort je Modell (claude --effort): Stufe ohne Angabe beim Spawn und ob das
    // Modell ueberhaupt eine bekommt. Aus dem Registry-Cache bzw. STATIC_FALLBACK.
    effortStufen: [...EFFORT_STUFEN],
    models: listAliasesAusCache(SPEZIALISTEN_ANBIETER).map((alias) => {
      const e = resolveModelAusCache(alias);
      return {
        alias,
        fullId: e?.fullId,
        provider: e?.provider,
        effortStufen: e?.effortStufen ?? [],
        effortSupported: (e?.effortStufen?.length ?? 0) > 0,
        defaultEffort: e?.effortStufen?.length ? e.defaultEffort ?? null : null,
      };
    }),
    features: {
      specialists: cliInfo.available,
      channels: true,
      inbox: true,
      skillLearning: cliInfo.available,
    },
    message: cliInfo.available
      ? `Claude CLI verfuegbar (${cliInfo.version}). Alle Specialist-Features aktiv.`
      : 'Claude CLI nicht verfuegbar. Channel und Inbox Tools funktionieren, aber Specialist-Spawning ist deaktiviert.',
  });
}
