import assert from 'node:assert/strict';
import { test } from 'node:test';
import { updateSpecialistSkillTool } from '../dist/tools/specialists.js';

test('P35-T39: update_skill ohne gültigen Zielagenten bricht vor dem Dateizugriff ab', async () => {
  for (const name of [undefined, 'undefined', null, 'null', '', '  ', ['agent'], '..', 'a/b', 'a\\b']) {
    await assert.rejects(
      updateSpecialistSkillTool(name, '', undefined, 'add', 'Testeintrag', 'errors'),
      /skill_agent_name_ungueltig/,
    );
  }
});
