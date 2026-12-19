import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agyAboLimitReset, claudeAboLimit, codexAboLimit } from '../dist/abo-limit.js'

test('P35-T36 (#48061): Anbieter-Abo-Limit mit Reset, voller Kontext löst es nie aus', () => {
  const jetzt = Date.UTC(2026, 11, 19, 12)
  assert.equal(agyAboLimitReset('⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h7m30s.', jetzt),
    jetzt + 7650000)
  assert.equal(agyAboLimitReset('The model context window is full.', jetzt), null)
  assert.equal(agyAboLimitReset('Kontextlimit erreicht. Wird zurückgesetzt in 5 Stunden.', jetzt), null)
  assert.equal(agyAboLimitReset('Individual quota reached. Resets soon.', jetzt), null)
})

test('P35-T36 (GitHub openai/codex #68675, anthropics/claude-code #89863): CLI-Resetzeiten', () => {
  const zeit = Date.parse('Dec 17, 2026 1:27 AM')
  assert.deepEqual(codexAboLimit("You've hit your usage limit. Upgrade to Pro or try again at Dec 17th, 2026 1:27 AM.", zeit - 1000), { resetsAt: Math.round(zeit / 1000) })
  assert.deepEqual(codexAboLimit('Usage limit reached. Try again in 2 hours 3 min.', zeit), { resetsAt: Math.round(zeit / 1000) + 7380 })
  assert.equal(codexAboLimit('The model context window is full.'), null)
  assert.equal(codexAboLimit('Rate limit reached for requests per minute.'), null)
  const jetzt = Date.UTC(2026, 11, 19, 17)
  assert.deepEqual(claudeAboLimit("You've hit your limit · resets 2:50pm (America/Toronto)", jetzt), { resetsAt: Date.UTC(2026, 11, 19, 19, 50) })
  const abends = Date.UTC(2026, 11, 19, 23)
  assert.deepEqual(claudeAboLimit("You've hit your session limit · resets 2am (America/New_York)", abends), { resetsAt: Date.UTC(2026, 11, 20, 7) })
  assert.equal(claudeAboLimit('Context window is full.'), null)
})
