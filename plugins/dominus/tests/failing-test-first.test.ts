import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ')

test('a bug is seen failing before the fix, and the same check passes after it', () => {
  const rules: [string, string][] = [
    ['skills/ticket-work/SKILL.md', 'Before you change the code, write the test that would have caught it, run it, and keep the output'],
    ['skills/ticket-work/SKILL.md', 'It must fail for the reason the ticket gives'],
    ['skills/ticket-work/SKILL.md', 'run step 2\'s test or reproduction again, unchanged'],
    ['skills/ticket-work/references/forge.md', 'failing before the fix and passing after it'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})

test('the failing test is never a commit of its own, because a commit hook may refuse it', () => {
  const rules: [string, string][] = [
    ['skills/ticket-work/SKILL.md', 'A bug\'s test and its fix go in one commit'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})

test('the standards ask for tests that can fail', () => {
  const rules: [string, string][] = [
    ['references/standards.md', 'A test would still pass with the behavior broken'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})
