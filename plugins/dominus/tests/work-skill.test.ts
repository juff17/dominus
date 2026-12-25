import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const SKILLS = join(import.meta.dirname, '..', 'skills')
const read = (...path: string[]): string => readFileSync(join(SKILLS, ...path), 'utf8')

test('the skill sorts what was asked, builds, then reviews and tests its change, then finishes', () => {
  const body = read('work', 'SKILL.md')
  const steps = [...body.matchAll(/^## \d\. (.+)$/gm)].map(m => m[1])
  assert.deepEqual(steps, ['Sort what was asked', 'Do the work', 'Review and test it', 'Finish'])
  assert.match(body.split('## 3. ')[1], /references\/self-check\.md/)
})

test('only work on a ticket reads the ticket page', () => {
  const sorted = read('work', 'SKILL.md').split('## 1. ')[1].split('## 2. ')[0]
  const rows = sorted.split('\n').filter(l => l.includes('references/ticket.md'))
  assert.equal(rows.length, 1)
  assert.match(rows[0], /^\| Work on a ticket \|/)
  assert.ok(existsSync(join(SKILLS, 'work', 'references', 'ticket.md')))
})

test('the skill names none of Dominus’s own steps, because a skill of the user’s own would lose them', () => {
  const files = ['SKILL.md', ...readdirSync(join(SKILLS, 'work', 'references')).map(f => join('references', f))]
  for (const f of files) {
    const own = read('work', f).match(/propose_\w+|flag_review|wait_for_proposal|desktop app|\bApprovals\b|git stash|the hub\b/g) ?? []
    assert.deepEqual(own, [], `${f} names a step of Dominus's: put it in backend/core/prompts or the tool's description, so it holds with any skill`)
  }
})

test('the worker calls the plugin’s own check once, as the worker and allowed to fix', () => {
  const check = read('work', 'references', 'self-check.md')
  const called = [...check.matchAll(/^Run `dominus:([a-z-]+)`/gm)].map(m => m[1])
  assert.deepEqual(called, ['check'])
  for (const skill of called) assert.ok(existsSync(join(SKILLS, skill, 'SKILL.md')), skill)
  assert.match(check, /^https:\S+ --fix$/m)
  assert.match(check, /^retry-failed-payouts --fix$/m, 'a task with no ticket is checked by its branch')
  assert.match(check, /^Asked: /m)
  assert.match(check, /^Role: worker$/m)
  assert.match(check, /^Worktree: /m)
})

test('only a call from the worker changes what check does', () => {
  const body = read('check', 'SKILL.md')
  const inline = body.split('\n\n').filter(p => p.includes('`Role: worker`'))
  assert.equal(inline.length, 1)
  assert.match(inline[0], /`Asked:`/)
  assert.match(body, /Then ask one AskUserQuestion, and only one/)
})
