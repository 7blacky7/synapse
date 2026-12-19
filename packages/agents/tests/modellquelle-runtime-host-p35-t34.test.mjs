import assert from 'node:assert/strict'
import os from 'node:os'
import { test } from 'node:test'
import { modellQuelleUeberApi } from '../dist/modelle-api.js'

test('P35-T34 (Runtime-Daemon-Hostvertrag): Wrapper lädt den Codex-Alias für gemeinsamen und einzelnen Host', async t => {
  const faelle = [
    [{ SYNAPSE_RUNTIME_NAME: 'codex', SYNAPSE_RUNTIME_HOST: 'synapse-runtime-cli' }, 'synapse-runtime-cli'],
    [{ SYNAPSE_RUNTIME_NAME: 'codex' }, 'synapse-runtime-codex'],
    [{ SYNAPSE_RUNTIME_HOST: 'synapse-runtime-cli' }, os.hostname()],
  ]
  let erwartet
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://synapse.invalid/api/daemon/specialist/daten')
    assert.deepEqual(JSON.parse(init.body), {
      host: erwartet, daemon_id: 'daemon-' + erwartet + '-' + process.pid, aktion: 'modelle',
    })
    return Response.json({ modelle: [{ alias: 'gpt-6.2-sol-codex' }] })
  })
  for (const [env, host] of faelle) {
    erwartet = host
    const modellQuelle = modellQuelleUeberApi({
      ...env, SYNAPSE_API_URL: 'https://synapse.invalid', SYNAPSE_API_TOKEN: 'fixture',
    })
    assert.deepEqual(await modellQuelle(), [{ alias: 'gpt-6.2-sol-codex' }])
  }
})
