import assert from 'node:assert/strict'
import { test } from 'node:test'
import { aRule, rulesWith } from '../../settings/rule-fixtures.test.ts'
import { isDue, openers } from './autostart.ts'

const NOW = 1_790_000_000_000
const DAY = 24 * 3600_000
const pr = { forge: 'gh' as const, author: 'amy', mine: false, createdAt: NOW - DAY / 2 }

test('off to start with: nobody’s PR gets a monitor', () => {
  assert.equal(isDue({ ...pr, mine: true }, rulesWith(), 'monitor', NOW), false)
  assert.deepEqual(openers(rulesWith(), 'gh'), { authors: [], isAnyone: false })
})

test('me is your own PRs, a name is theirs, anyone is all, and each only for its own action and app', () => {
  const me = rulesWith({ 'github-opened-me-monitor': { isOn: true } })
  assert.deepEqual([isDue({ ...pr, mine: true }, me, 'monitor', NOW), isDue(pr, me, 'monitor', NOW)], [true, false])
  const amy = rulesWith({}, [aRule('github', 'opened', '@Amy', 'review')])
  assert.deepEqual([isDue(pr, amy, 'review', NOW), isDue(pr, amy, 'monitor', NOW), isDue({ ...pr, author: 'bob' }, amy, 'review', NOW)], [true, false, false])
  assert.equal(isDue({ ...pr, forge: 'gl' }, amy, 'review', NOW), false)
  const anyone = rulesWith({}, [aRule('gitlab', 'opened', 'anyone', 'monitor')])
  assert.equal(isDue({ ...pr, forge: 'gl' }, anyone, 'monitor', NOW), true)
})

test('a person’s own rule wins over everyone else’s, and everyone else never means you', () => {
  const all = rulesWith({}, [aRule('github', 'opened', 'anyone', 'monitor', { opt: '7' }), aRule('github', 'opened', '@amy', 'monitor', { isOn: false }), aRule('github', 'opened', '@bob', 'monitor', { opt: '1' })])
  const old = { ...pr, createdAt: NOW - 3 * DAY }
  const due = (author: string, mine = false) => isDue({ ...old, author, mine }, all, 'monitor', NOW)
  assert.deepEqual([due('zed'), due('amy'), due('bob'), due('jo', true)], [true, false, false, false])
})

test('a bot matches with or without its [bot] ending', () => {
  const rules = rulesWith({}, [aRule('github', 'opened', '@renovate[bot]', 'monitor')])
  for (const author of ['renovate', 'renovate[bot]']) assert.equal(isDue({ ...pr, author }, rules, 'monitor', NOW), true, author)
})

test('only younger than the rule’s days, and never one whose age is unknown', () => {
  const one = rulesWith({ 'github-opened-me-monitor': { isOn: true, opt: '1' } })
  const mine = { ...pr, mine: true }
  assert.deepEqual([NOW - DAY + 1, NOW - DAY, 0].map(createdAt => isDue({ ...mine, createdAt }, one, 'monitor', NOW)), [true, false, false])
})

test('the read asks for named people, or everyone, per app', () => {
  const rules = rulesWith({ 'github-opened-me-monitor': { isOn: true } }, [aRule('github', 'opened', '@amy', 'monitor'), aRule('github', 'opened', '@amy', 'review'), aRule('gitlab', 'opened', 'anyone', 'review'), aRule('github', 'opened', '@zed', 'review', { isOn: false })])
  assert.deepEqual(openers(rules, 'gh'), { authors: ['amy'], isAnyone: false })
  assert.deepEqual(openers(rules, 'gl'), { authors: [], isAnyone: true })
})
