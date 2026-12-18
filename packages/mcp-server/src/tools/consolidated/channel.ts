/**
 * Consolidated Channel Tool
 * Konsolidiert 6 MCP-Channel-Tools zu einem einzigen Tool mit action-Parameter
 *
 * Actions:
 * - create: Erstellt einen neuen Channel
 * - join: Fuegt einen Agenten einem Channel hinzu
 * - leave: Entfernt einen Agenten aus einem Channel
 * - post: Postet eine Nachricht in einen Channel
 * - feed: Holt Nachrichten aus einem Channel
 * - list: Listet alle Channels auf
 */

import type { ConsolidatedTool } from './types.js';
import { reqStr, str, num, bool, strArray, objArray } from './types.js';
import {
  holeChannelSkillVorschlaege,
  recordChannelRead,
  markChannelRead,
  resolveAgentId,
  getProjectRecordById,
  leaveChannels, leseVersandZustellungen, aktuelleAgentIdentityId, type VersandZustellstatus,
} from '@synapse/core';
import {
  createChannel,
  joinChannel,
  leaveChannel,
  postMessage,
  getMessages,
  listChannels,
} from '@synapse/agents';

/**
 * Teil A (eiche a0aa88d6): feed/post arbeiten auf EINEM Channel. channel_name darf ein String oder ein Array mit genau einem Namen sein
 * (Clients wie Qwen schicken das Array wie bei join/leave); mehr als ein Name = klare Meldung statt 'channel_name erforderlich'. Gleiche Regel in rest-api routes/mcp.ts.
 */
function einzelChannelName(args: Record<string, unknown>, aktion: string): string {
  const v = args.channel_name;
  if (!Array.isArray(v)) return reqStr(args, 'channel_name');
  if (v.length === 0) throw new Error('channel_name darf nicht leer sein');
  if (v.length > 1) throw new Error(`${aktion}: nur ein Channel pro Aufruf (channel_name als Name oder Array mit genau einem Namen)`);
  if (typeof v[0] !== 'string' || !v[0].trim()) throw new Error('channel_name: der Eintrag muss ein Channel-Name sein');
  return v[0].trim();
}

function jsonResult(data: Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

// ---------------------------------------------------------------------------
// Handler-Implementierungen fuer jede Action
// ---------------------------------------------------------------------------

async function handleCreate(args: Record<string, unknown>) {
  const name = reqStr(args, 'name');
  const project = reqStr(args, 'project');
  const description = reqStr(args, 'description');
  const rawCreatedBy = str(args, 'created_by');
  const createdBy = resolveAgentId(rawCreatedBy);
  if (!createdBy) throw new Error('Parameter "created_by" ist erforderlich (oder SYNAPSE_AGENT_NAME setzen)');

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

async function handleJoin(args: Record<string, unknown>) {
  const project = reqStr(args, 'project');
  const channelName = reqStr(args, 'channel_name');
  const agentName = reqStr(args, 'agent_name');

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

async function handleLeave(args: Record<string, unknown>) {
  const project = reqStr(args, 'project');
  const channelName = reqStr(args, 'channel_name');
  const agentName = reqStr(args, 'agent_name');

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

async function handlePost(args: Record<string, unknown>) {
  const project = reqStr(args, 'project');
  const channelName = einzelChannelName(args, 'post');
  const rawSender = str(args, 'sender');
  const sender = resolveAgentId(rawSender);
  if (!sender) throw new Error('Parameter "sender" ist erforderlich (oder SYNAPSE_AGENT_NAME setzen)');

  // Bulk-Mode: messages[] mit mehreren Posts in einem Channel.
  type PostItem = { content?: string };
  const messages = objArray<PostItem>(args, 'messages');
  if (messages && messages.length > 0) {
    const results: Array<{ index: number; ok: boolean; messageId?: number; error?: string; weckrufe?: VersandZustellstatus[] }> = [];
    let applied = 0;
    let failed = 0;
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      try {
        if (!m.content) throw new Error('content fehlt');
        const r = await postMessage(project, channelName, sender, m.content);
        if (!r) {
          results.push({ index: i, ok: false, error: `Channel "${channelName}" nicht gefunden` });
          failed++;
        } else {
          const weckrufe = await leseVersandZustellungen(project, 'channel', r.id);
          results.push({ index: i, ok: true, messageId: r.id, weckrufe });
          applied++;
        }
      } catch (err) {
        results.push({ index: i, ok: false, error: (err as Error).message });
        failed++;
      }
    }
    return jsonResult({
      total: messages.length,
      applied,
      failed,
      results,
      message: `${applied}/${messages.length} Nachrichten in "${channelName}" gepostet${failed > 0 ? ` (${failed} fehlgeschlagen)` : ''}.`,
    });
  }

  // Single-Mode
  const content = reqStr(args, 'content');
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
      weckrufe: await leseVersandZustellungen(project, 'channel', result.id),
    });
  } catch (err) {
    return jsonResult({ success: false, message: `Fehler: ${err}` });
  }
}

async function handleFeed(args: Record<string, unknown>) {
  const project = reqStr(args, 'project');
  const channelName = einzelChannelName(args, 'feed');
  const limit = num(args, 'limit');
  const sinceId = num(args, 'since_id');
  const beforeId = num(args, 'before_id');
  const order = str(args, 'order') === 'asc' ? 'asc' as const : undefined;
  const preview = bool(args, 'preview');
  const mitArchiv = bool(args, 'archiv') === true;

  try {
    const messages = await getMessages(project, channelName, { limit, sinceId, beforeId, order, preview, mitArchiv });
    const agentId = resolveAgentId(str(args, 'agent_id'));
    const skillHook = await holeChannelSkillVorschlaege(agentId, messages);
    const explicitAgentId = str(args, 'agent_id');
    if (explicitAgentId) {
      await recordChannelRead(project, channelName, explicitAgentId, messages.map((m) => m.id));
    }
    return jsonResult({
      success: true,
      channel: channelName,
      count: messages.length,
      messages: messages.map(m => ({
        id: m.id,
        sender: m.sender,
        ...(m.senderIdentityId ? { senderIdentityId: m.senderIdentityId } : {}),
        content: m.content,
        createdAt: m.createdAt.toISOString(),
      })),
      ...(skillHook.suggestions.length > 0 ? {
        skill_suggestions: skillHook.suggestions,
        skill_hook_metrics: skillHook.metrics,
      } : {}),
    });
  } catch (err) {
    return jsonResult({ success: false, message: `Fehler: ${err}` });
  }
}

/**
 * HOOK-6: Lesestand setzen, ohne die Nachrichten zu liefern.
 *
 * Fuer den Agenten, der die letzten Meldungen kennt und den Rest nicht mehr sehen will.
 * Bis dahin ging das nur, indem man die Merkdatei des Hooks von Hand ueberschrieb.
 *
 * ⚠️ Verlangt eine AUSDRUECKLICHE agent_id. Ohne sie ist nicht bekannt, wessen Lesestand
 * gesetzt wuerde — und ein Lesestand, der auf die falsche Identitaet laeuft, verschluckt
 * Meldungen, ohne dass irgendetwas fehlschlaegt.
 */
async function handleMarkRead(args: Record<string, unknown>) {
  const project = reqStr(args, 'project');
  const channelName = reqStr(args, 'channel_name');
  const agentId = str(args, 'agent_id');

  if (!agentId) {
    return jsonResult({
      success: false,
      error: 'agent_id_erforderlich',
      message: 'mark_read braucht eine ausdrueckliche agent_id — sonst ist unklar, wessen Lesestand gesetzt wird.',
    });
  }

  try {
    const markiert = await markChannelRead(project, channelName, agentId);
    return jsonResult({
      success: true,
      channel: channelName,
      marked_read: markiert,
      message: markiert > 0
        ? `${markiert} Nachricht(en) als gelesen markiert, ohne sie auszuliefern.`
        : 'Nichts offen — Lesestand war bereits aktuell.',
    });
  } catch (err) {
    return jsonResult({ success: false, message: `Fehler: ${err}` });
  }
}

async function handleList(args: Record<string, unknown>) {
  const project = str(args, 'project');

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
// Tool Definition
// ---------------------------------------------------------------------------

export const channelTool: ConsolidatedTool = {
  definition: {
    name: 'channel',
    description: 'Verwaltet Channels fuer Spezialisten-Kommunikation (create, join, leave, post, feed, get, list). IDs sind einzeln abrufbar: memory(read,id), docs(get,id), channel(get,message_id), event(get,event_id), chat(get,message_id), jev(protokoll,id). Optionales agent_id aktiviert Attribution und einmaliges Projekt-Onboarding ueber den gemeinsamen MCP-Pfad; sender ist nur der sichtbare Nachrichten-Absender und ersetzt agent_id nicht. POSTS KURZ HALTEN: Ergebnisse, Befunde und laengere Berichte zuerst als thought (Zwischenstand/Befund/Uebergabe, per ID lesbar, 8 Zeichen reichen) oder memory (dauerhaftes Wissen, per Name lesbar) ablegen und im Channel nur ID bzw. Name mit einer Zeile nennen (z. B. "T2 fertig, Ergebnis: thought ab12cd34"). Ausfuehrlich nur, wenn etwas zu besprechen ist: Rueckfrage, Entscheidung, Blocker, Hinweis fuer den User.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'join', 'leave', 'post', 'feed', 'get', 'list', 'mark_read', 'sichtung_status', 'sichtung_setzen', 'archivieren'],
          description: 'Die auszufuehrende Aktion. sichtung_status/sichtung_setzen (CH-3) halten fest, welche Beitraege beim Aufraeumen schon ausgewertet sind.',
        },
        // create: name, project, description, created_by
        name: {
          type: 'string',
          description: 'Channel-Name (fuer create)',
        },
        project: {
          type: 'string',
          description: 'Projekt-Name (fuer create und list)',
        },
        agent_id: {
          type: 'string',
          description: 'Optionale Agent-ID fuer Attribution und Projekt-Onboarding (zusammen mit project)',
        },
        description: {
          type: 'string',
          description: 'Beschreibung des Channels (fuer create)',
        },
        created_by: {
          type: 'string',
          description: 'Ersteller (Agent-Name, fuer create)',
        },
        // join/leave/post/feed: channel_name
        channel_name: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'Channel-Name (fuer join, leave, post, feed). Array erlaubt fuer: join, leave',
        },
        // join/leave: agent_name — und bei den Sichtungs-Actions der BEWERTETE Agent
        agent_name: {
          type: 'string',
          description: 'Agent-Name. Bei join/leave: wer beitritt/verlaesst. '
            + 'Bei sichtung_setzen: WESSEN Beitraege du als ausgewertet vermerkst.',
        },
        // sichtung_setzen (CH-3)
        status: {
          type: 'string',
          enum: ['gesichert', 'nichts_verwertbares'],
          description: 'sichtung_setzen: "gesichert" wenn du ein Memory geschrieben hast '
            + '(dann memory_name angeben), "nichts_verwertbares" wenn du bewusst nichts sicherst.',
        },
        memory_name: {
          type: 'string',
          description: 'sichtung_setzen: Name des Memories, in dem das Wissen gelandet ist. '
            + 'Wird automatisch mit Herkunfts-Tags versehen (aus-channel, channel:<name>, stand:<datum>) '
            + '— ein Channel-Memory ist eine Momentaufnahme und muss das spaeter selbst sagen koennen. '
            + 'Existiert der Name nicht, sagt die Antwort das ausdruecklich.',
        },
        // post: sender, content
        sender: {
          type: 'string',
          description: 'Absender (Agent-Name, fuer post)',
        },
        content: {
          type: 'string',
          description: 'Nachrichteninhalt (fuer post). Kurz: Ergebnis vorher als thought (ID) oder memory (Name) ablegen, hier nur ID/Name mit einer Zeile; ausfuehrlich nur bei Rueckfrage, Entscheidung, Blocker oder Hinweis fuer den User.',
        },
        message_id: { type: 'number', description: 'ID einer Channel-Nachricht (fuer get)' },
        // feed: limit, since_id, preview
        limit: {
          type: 'number',
          description: 'Max. Nachrichten (Standard: 20, fuer feed)',
        },
        since_id: {
          type: 'number',
          description: 'Nur Nachrichten nach dieser ID (fuer feed) — setzt die Untergrenze.',
        },
        before_id: {
          type: 'number',
          description: 'Nur Nachrichten VOR dieser ID (fuer feed) — setzt die Obergrenze. Mit der Vorgabe order=desc blaetterst du damit rueckwaerts: before_id auf die kleinste ID der letzten Seite setzen.',
        },
        order: {
          type: 'string',
          enum: ['asc', 'desc'],
          description: 'feed-Leserichtung. desc (Vorgabe) = die NEUESTEN limit Nachrichten. asc = die AELTESTEN ab since_id — nur so kommst du an den ANFANG eines langen Channels. Von vorne durchblaettern: order=asc, dann since_id auf die letzte gelesene ID setzen und wiederholen.',
        },
        preview: {
          type: 'boolean',
          description: 'Inhalte auf 200 Zeichen kuerzen (fuer feed)',
        },
        archiv: {
          type: 'boolean',
          description: 'feed: auch die archivierten Nachrichten mitliefern (CH-8). Vorgabe false — was einmal abgeschnitten wurde, bleibt im Feed unsichtbar, ist aber nie geloescht.',
        },
        bis_nachricht_id: {
          type: 'number',
          description: 'archivieren: nur die Nachrichten BIS zu dieser ID archivieren, statt den ganzen Channel. Der Channel bleibt offen und benutzbar — gedacht fuer den Standardchannel <projekt>-general, der nie geschlossen wird. null hebt den Schnitt wieder auf.',
        },
        messages: {
          type: 'array',
          description: 'Bulk-Mode fuer post: 1..20 Nachrichten in einem Channel in einem Call. Jedes Item: { content }. project + channel_name + sender gelten fuer alle. Best-effort. Jede Nachricht kurz wie bei content (Ergebnisse als thought-ID/memory-Name).',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: { content: { type: 'string' } },
            required: ['content'],
          },
        },
      },
      required: ['action'],
    },
  },

  handler: async (args: Record<string, unknown>) => {
    const action = reqStr(args, 'action');

    switch (action) {
      case 'create':
        return await handleCreate(args);
      case 'join': {
        // Array-Support: Mehreren Channels beitreten
        const channelNames = Array.isArray(args.channel_name) ? args.channel_name as string[] : undefined;
        if (channelNames) {
          if (channelNames.length === 0) throw new Error('channel_name darf nicht leer sein');
          const project = reqStr(args, 'project');
          const agentName = reqStr(args, 'agent_name');
          const settled = await Promise.allSettled(
            channelNames.map(cn => joinChannel(project, cn, agentName))
          );
          const results: Array<Record<string, unknown>> = [];
          const errors: string[] = [];
          for (let i = 0; i < settled.length; i++) {
            const r = settled[i];
            if (r.status === 'fulfilled') {
              results.push({
                success: !!r.value,
                channel: channelNames[i],
                message: r.value
                  ? `"${agentName}" ist Channel "${channelNames[i]}" beigetreten.`
                  : `Channel "${channelNames[i]}" nicht gefunden.`,
              });
            } else {
              errors.push(`${channelNames[i]}: ${r.reason}`);
            }
          }
          return jsonResult({ results, count: results.length, errors });
        }
        return await handleJoin(args);
      }
      case 'leave': {
        // Array-Support: Mehrere Channels verlassen
        const channelNames = Array.isArray(args.channel_name) ? args.channel_name as string[] : undefined;
        if (channelNames) {
          if (channelNames.length === 0) throw new Error('channel_name darf nicht leer sein');
          const project = reqStr(args, 'project');
          const agentName = reqStr(args, 'agent_name');
          // P22-T105 C1: Ergebnis je Channel (verlassen | abgewiesen mit grund), gleiche Form wie REST.
          const results = await leaveChannels(project, channelNames, agentName);
          return jsonResult({ success: true, results, action: 'leave' });
        }
        return await handleLeave(args);
      }
      case 'post':
        return await handlePost(args);
      case 'feed':
        return await handleFeed(args);
      case 'get': {
        const projekt = reqStr(args, 'project'), id = num(args, 'message_id') as number;
        const message = await getProjectRecordById('channel_message', projekt, id);
        const absender = aktuelleAgentIdentityId(projekt);
        const weckrufe = message && absender ? await leseVersandZustellungen(projekt, 'channel', id, absender) : [];
        return jsonResult(message
          ? { success: true, message, action: 'get', ...(weckrufe.length ? { weckrufe } : {}) }
          : { success: false, message: 'Channel-Nachricht nicht gefunden', action: 'get' });
      }
      case 'mark_read':
        return await handleMarkRead(args);
      case 'list':
        return await handleList(args);

      // CH-3: Aufraeum-Fortschritt. status zeigt je Absender, was offen, gesichtet oder
      // wieder VERALTET ist (der Agent hat nach der Sichtung weitergeschrieben).
      // CH-5: ausgewerteten Channel ins Archiv legen. Loescht NICHTS — der Name wird frei,
      // der Inhalt bleibt unter <name>~archiv-<datum> vollstaendig abrufbar.
      // CH-8: mit bis_nachricht_id wird stattdessen nur der INHALT bis dorthin archiviert und
      // der Channel bleibt offen — der Weg fuer den Standardchannel, der nie geschlossen wird.
      case 'archivieren': {
        const projekt = reqStr(args, 'project');
        const kanal = reqStr(args, 'channel_name');
        const bisId = num(args, 'bis_nachricht_id');

        if (bisId !== undefined || args.bis_nachricht_id === null) {
          const { archiviereNachrichten } = await import('@synapse/core');
          const r = await archiviereNachrichten(projekt, kanal, bisId ?? null);
          if (!r.ok) return jsonResult({ success: false, message: r.grund });
          return jsonResult(bisId === undefined
            ? { success: true, action: 'archivieren', archiviert: 0, verbleibend: r.verbleibend,
                hinweis: `Der Schnitt in "${kanal}" ist aufgehoben — alle ${r.verbleibend} Nachrichten sind wieder im Feed.` }
            : { success: true, action: 'archivieren', archiviert: r.archiviert, verbleibend: r.verbleibend,
                hinweis: `${r.archiviert} Nachrichten aus "${kanal}" sind archiviert, ${r.verbleibend} bleiben im Feed. Der Channel ist offen. Geloescht wurde nichts: channel(feed, archiv:true) zeigt weiter alles, bis_nachricht_id:null nimmt es zurueck.` });
        }

        const { archiviereChannel } = await import('@synapse/core');
        const r = await archiviereChannel(projekt, kanal);
        return jsonResult(r.ok
          ? { success: true, action: 'archivieren', archivname: r.archivname,
              hinweis: `Archiviert. Nachrichten und Mitglieder bleiben erhalten und sind unter "${r.archivname}" abrufbar; der alte Name ist wieder frei.` }
          : { success: false, message: r.grund });
      }

      case 'sichtung_status': {
        const { holeSichtungsstand } = await import('@synapse/core');
        const eintraege = await holeSichtungsstand(reqStr(args, 'project'), reqStr(args, 'channel_name'));
        const offen = eintraege.filter((e) => e.status === 'offen' || e.status === 'veraltet').length;
        return jsonResult({
          success: true,
          channel: str(args, 'channel_name'),
          count: eintraege.length,
          offen,
          eintraege,
          hinweis: offen === 0 && eintraege.length > 0
            ? 'Alle Absender ausgewertet — der Channel kann geschlossen werden.'
            : undefined,
        });
      }

      // CH-3: abhaken. Setzt zugleich Herkunfts-Tags am genannten Memory (aus-channel,
      // channel:<name>, stand:<datum>) — ein Channel-Memory ist eine Momentaufnahme und
      // muss das spaeter selbst sagen koennen.
      case 'sichtung_setzen': {
        const { setzeSichtung } = await import('@synapse/core');
        const status = reqStr(args, 'status') as 'gesichert' | 'nichts_verwertbares';
        if (status !== 'gesichert' && status !== 'nichts_verwertbares') {
          return jsonResult({ success: false, message: 'status muss "gesichert" oder "nichts_verwertbares" sein.' });
        }
        const r = await setzeSichtung({
          project: reqStr(args, 'project'),
          channel: reqStr(args, 'channel_name'),
          agent: reqStr(args, 'agent_name'),
          status,
          memoryName: str(args, 'memory_name'),
          notiz: str(args, 'content'),
          gesichtetVon: str(args, 'agent_id') ?? str(args, 'sender') ?? 'unbekannt',
        });
        return jsonResult({
          success: true,
          ...r,
          hinweis: status === 'gesichert' && !r.memory_markiert
            ? 'Vermerk gesetzt, aber das Memory wurde NICHT gefunden — Name pruefen, sonst fehlt die Herkunfts-Markierung.'
            : undefined,
        });
      }

      default:
        return jsonResult({ success: false, message: `Unbekannte Action: ${action}` });
    }
  },
};
