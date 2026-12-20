/** P29-T5: natives Gemini-Format. Opaque Gedanken-Signaturen und Funktions-IDs werden aus dem Antwortverlauf unverändert gesendet. */
import { randomUUID } from 'node:crypto';
import type { ApiAnbieterAntwort, ApiNachricht, ApiNutzung, ApiWerkzeugDef } from '@synapse/core';

type Objekt = Record<string, unknown>;
type Part = Objekt;
type Block = ApiNachricht['inhalt'][number];
const objekt = (v: unknown): Objekt | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Objekt : null;
const liste = (v: unknown): Part[] => Array.isArray(v)
  ? v.map(objekt).filter((part): part is Part => part !== null)
  : [];
const token = (x: unknown): number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : 0;

export function googleVerlauf(verlauf: ApiNachricht[]): Array<{ role: 'user' | 'model'; parts: Part[] }> {
  const nameJeAufruf = new Map<string, { name: string; id?: string }>();
  return verlauf.flatMap(n => {
    const role = n.rolle === 'assistant' ? 'model' as const : 'user' as const;
    const roh = role === 'model' ? n.inhalt.find(b => b.typ === 'roh' && b.anbieter === 'google-api') : null;
    if (roh?.typ === 'roh') {
      const parts = liste(roh.block.parts);
      const calls = parts.map(part => objekt(part.functionCall)).filter((call): call is Objekt => call !== null);
      const aufrufe = n.inhalt.filter(b => b.typ === 'werkzeug_aufruf');
      aufrufe.forEach((b, i) => {
        const id = calls[i]?.id;
        nameJeAufruf.set(b.id, { name: b.name, ...(typeof id === 'string' ? { id } : {}) });
      });
      if (parts.length) return [{ role, parts }];
    }
    const parts: Part[] = n.inhalt.flatMap((b): Part[] => {
      if (b.typ === 'text') return b.text ? [{ text: b.text }] : [];
      if (b.typ === 'bild') return [{ inlineData: { mimeType: b.media_type, data: b.daten } }];
      if (b.typ === 'werkzeug_aufruf') {
        nameJeAufruf.set(b.id, { name: b.name });
        return [{ functionCall: { name: b.name, args: b.eingabe } }];
      }
      if (b.typ !== 'werkzeug_ergebnis') return [];
      const aufruf = nameJeAufruf.get(b.aufruf_id);
      const text = b.inhalt.flatMap(teil => teil.typ === 'text' ? [teil.text] : ['[Bild im Werkzeugergebnis]']).join('\n');
      if (!aufruf) return text ? [{ text }] : [];
      return [{ functionResponse: { name: aufruf.name, ...(aufruf.id ? { id: aufruf.id } : {}),
        response: b.fehler ? { error: text } : { output: text } } }];
    });
    return parts.length ? [{ role, parts }] : [];
  });
}

export function googleBody(system: string, contents: ReturnType<typeof googleVerlauf>, werkzeuge: ApiWerkzeugDef[], maxTokens: number): Objekt {
  return { contents, ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    generationConfig: { maxOutputTokens: maxTokens, candidateCount: 1 },
    ...(werkzeuge.length ? { tools: [{ functionDeclarations: werkzeuge.map(w => ({
      name: w.name, description: w.beschreibung, parametersJsonSchema: w.schema,
    })) }] } : {}) };
}

export function antwortAusGoogle(daten: Objekt): { vorhanden: boolean; inhalt: Block[]; stop: ApiAnbieterAntwort['stop']; stop_roh: string | null; nutzung: ApiNutzung | null } {
  const candidate = liste(daten.candidates)[0];
  const parts = liste(objekt(candidate?.content)?.parts);
  const u = objekt(daten.usageMetadata);
  const cached = token(u?.cachedContentTokenCount);
  const nutzung = u && typeof u.promptTokenCount === 'number' ? {
    input: Math.max(0, token(u.promptTokenCount) - cached), cache_read: cached, cache_creation: 0,
    output: token(u.candidatesTokenCount) + token(u.thoughtsTokenCount),
  } : null;
  const inhalt: Block[] = [];
  if (parts.length) inhalt.push({ typ: 'roh', anbieter: 'google-api', block: { parts } });
  for (const part of parts) {
    if (typeof part.text === 'string' && part.thought !== true) inhalt.push({ typ: 'text', text: part.text });
    const call = objekt(part.functionCall);
    if (typeof call?.name === 'string' && call.name) {
      inhalt.push({ typ: 'werkzeug_aufruf', id: randomUUID(), name: call.name, eingabe: objekt(call.args) ?? {} });
    }
  }
  const status = candidate?.finishReason ?? objekt(daten.promptFeedback)?.blockReason;
  const stop_roh = typeof status === 'string' ? status : null;
  const blockiert = typeof objekt(daten.promptFeedback)?.blockReason === 'string'
    || ['SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'RECITATION', 'IMAGE_SAFETY'].includes(stop_roh ?? '');
  const stop = blockiert ? 'abgelehnt' : stop_roh === 'MAX_TOKENS' ? 'max_tokens'
    : inhalt.some(b => b.typ === 'werkzeug_aufruf') ? 'werkzeug' : stop_roh === 'STOP' ? 'ende' : 'sonstig';
  return { vorhanden: !!candidate || blockiert, inhalt, stop, stop_roh, nutzung };
}
