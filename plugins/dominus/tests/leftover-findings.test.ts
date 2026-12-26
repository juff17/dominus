import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ')

test('a finding left unfixed reaches the user in Dominus, not only in report.md', () => {
  const rules: [string, string][] = [
    ['skills/check/references/review.md', 'With `--fix`, a finding you leave unfixed must reach the user in Dominus'],
    ['skills/check/references/review.md', 'Propose it as a comment on the PR'],
    ['skills/check/references/review.md', 'Hand it back with its file:line and why it was left'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})
