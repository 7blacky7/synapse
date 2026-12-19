import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { agentLaufPfad, mitAgentLaufUmgebung } from '../dist/agent-lauf.js'
import { erzeugeWissen } from '../dist/wissen/index.js'
import { purgeAgentDir } from '../dist/skills.js'

test('P35-T32 (User #48042/#48043): Start legt eigenen Share an, update_skill bleibt beim Neustart erhalten', async t => {
  const basis = await mkdtemp(join(process.cwd(), '.p35-t32-'))
  t.after(() => rm(basis, { recursive: true, force: true }))
  const projektPfad = join(basis, 'projects', 'fixture')
  const agent = 'spezialist'
  const dir = join(projektPfad, '.synapse', 'agents', agent)
  const env = {
    SYNAPSE_AGENT_IDENTITY_ID: randomUUID(),
    SYNAPSE_API_URL: 'https://synapse.invalid',
    SYNAPSE_API_TOKEN: 'fixture',
    SYNAPSE_PROJEKT_WISSEN_SHARE: '1',
  }
  const umgebung = { projekt: 'fixture', projektPfad, log: () => {} }
  const api = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.method, 'GET')
    assert.match(url, /system-prompt\?nur_startkontext=1$/)
    return Response.json({ success: true, startkontext_text: 'Persona aus PG' })
  })

  await mitAgentLaufUmgebung(agent, 'fixture', env, async () => {
    const wissen = erzeugeWissen(umgebung)
    assert.equal(wissen.quelle, 'projekt-share')
    assert.match(agentLaufPfad(projektPfad, agent), /agent-runs/)
    await wissen.legeAn(agent, 'codex', 'Test')
    await wissen.legeSystemPromptAb(agent, (await wissen.liesAlles(agent)).text)
    assert.equal(await wissen.liesArt(agent, 'rules'), '')
    // update_skill add verwendet genau diese Dateioperation.
    await wissen.haengeAn(agent, 'rules', 'Ananas')
  })
  assert.equal(api.mock.callCount(), 0, 'Wissensdateien ohne PG-Seed oder PG-Spiegel')
  assert.deepEqual((await readdir(dir)).sort(), [
    'context.md', 'errors.md', 'meta.yaml', 'patterns.md', 'rules.md', 'system-prompt.txt',
  ])
  assert.match(await readFile(join(dir, 'rules.md'), 'utf8'), /Ananas/)

  await mitAgentLaufUmgebung(agent, 'fixture', env, async () => {
    const wissen = erzeugeWissen(umgebung)
    await wissen.legeAn(agent, 'codex', 'Test')
    await wissen.legeSystemPromptAb(agent, (await wissen.liesAlles(agent)).text)
    assert.match(await wissen.holeSystemPrompt(agent), /Ananas[\s\S]*Persona aus PG/)
  })
  assert.doesNotMatch(await readFile(join(dir, 'system-prompt.txt'), 'utf8'), /Persona aus PG/)
  await mitAgentLaufUmgebung(agent, 'fixture', { ...env, SYNAPSE_PROJEKT_WISSEN_SHARE: '0' }, async () => {
    assert.equal(erzeugeWissen(umgebung).art, 'api')
    const laufPfad = agentLaufPfad(projektPfad, agent)
    const nachbar = join(dirname(dir), 'anderer-agent')
    await mkdir(nachbar)
    await writeFile(join(nachbar, 'rules.md'), 'Andere Regel')

    assert.deepEqual(await purgeAgentDir(projektPfad, agent, true), [dir, laufPfad])
    await assert.rejects(readdir(dir), { code: 'ENOENT' })
    await assert.rejects(readdir(laufPfad), { code: 'ENOENT' })
    assert.equal(await readFile(join(nachbar, 'rules.md'), 'utf8'), 'Andere Regel')
    assert.deepEqual(await purgeAgentDir(projektPfad, agent, true), [dir, laufPfad])

    const fremd = join(basis, 'fremd')
    const anderesProjekt = join(basis, 'projects', 'anderes')
    await mkdir(join(fremd, 'agents', agent), { recursive: true })
    await mkdir(anderesProjekt)
    await symlink(fremd, join(anderesProjekt, '.synapse'))
    await assert.rejects(purgeAgentDir(anderesProjekt, agent, true))
    assert.deepEqual(await readdir(join(fremd, 'agents')), [agent])
  })
})
