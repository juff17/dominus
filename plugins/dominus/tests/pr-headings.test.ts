import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ')

test('every PR body has the same headings, unless the repo has a template', () => {
  const rules: [string, string][] = [
    ['skills/ticket-work/references/forge.md', 'Follow the repo\'s PR template when it has one'],
    ['skills/ticket-work/references/forge.md', '`## Why`'],
    ['skills/ticket-work/references/forge.md', '`## What changed`'],
    ['skills/ticket-work/references/forge.md', '`## Tradeoffs`'],
    ['skills/ticket-work/references/forge.md', '`## Blast radius`'],
    ['skills/ticket-work/references/forge.md', '`## Verification`'],
    ['skills/ticket-work/references/forge.md', 'Leave out Tradeoffs when it\'s empty, never the others'],
  ]
  for (const [path, rule] of rules) assert.ok(read(path).includes(rule), `${path} no longer says: ${rule}`)
})
