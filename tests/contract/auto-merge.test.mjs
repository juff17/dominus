import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { REPO } from '../harness.mjs'

const FLOW = readFileSync(join(REPO, '.github/workflows/auto-merge.yml'), 'utf8')
const NEVER_PR_CODE = "auto-merge.yml runs with a write token, so it must never check out or run the PR's code. Check out the default branch only, without keeping credentials, and read the PR through the API."
const BLOCKED = 'GitHub blocks pull_request_target in public repos, so every run fails before it starts. Start from workflow_run, which also runs the copy on main.'

test('the auto-merge workflow starts when a PR passes its tests, from an event GitHub still runs', () => {
  assert.doesNotMatch(FLOW, /pull_request_target/, BLOCKED)
  assert.match(FLOW, /^ {2}workflow_run:\n {4}workflows: \[tests\]\n {4}types: \[completed\]$/m, BLOCKED)
  assert.match(FLOW, /github\.event\.workflow_run\.event == 'pull_request'/, 'Only the tests of a PR may lead to a merge.')
  assert.match(FLOW, /github\.event\.workflow_run\.conclusion == 'success'/, 'A PR merges only after its tests pass.')
})

test('the auto-merge workflow merges only the commit that was tested', () => {
  assert.match(FLOW, /SHA: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/)
  assert.match(FLOW, /gh pr merge .*--match-head-commit "\$SHA"/, 'A push after the tests must stop the merge, so pass --match-head-commit.')
})

test('the auto-merge workflow checks out only the default branch, and keeps no credentials', () => {
  const checkouts = FLOW.split(/\n(?= {6}- )/).filter(step => /uses: actions\/checkout@/.test(step))
  assert.ok(checkouts.length > 0, NEVER_PR_CODE)
  for (const step of checkouts) {
    assert.match(step, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/, NEVER_PR_CODE)
    assert.match(step, /persist-credentials: false/, NEVER_PR_CODE)
  }
  assert.equal(FLOW.match(/ref:/g)?.length, checkouts.length, NEVER_PR_CODE)
})

test('the auto-merge workflow does nothing unless the repo turns it on', () => {
  assert.match(FLOW, /^ {6}vars\.AUTO_MERGE == 'on' &&$/m, 'Auto-merge ships switched off. It runs only when the repo variable AUTO_MERGE is on.')
})

test('the two-week check on main asks for enough runs to reach back two weeks', () => {
  const run = readFileSync(join(REPO, 'scripts/merge-risk/run.ts'), 'utf8')
  assert.match(run, /'--limit', '1000'/, 'main has about 20 runs a day, so 200 covered only 10 days and no PR could ever merge. 1000 is the most GitHub returns.')
})
