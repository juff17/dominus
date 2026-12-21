import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ')

test('the report names the tested change by a patch id that sees whitespace, and babysit compares the same id', () => {
  const rules: [string, string][] = [
    ['skills/check/SKILL.md', 'a line `Patch: <id>`'],
    ['skills/check/SKILL.md', 'git patch-id --verbatim'],
    ['skills/check/SKILL.md', 'after the last fix is committed'],
    ['skills/pr-babysit/SKILL.md', 'git patch-id --verbatim'],
    ['skills/pr-babysit/SKILL.md', 'with an old base, a rebase looks like a change'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})

test('a change after the test reaches the user once, in Approvals, and a plain rebase says nothing', () => {
  const rules: [string, string][] = [
    ['skills/pr-babysit/SKILL.md', 'One note per PR is enough'],
    ['skills/pr-babysit/SKILL.md', 'the code is as tested. Say nothing'],
    ['skills/pr-babysit/SKILL.md', 'Never start a reviewer yourself'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})
