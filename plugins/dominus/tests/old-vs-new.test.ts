import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { FOUND_WORKTREE, MADE_WORKTREE } from '../../../backend/core/prompts/shared.ts'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ')

test('a case about changed behavior runs on the old version too, apart from the new one', () => {
  const rules: [string, string][] = [
    ['skills/check/references/test.md', 'runs twice, on the old version and on the new one'],
    ['skills/check/references/test.md', 'The two never share a database'],
    ['skills/check/references/test.md', 'the case doesn\'t test the change: fix the case'],
    ['skills/check/references/backend.md', 'It takes the base URL as an argument'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})

test('the old version is cleaned up, and a run that can’t start it still counts', () => {
  const rules: [string, string][] = [
    ['skills/check/references/test.md', 'stop the old version and remove its worktree with `git worktree remove --force <run folder>/base`'],
    ['skills/check/references/test.md', 'The case still counts on the new version alone'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})

test('only the new version decides the verdict, and the old one’s pictures are captioned', () => {
  const rules: [string, string][] = [
    ['skills/check/references/evidence.md', 'Only the After decides its status'],
    ['skills/check/references/evidence.md', 'caption the first "Before this change"'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})

test('the hub’s own lines leave room for the old version’s worktree, or the agent skips the comparison', () => {
  for (const line of [MADE_WORKTREE, FOUND_WORKTREE]) assert.ok(line.includes('except a throwaway one a skill has you make and remove'), line)
})
