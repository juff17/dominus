import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

import { REPO } from '../harness.mjs'

const { jobs } = parse(readFileSync(join(REPO, '.github/workflows/flakes.yml'), 'utf8'))
const WHY = 'flakes.yml has a token that writes issues, so it must never check out or run a PR’s code. Check out the default branch only, without keeping credentials.'

test('the flakes workflow checks out only the default branch, and keeps no credentials', () => {
  const checkouts = Object.values(jobs).flatMap(j => j.steps).filter(s => s.uses?.startsWith('actions/checkout@'))
  assert.ok(checkouts.length > 0, WHY)
  for (const { with: o } of checkouts) assert.deepEqual([o.ref, o['persist-credentials']], ['${{ github.event.repository.default_branch }}', false], WHY)
})
