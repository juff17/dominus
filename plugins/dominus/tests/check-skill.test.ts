import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { row } from '../../../backend/settings/catalog.ts'

const evidence = readFileSync(new URL('../skills/check/references/evidence.md', import.meta.url), 'utf8')
const flat = evidence.replace(/\s+/g, ' ')

test('the check skill says what to propose for every place Post test proof to offers', () => {
  const r = row('tickets.review.proof')
  assert.ok(evidence.includes(r.key), `evidence.md doesn’t name ${r.key}, so an agent can’t find the user’s choice.`)
  const table = evidence.slice(evidence.indexOf('| Value | Propose |'))
  const listed = [...table.slice(0, table.indexOf('\n\n')).matchAll(/^\| `(\w+)` \|/gm)].map(m => m[1])
  assert.deepEqual(listed, r.choices.map(c => c.value), 'evidence.md’s table and the setting’s choices differ: an agent would not know where a choice sends the proof.')
  for (const tool of ['propose_jira', 'propose_general_comment']) assert.ok(evidence.includes(tool), `evidence.md doesn’t name ${tool}.`)
})

test('the check skill skips a missing ticket or PR, says so in the report, and proposes no proof on a failing or feedback run', () => {
  for (const rule of ["because there's no ticket or no open PR, skip it and propose only to the other chosen one", "Never use a place the user didn't choose", 'Put each skip in the report', 'With `--feedback`, no proof is proposed', "Propose it only when the run's verdict is `PASS`"])
    assert.ok(flat.includes(rule), `evidence.md no longer says: ${rule}`)
})
