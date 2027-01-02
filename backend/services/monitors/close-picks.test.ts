import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'
import { closePicks, closesByRule } from './close-picks.ts'

const root = mkdtempSync(join(tmpdir(), 'close-picks-'))
after(() => rmSync(root, { recursive: true, force: true }))
const log = { warn: () => {} }

test('a pick is kept for its own session across a restart, and the last one wins', () => {
  const file = join(root, 'picks.json')
  const picks = closePicks({ file, log, now: () => 1 })
  assert.equal(picks.of('a'), undefined)
  picks.pick('a', true)
  picks.pick('b', true)
  picks.pick('a', false)
  for (const p of [picks, closePicks({ file, log, now: () => 2 })]) assert.deepEqual([p.of('a'), p.of('b'), p.of('c')], [false, true, undefined])
})

test('a pick of Close when merged stays through a /clear, until it is picked anew', () => {
  const picks = closePicks({ file: join(root, 'cleared.json'), log, now: () => 1 })
  picks.pick('s-1', true)
  picks.pick('s-2', false)
  assert.deepEqual([picks.of('s-3', ['s-1']), picks.of('s-3', ['s-1', 's-2']), picks.of('s-3', ['s-0'])], [true, false, undefined])
  picks.pick('s-3', true)
  assert.equal(picks.of('s-3', ['s-1', 's-2']), true)
})

test('the oldest picks are dropped once there are too many', () => {
  let now = 0
  const picks = closePicks({ file: join(root, 'many.json'), log, now: () => ++now })
  for (let i = 0; i <= 1000; i++) picks.pick(`s${i}`, true)
  assert.deepEqual([picks.of('s0'), picks.of('s1'), picks.of('s1000')], [undefined, true, true])
})

test('without a pick the rule of the repo’s own forge decides, and either forge’s when the repo has none', () => {
  const rules = rulesWith({ 'github-merged-session-close': { isOn: true } })
  assert.equal(closesByRule(rules, ['gh']), true)
  assert.equal(closesByRule(rules, ['gl']), false)
  assert.equal(closesByRule(rules, []), true)
  assert.equal(closesByRule(rulesWith({}), ['gh']), false)
})
