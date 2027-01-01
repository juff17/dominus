import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { row } from '../../../backend/settings/catalog.ts'

const evidence = readFileSync(new URL('../skills/check/references/evidence.md', import.meta.url), 'utf8')
const flat = evidence.replace(/\s+/g, ' ')
const skill = readFileSync(new URL('../skills/check/SKILL.md', import.meta.url), 'utf8').replace(/\s+/g, ' ')

test('the check skill says what to propose for every place Post test proof to offers', () => {
  const r = row('tickets.review.proof')
  assert.ok(evidence.includes(r.key), `evidence.md doesn’t name ${r.key}, so an agent can’t find the user’s choice.`)
  const table = evidence.slice(evidence.indexOf('| Value | Propose |'))
  const listed = [...table.slice(0, table.indexOf('\n\n')).matchAll(/^\| `(\w+)` \|/gm)].map(m => m[1])
  assert.deepEqual(listed, r.choices.map(c => c.value), 'evidence.md’s table and the setting’s choices differ: an agent would not know where a choice sends the proof.')
  for (const tool of ['propose_jira', 'propose_general_comment']) assert.ok(evidence.includes(tool), `evidence.md doesn’t name ${tool}.`)
})

test('the check skill skips a missing ticket or PR, says so in the report, and proposes no proof on a failing or feedback run', () => {
  for (const rule of ["because there's no ticket or no open PR, skip it and propose only to the other chosen one", "Never use a place the user didn't choose", 'Put each skip in the report', 'With `--feedback`, no proof is proposed unless `--proof` is there too', "Propose it only when the run's verdict is `PASS`"])
    assert.ok(flat.includes(rule), `evidence.md no longer says: ${rule}`)
})

test('with --proof the check skill names the tested commit, proposes each failed test on the PR, and still changes no code', () => {
  for (const rule of ['the commit it was tested on (`git rev-parse --short=12 HEAD` in the worktree)', 'Only with `--proof`, and only for a case that ran and failed', 'Propose each failure as a comment on the PR, whatever `tickets.review.proof` says and even when the run is blocked', 'one comment per cause', "With `--feedback`, skip the question here: SKILL.md's step 5 asks once", 'and never on the ticket', 'never push them to the repo', 'GitHub takes pictures only from someone with write access to the repo', 'with every screenshot left out of the text and still in `images`'])
    assert.ok(flat.includes(rule), `evidence.md no longer says: ${rule}`)
  for (const rule of ['`--proof` goes with `--feedback`: the code still doesn\'t change', "On anyone else's, act as if it were there only when the user asks for the proof", "Never edit the repo's files, commit or push there", 'Keep the test half\'s proof in the run folder and propose no comment with it', 'when either half proposed comments or the proof, first wait'])
    assert.ok(skill.includes(rule), `SKILL.md no longer says: ${rule}`)
})

test('no other file of the check skill forbids what --proof asks for, or stops an unattended reviewer at a question', () => {
  const read = (name: string) => readFileSync(new URL(`../skills/check/references/${name}.md`, import.meta.url), 'utf8').replace(/\s+/g, ' ')
  assert.ok(read('frontend').includes("Never post a screenshot of a failing or broken screen, except a failed test's own with `--proof`"), 'frontend.md forbids a failed test’s screenshots again.')
  assert.ok(read('backend').includes('With `--feedback`, keep the script in the run folder'), 'backend.md asks to commit a script in a run that may change no code.')
})

test('the check skill records a video only after login, never the user’s own screen, and looks at it before posting', () => {
  const read = (name: string) => readFileSync(new URL(`../skills/check/references/${name}.md`, import.meta.url), 'utf8').replace(/\s+/g, ' ')
  for (const rule of ['Log in before you start', 'Never record a page that shows a secret', "Never record the user's own screen", 'Look at it before it goes in the report', 'fps=1,scale=480:-1,tile=6x5', '30 seconds at most', 'could a reviewer tell that it works, or how it fails, from a before and an after screenshot?', 'Many steps alone are no reason to record', 'npx playwright install ffmpeg']) assert.ok(read('video').includes(rule), `video.md no longer says: ${rule}`)
  for (const name of ['frontend', 'evidence']) assert.ok(read(name).includes('`video.md`'), `${name}.md no longer points to video.md, so no agent would read it.`)
})

test('the review looks for the five kinds of test that prove nothing, each with what to do and when it is fine', () => {
  const read = (name: string) => readFileSync(new URL(`../skills/check/references/${name}.md`, import.meta.url), 'utf8')
  assert.ok(read('review').includes('| Tests that prove nothing | The diff adds or changes a test, or a helper tests use | `tests.md` |'), 'review.md no longer sends the reviewer to tests.md.')
  const rows = read('tests').split('\n').filter(l => l.startsWith('| ')).slice(2).map(l => l.split(' | '))
  assert.deepEqual(rows.map(r => [r[0]?.slice(2, 22), r.length]), [['Mocking your own mod', 4], ['Expected value compu', 4], ['An action on somethi', 4], ['Fixed waits', 4], ['New skips and longer', 4]])
})
