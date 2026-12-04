// Contract: the API's one description. docs/api/openapi.yaml is what the
// API tests check every response against; the spec keeps a copy beside it
// (.claude/docs/specs/desktop-app/), which must say the same, or a reader
// of the spec plans against routes that changed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { REPO } from '../harness.mjs'

test("the spec's copy of the API contract is the contract", () => {
  const live = readFileSync(join(REPO, 'docs/api/openapi.yaml'), 'utf8')
  const copy = readFileSync(join(REPO, '.claude/docs/specs/desktop-app/openapi.yaml'), 'utf8')
  assert.ok(live === copy, 'docs/api/openapi.yaml and .claude/docs/specs/desktop-app/openapi.yaml differ: copy the first over the second')
})
