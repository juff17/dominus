import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { REPO } from '../harness.mjs'

const FLOW = readFileSync(join(REPO, '.github/workflows/auto-merge.yml'), 'utf8')
const NEVER_PR_CODE = "auto-merge.yml runs with a write token, so it must never check out or run the PR's code. Check out the default branch only, without keeping credentials, and read the PR through the API."
const BLOCKED = 'GitHub blocks pull_request_target in public repos, so every run fails before it starts. Start from workflow_run, which also runs the copy on main.'

const STEPS = FLOW.slice(FLOW.indexOf('    steps:\n')).split(/\n(?= {6}- )/).slice(1)

test('the auto-merge workflow starts from an event GitHub still runs', () => {
  assert.equal(FLOW.slice(FLOW.indexOf('on:\n'), FLOW.indexOf('permissions:')), 'on:\n  workflow_run:\n    workflows: [tests]\n    types: [completed]\n\n', BLOCKED)
})

test('the auto-merge workflow runs only when it is switched on and a PR into the default branch passed its tests', () => {
  const condition = /^ {4}if: >-\n((?: {6}.*\n)+)/m.exec(FLOW)?.[1]?.trim().split(/\s*\n\s*/)
  assert.deepEqual(condition, [
    "vars.AUTO_MERGE == 'on' &&",
    "github.event.workflow_run.event == 'pull_request' &&",
    "github.event.workflow_run.conclusion == 'success' &&",
    'github.event.workflow_run.pull_requests[0].base.ref == github.event.repository.default_branch',
  ])
})

test('the auto-merge workflow runs only these commands, and none of them on the PR code', () => {
  assert.deepEqual(STEPS.map(step => /^ {6}(?:- | {2})(?:run|uses): (.*?)(?:@[0-9a-f]{40} # .*)?$/m.exec(step)?.[1]), [
    'actions/checkout',
    'actions/setup-node',
    'echo "verdict=$(node scripts/merge-risk/run.ts "$REPO" "$PR")" >> "$GITHUB_OUTPUT"',
    'echo "$VERDICT"',
    'gh pr merge --squash --match-head-commit "$SHA" "$PR" --repo "$REPO"',
  ], NEVER_PR_CODE)
  assert.match(STEPS[0], /with:\n {10}ref: \$\{\{ github\.event\.repository\.default_branch \}\}\n {10}persist-credentials: false$/, NEVER_PR_CODE)
})

test('the auto-merge workflow merges only a PR judged low risk, at the commit that was tested', () => {
  assert.match(STEPS[4], /^ {6}- if: fromJSON\(steps\.judge\.outputs\.verdict\)\.merge$/m)
  assert.match(STEPS[4], /SHA: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/)
})

test('the two-week check on main asks for enough runs to reach back two weeks', () => {
  const run = readFileSync(join(REPO, 'scripts/merge-risk/run.ts'), 'utf8')
  assert.match(run, /'--limit', '1000'/, 'main has about 20 runs a day, so 200 covered only 10 days and no PR could ever merge. 1000 is the most GitHub returns.')
})
