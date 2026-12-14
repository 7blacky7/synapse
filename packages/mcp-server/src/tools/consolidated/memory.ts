/**
 * Konsolidiertes Memory Tool
 *
 * Vereint 7 separate MCP-Tools in einem einzigen Tool mit action-Parameter:
 * - write_memory → "write"
 * - read_memory → "read"
 * - read_memory_with_code → "read_with_code"
 * - list_memories → "list"
 * - delete_memory → "delete"
 * - update_memory → "update"
 * - find_memories_for_file → "find_for_file"
 */

import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { ConsolidatedTool, str, reqStr, bool, num, strArray, objArray } from './types.js';
import { getProjectRecordById, bereiteRegelVor, MCP_MEMORY_OUTPUT_PROPERTIES } from '@synapse/core';
import {
  writeMemory,
  readMemory,
  readMemories,
  listMemories,
  deleteMemory,
  deleteMemoriesBatch,
  readMemoryWithCode,
  findMemoriesForFile,
  updateMemoryTool,
} from '../index.js';

const memoryTool: ConsolidatedTool = {
  definition: {
    name: 'memory',
    outputSchema: { type: 'object', properties: MCP_MEMORY_OUTPUT_PROPERTIES, additionalProperties: true },
    description: 'Memory-Operationen: write (single oder Bulk via items[]), read per Name oder ID, read_with_code, list, delete, update, find_for_file. write akzeptiert optional items[] (1..50) fuer Bulk-Inserts in einem Call.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['write', 'read', 'read_with_code', 'list', 'delete', 'update', 'find_for_file'],
          description: 'Aktion: write | read | read_with_code | list | delete | update | find_for_file',
        },
        project: {
          type: 'string',
          description: 'Projekt-Name (erforderlich für alle Aktionen)',
        },
        name: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'Memory-Name (erforderlich für read, read_with_code, delete, update). Array erlaubt fuer: read',
        },
        id: { type: 'string', description: 'Optional fuer read: Memory-ID oder eindeutiges Praefix ab 8 Zeichen' },
        content: {
          type: 'string',
          description: 'Memory-Inhalt (erforderlich für write, optional für update)',
        },
        category: {
          type: 'string',
          enum: ['documentation', 'note', 'architecture', 'decision', 'rules', 'other'],
          description: 'Kategorie (optional für write, optional für update)',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Tags (optional für write, optional für update)',
        },
        agent_id: {
          type: 'string',
          description: 'Agent-ID für Onboarding (optional)',
        },
        file_path: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 1 },
          ],
          description: 'Dateipfad (erforderlich für find_for_file). Array erlaubt fuer: find_for_file',
        },
        limit: {
          type: 'number',
          description: 'Max. Ergebnisse (optional, Standard: 10 für find_for_file)',
        },
        names_only: {
          type: 'boolean',
          description: 'Nur fuer list: ausschliesslich Memory-Namen liefern',
        },
        bestaetigt: {
          type: 'boolean',
          description: 'Nur fuer write: im Modus pruefen_vor_anlegen (Produkt-Schalter speicher_aehnlichkeit_pruefen) eine User-Idee trotz aehnlicher Eintraege anlegen. Sonst wirkungslos.',
        },
        anlass: {
          description: 'Nur write mit category rules (P22-T315): welcher Tool-Aufruf war falsch, z. B. "files.plan" oder Liste. Die Regel wird daraus per bei:-Marke an diese Aufrufe gebunden (je Lauf einmal). Pflicht fuer neue Regeln bei Schalter regel_anlass_pflicht.',
          oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
        },
        anlass_text: {
          type: 'string',
          description: 'Nur write mit category rules: was genau falsch lief (wird als Zeile ANLASS: an den Inhalt gehaengt).',
        },
        codeLimit: {
          type: 'number',
          description: 'Max. Code-Chunks (optional, Standard: 10 für read_with_code)',
        },
        includeSemanticMatches: {
          type: 'boolean',
          description: 'Semantische Matches einbeziehen (optional, Standard: true für read_with_code)',
        },
        dry_run: {
          type: 'boolean',
          description: 'Preview: Zeigt was geloescht wuerde ohne tatsaechlich zu loeschen (nur fuer delete mit Array)',
        },
        max_items: {
          type: 'number',
          description: 'Max. erlaubte Items pro Batch-Delete (Standard: 10, nur fuer delete mit Array)',
        },
        items: {
          type: 'array',
          description: 'Bulk-Mode fuer write: 1..50 Memories in einem Call. Jedes Item: { name, content, category?, tags? }. Best-effort — bei Fehler eines Items wird der naechste weiter geschrieben, das Ergebnis enthaelt per-Item-Status.',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              content: { type: 'string' },
              category: { type: 'string', enum: ['documentation', 'note', 'architecture', 'decision', 'rules', 'other'] },
              tags: { type: 'array', items: { type: 'string' } },
              anlass: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
              anlass_text: { type: 'string' },
            },
            required: ['name', 'content'],
          },
        },
      },
      required: ['action', 'project'],
    },
  },

  handler: async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const action = str(args, 'action');
    const project = reqStr(args, 'project');

    if (!action) {
      return {
        success: false,
        message: 'Parameter "action" ist erforderlich',
      };
    }

    try {
      switch (action) {
        case 'write': {
          // Bulk-Mode: items[] vorhanden → mehrere Memories in einem Call.
          // Best-effort: schreibt jedes Item einzeln (PG+Qdrant), Fehler in einem
          // Item bricht den Rest nicht ab, Resultat hat per-Item-Status.
          type WriteItem = {
            name?: string;
            content?: string;
            category?: 'documentation' | 'note' | 'architecture' | 'decision' | 'rules' | 'other';
            tags?: string[];
            anlass?: unknown;
            anlass_text?: unknown;
          };
          const items = objArray<WriteItem>(args, 'items');
          if (items && items.length > 0) {
            const results: Array<{ index: number; ok: boolean; name?: string; error?: string }> = [];
            let applied = 0;
            let failed = 0;
            for (let i = 0; i < items.length; i++) {
              const it = items[i];
              try {
                if (!it.name || typeof it.name !== 'string') throw new Error('name fehlt oder ist kein String');
                if (!it.content || typeof it.content !== 'string') throw new Error('content fehlt oder ist kein String');
                const roh = Array.isArray(it.tags) ? it.tags.filter((t): t is string => typeof t === 'string') : [];
                // P22-T315: Anlass/bei:-Verknuepfung fuer Regeln (regel-anlass.ts); abgewiesen -> Item-Fehler.
                const vor = await bereiteRegelVor(project, it.name, { category: it.category ?? 'note', tags: roh, content: it.content, anlass: it.anlass, anlass_text: it.anlass_text });
                if (!vor.ok) throw new Error(vor.message ?? vor.fehler ?? 'regel_anlass');
                await writeMemory(project, it.name, vor.content, it.category ?? 'note', vor.tags);
                results.push({ index: i, ok: true, name: it.name });
                applied++;
              } catch (err) {
                results.push({ index: i, ok: false, name: typeof it.name === 'string' ? it.name : undefined, error: (err as Error).message });
                failed++;
              }
            }
            return {
              total: items.length,
              applied,
              failed,
              results,
              message: `${applied}/${items.length} Memories gespeichert${failed > 0 ? ` (${failed} fehlgeschlagen)` : ''}.`,
            };
          }

          // Single-Mode (bestehend, abwaertskompatibel)
          const name = reqStr(args, 'name');
          const content = reqStr(args, 'content');
          const category = str(args, 'category') as
            | 'documentation'
            | 'note'
            | 'architecture'
            | 'decision'
            | 'rules'
            | 'other'
            | undefined;
          const tags = strArray(args, 'tags');
          // P22-T315: Anlass/bei:-Verknuepfung fuer Regeln (regel-anlass.ts); Schalter regel_anlass_pflicht EIN -> neue Regel ohne Anlass abgewiesen.
          const vor = await bereiteRegelVor(project, name, { category: category ?? 'note', tags: tags ?? [], content, anlass: args.anlass, anlass_text: args.anlass_text });
          if (!vor.ok) return { success: false, error: vor.fehler, message: vor.message, regel_anlass: { schalter: vor.schalter, marken: vor.marken, ungueltig: vor.ungueltig } };
          const result = await writeMemory(project, name, vor.content, category, vor.tags);
          return category === 'rules'
            ? { message: result, regel_anlass: { schalter: vor.schalter, marken: vor.marken, neu_verknuepft: vor.neu_verknuepft, quelle: 'regel-anlass.ts' } }
            : { message: result };
        }

        case 'read': {
          const id = str(args, 'id');
          if (id) {
            const memory = await getProjectRecordById('memory', project, id);
            return memory
              ? { success: true, memory, message: `Memory "${String(memory.name)}" geladen (${String(memory.content).length} Zeichen)` }
              : { success: false, memory: null, message: `Memory-ID "${id}" nicht gefunden in Projekt "${project}"` };
          }
          // Array-Support: Mehrere Memories in einem Call
          const names = strArray(args, 'name');
          if (names && names.length > 1) {
            const result = await readMemories(project, names);
            return result;
          }

          // Bestehend: Einzelnes Memory
          const name = reqStr(args, 'name');
          const result = await readMemory(project, name);
          return result;
        }

        case 'read_with_code': {
          const name = reqStr(args, 'name');
          const codeLimit = num(args, 'codeLimit');
          const includeSemanticMatches = bool(args, 'includeSemanticMatches');

          const result = await readMemoryWithCode(project, name, {
            codeLimit,
            includeSemanticMatches,
          });
          return result;
        }

        case 'list': {
          const category = str(args, 'category') as
            | 'documentation'
            | 'note'
            | 'architecture'
            | 'decision'
            | 'rules'
            | 'other'
            | undefined;

          const result = await listMemories(project, category);
          // DX-Befund 3: Limit + names_only gegen Context-Voll-Dump.
          const a = args as Record<string, unknown>;
          const rawLimit = typeof a.limit === 'number' ? a.limit : 100;
          const all = result.memories ?? [];
          const sliced = all.slice(0, Math.max(1, rawLimit));
          const namesOnly = a.names_only === true;
          return {
            success: result.success,
            memories: namesOnly ? sliced.map((m) => m.name) : sliced,
            total: all.length,
            truncated: all.length > sliced.length,
            ...(all.length > sliced.length
              ? { tip: `${all.length} Memories insgesamt, ${sliced.length} geliefert — limit erhoehen, category filtern, names_only: true oder gezielt search(action: "memory").` }
              : {}),
            message: result.message,
          };
        }

        case 'delete': {
          // Array-Support: Batch-Delete mit Safeguards
          const names = strArray(args, 'name');
          if (names && names.length > 1) {
            const dryRun = bool(args, 'dry_run') ?? false;
            const maxItems = num(args, 'max_items') ?? 10;
            return await deleteMemoriesBatch(project, names, dryRun, maxItems);
          }

          // Bestehend: Einzelnes Delete
          const name = reqStr(args, 'name');
          const result = await deleteMemory(project, name);
          return { message: result };
        }

        case 'update': {
          const name = reqStr(args, 'name');
          const changes: {
            content?: string;
            category?: 'documentation' | 'note' | 'architecture' | 'decision' | 'rules' | 'other';
            tags?: string[];
          } = {};

          const newContent = str(args, 'content');
          if (newContent !== undefined) changes.content = newContent;
          const newCategory = str(args, 'category');
          if (newCategory !== undefined) {
            changes.category = newCategory as
              | 'documentation'
              | 'note'
              | 'architecture'
              | 'decision'
              | 'rules'
              | 'other';
          }
          const newTags = strArray(args, 'tags');
          if (newTags !== undefined) changes.tags = newTags;

          const result = await updateMemoryTool(project, name, changes);
          return result;
        }

        case 'find_for_file': {
          // Array-Support: Mehrere Dateien in einem Call
          const filePaths = strArray(args, 'file_path');
          if (filePaths && filePaths.length > 1) {
            const settled = await Promise.allSettled(
              filePaths.map(fp => findMemoriesForFile(project, fp))
            );
            const results: Array<Record<string, unknown>> = [];
            const errors: string[] = [];
            for (const r of settled) {
              if (r.status === 'fulfilled') results.push(r.value as Record<string, unknown>);
              else errors.push(String(r.reason));
            }
            return { results, count: results.length, errors };
          }

          // Bestehend: Einzelner Dateipfad
          const filePath = reqStr(args, 'file_path');
          const limit = num(args, 'limit');

          const result = await findMemoriesForFile(project, filePath, limit);
          return result;
        }

        default:
          return {
            success: false,
            message: `Unbekannte action: "${action}". Gültig sind: write | read | read_with_code | list | delete | update | find_for_file`,
          };
      }
    } catch (error) {
      return {
        success: false,
        message: `Fehler bei action "${action}": ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  },
};

export { memoryTool };
