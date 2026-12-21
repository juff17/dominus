import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { REPO } from '../harness.mjs'

const FLOW = readFileSync(join(REPO, '.github/workflows/auto-merge.yml'), 'utf8')
const NEVER_PR_CODE = "auto-merge.yml runs on pull_request_target, which has a write token, so it must never check out or run the PR's code. Check out the default branch only, without keeping credentials, and read the PR through the API."

test('the auto-merge workflow checks out only the default branch, and keeps no credentials', () => {
  assert.match(FLOW, /^ {2}pull_request_target:/m)
  const checkouts = FLOW.split(/\n(?= {6}- )/).filter(step => /uses: actions\/checkout@/.test(step))
  assert.ok(checkouts.length > 0, NEVER_PR_CODE)
  for (const step of checkouts) {
    assert.match(step, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/, NEVER_PR_CODE)
    assert.match(step, /persist-credentials: false/, NEVER_PR_CODE)
  }
  assert.doesNotMatch(FLOW, /github\.event\.pull_request\.head\.(sha|ref)|github\.head_ref/, NEVER_PR_CODE)
})

test('the auto-merge workflow does nothing unless the repo turns it on', () => {
  assert.match(FLOW, /if: vars\.AUTO_MERGE == 'on'/, 'Auto-merge ships switched off. It runs only when the repo variable AUTO_MERGE is on.')
})
