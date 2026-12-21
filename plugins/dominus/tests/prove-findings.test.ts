import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ')

test('a blocking finding needs a run, and one that can’t be run is marked rather than dropped', () => {
  const rules: [string, string][] = [
    ['skills/check/references/review.md', 'Keep the exact command, what it printed and what it should have printed'],
    ['skills/check/references/review.md', 'mark it "not proven" and say why'],
    ['skills/check/references/review.md', 'Never drop a finding for that'],
    ['skills/check/references/review.md', 'With `--review-only` it stays "not proven"'],
    ['skills/check/references/review.md', 'or in your scratchpad when you\'re read-only. Never write it in the repo'],
    ['skills/check/references/review.md', '[should-fix] and [nit] findings need no run'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})

test('the user sees the proof in Approvals, under the comment', () => {
  const rules: [string, string][] = [
    ['skills/check/references/approvals.md', 'For a [blocking] finding, end `context` with the command that proves it'],
    ['skills/check/references/approvals.md', 'or with "Not proven:" and why'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})

test('the review names the one fact the change rests on', () => {
  const rules: [string, string][] = [
    ['skills/check/references/review.md', 'Prove it with a run, or mark it "not proven"'],
    ['skills/check/references/review.md', 'The fact the change rests on goes first, with its proof'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})
