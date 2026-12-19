import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { aendereProjektAgentenWissen, bereiteProjektAgentenWissenVor } from '../../core/dist/index.js';

test('P35-T32 (#48052/#48055): API-Start, update_skill und Neustart im gemeinsamen Share-Format', async t => {
  const root = await mkdtemp(join(process.cwd(), '.p35-t32-api-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectPfad = join(root, 'fixture');
  const name = 'api-agent';
  const dir = join(projectPfad, '.synapse', 'agents', name);
  await bereiteProjektAgentenWissenVor(projectPfad, name, 'api-haiku', 'subagent');
  assert.deepEqual((await readdir(dir)).sort(), [
    'context.md', 'errors.md', 'meta.yaml', 'patterns.md', 'rules.md', 'system-prompt.txt',
  ]);
  assert.match(await readFile(join(dir, 'meta.yaml'), 'utf8'), /name: api-agent\nmodel: api-haiku\nexpertise: subagent\ncreated: /);
  await aendereProjektAgentenWissen(projectPfad, name, 'rules', 'add', 'Neue eigene Regel');
  const regel = await readFile(join(dir, 'rules.md'), 'utf8');
  assert.match(regel, /^## \d{4}-\d{2}-\d{2}\n- Neue eigene Regel\n$/);
  const neu = await bereiteProjektAgentenWissenVor(projectPfad, name, 'api-haiku', 'subagent');
  assert.match(neu, /Neue eigene Regel/);
  assert.equal(await readFile(join(dir, 'system-prompt.txt'), 'utf8'), neu);
  assert.deepEqual(await readdir(join(projectPfad, '.synapse', 'agents')), [name]);
});
