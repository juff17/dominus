import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const SKILLS = join(import.meta.dirname, '..', 'skills')
const read = (...path: string[]): string => readFileSync(join(SKILLS, ...path), 'utf8')

test('the worker builds, then reviews and tests its change, then proposes the PR', () => {
  const steps = [...read('ticket-work', 'SKILL.md').matchAll(/^## \d\. (.+)$/gm)].map(m => m[1])
  assert.deepEqual(steps, ['Read the ticket', 'Find the repo and the worktree', 'Do the work', 'Review and test it', 'Finish'])
  assert.match(read('ticket-work', 'SKILL.md').split('## 4. ')[1], /references\/self-check\.md/)
})

test('the worker calls the plugin’s own review, then its test, as the worker and allowed to fix', () => {
  const check = read('ticket-work', 'references', 'self-check.md')
  const called = [...check.matchAll(/^Run `dominus:([a-z-]+)`/gm)].map(m => m[1])
  assert.deepEqual(called, ['review', 'test'])
  for (const skill of called) assert.ok(existsSync(join(SKILLS, skill, 'SKILL.md')), skill)
  assert.match(check, /^https:\S+ --fix$/m)
  assert.match(check, /^Role: worker$/m)
  assert.match(check, /^Worktree: /m)
})

test('only a call from the worker changes what check does', () => {
  const body = read('check', 'SKILL.md')
  const inline = body.split('\n\n').filter(p => p.includes('`Role: worker`'))
  assert.equal(inline.length, 1)
  assert.match(inline[0], /`ticket-work`/)
  assert.match(body, /Then ask one AskUserQuestion, and only one/)
})
