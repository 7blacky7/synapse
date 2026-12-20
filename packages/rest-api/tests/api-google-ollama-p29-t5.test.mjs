import assert from 'node:assert/strict';
import test from 'node:test';
import { antwortAusGoogle, googleBody, googleVerlauf } from '../dist/services/api-google-format.js';
import { lokaleOllamaModelle } from '../../core/dist/services/modell-endpunkte.js';

test('Gemini sends the native signature and function ID unchanged in the next round', () => {
  const part = { functionCall: { id: 'tool-1', name: 'lese_datei', args: { pfad: 'README.md' } }, thoughtSignature: 'fixture-signature' };
  const antwort = antwortAusGoogle({
    candidates: [{ content: { parts: [part] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 20, candidatesTokenCount: 10, thoughtsTokenCount: 15 },
  });
  assert.equal(antwort.vorhanden, true);
  assert.equal(antwort.stop, 'werkzeug');
  assert.deepEqual(antwort.nutzung, { input: 80, cache_read: 20, cache_creation: 0, output: 25 });
  const aufruf = antwort.inhalt.find(block => block.typ === 'werkzeug_aufruf');
  const contents = googleVerlauf([
    { rolle: 'assistant', inhalt: antwort.inhalt },
    { rolle: 'tool', inhalt: [{ typ: 'werkzeug_ergebnis', aufruf_id: aufruf.id, inhalt: [{ typ: 'text', text: 'Inhalt' }] }] },
  ]);
  assert.deepEqual(contents, [
    { role: 'model', parts: [part] },
    { role: 'user', parts: [{ functionResponse: { name: 'lese_datei', id: 'tool-1', response: { output: 'Inhalt' } } }] },
  ]);
  const schema = { type: 'object', properties: { pfad: { type: 'string' } } };
  const body = googleBody('Anweisung', contents, [{ name: 'lese_datei', beschreibung: 'Datei lesen', schema }], 100);
  assert.deepEqual(body.tools[0].functionDeclarations[0].parametersJsonSchema, schema);
  assert.deepEqual(antwortAusGoogle({ promptFeedback: { blockReason: 'SAFETY' } }).stop, 'abgelehnt');
});

test('Ollama imports locally installed models and filters cloud proxies', () => {
  const result = lokaleOllamaModelle({ models: [
    { model: 'qwen3:8b' },
    { model: 'gpt-oss:cloud' },
    { model: 'alias:latest', remote_model: 'qwen3-coder' },
    { model: 'alias2:latest', remote_host: 'https://ollama.com' },
  ] });
  assert.deepEqual(result.map(model => model.id), ['qwen3:8b']);
  assert.throws(() => lokaleOllamaModelle({ data: [] }), /ollama_katalog_format/);
});
