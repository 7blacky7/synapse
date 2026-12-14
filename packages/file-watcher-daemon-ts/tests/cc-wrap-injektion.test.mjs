/** cc-wrap-Injektion gegen einen Fake-Socket. Nach Build: node --test packages/file-watcher-daemon-ts/tests/cc-wrap-injektion.test.mjs */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { rmSync } from 'node:fs'
import { injiziereCcWrap, ccWrapSocketPfad } from '../dist/cc-wrap-injektion.js'

test('schreibt {text,submit} in den Socket der PID', async () => {
  const pid = 900000 + Math.floor(Math.random() * 90000)
  const pfad = ccWrapSocketPfad(pid)
  rmSync(pfad, { force: true })
  const empfangen = new Promise((res) => { const srv = createServer((c) => { let d = ''; c.on('data', (x) => d += x); c.on('end', () => { srv.close(); res(d) }) }); srv.listen(pfad) })
  await new Promise((r) => setTimeout(r, 50))
  const r = await injiziereCcWrap(pid, 'hallo')
  assert.equal(r.ok, true)
  assert.deepEqual(JSON.parse(String(await empfangen).trim()), { text: 'hallo', submit: true })
  rmSync(pfad, { force: true })
})

test('ohne Socket: socket_fehlt', async () => {
  assert.equal((await injiziereCcWrap(999999999, 'x')).grund, 'socket_fehlt')
  assert.equal((await injiziereCcWrap(1, 'x')).grund, 'pid_ungueltig')
})
