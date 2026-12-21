import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ')

test('a finding left unfixed reaches the user in Dominus, not only in report.md', () => {
  const rules: [string, string][] = [
    ['skills/check/references/review.md', 'With `--fix`, a finding you leave unfixed must reach the user in Dominus'],
    ['skills/check/references/review.md', 'Propose it as a comment on the PR'],
    ['skills/check/references/review.md', 'Hand it to `ticket-work` with its file:line and why it was left'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})

test('the worker shows them with the PR, as flags or in its body', () => {
  const rules: [string, string][] = [
    ['skills/ticket-work/SKILL.md', 'flag each [blocking] or [should-fix] finding with `flag_review`'],
    ['skills/ticket-work/SKILL.md', 'list it in the PR\'s body as a known gap'],
    ['skills/ticket-work/SKILL.md', 'in the same call as your other flags, because each call replaces the last'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})
