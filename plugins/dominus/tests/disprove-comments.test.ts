import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ')

test('a comment is called wrong only with proof, and without it the user decides', () => {
  const rules: [string, string][] = [
    ['skills/pr-babysit/references/feedback.md', '"Wrong" and "already handled" need proof, whether a person or a bot wrote the comment'],
    ['skills/pr-babysit/references/feedback.md', 'No proof either way: it\'s Unsure, not No'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})

test('a declined comment about security or data always waits for the user', () => {
  const rules: [string, string][] = [
    ['skills/pr-babysit/references/feedback.md', 'even with proof, propose the reply with a `briefing`, so it waits for the user'],
    ['skills/pr-babysit/references/feedback.md', 'A briefed reply always waits for them'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})
