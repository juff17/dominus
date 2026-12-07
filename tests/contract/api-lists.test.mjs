// Contract: the lists the API's description repeats from the code. A button,
// a log source or a monitor scope added in one place and not the other would
// be refused by a client that trusts the description, or by dominusd.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

import { ACTIONS } from '../../backend/services/inbox/rows.ts'
import { SOURCES } from '../../backend/services/monitors/sources.ts'
import { REPO } from '../harness.mjs'

const spec = parse(readFileSync(join(REPO, 'docs/api/openapi.yaml'), 'utf8'))

test("the tray act route's buttons are the rows' buttons", () => {
  const body = spec.paths['/v1/tray/act'].post.requestBody.content['application/json'].schema
  assert.deepEqual([...body.properties.action.enum].sort(), [...ACTIONS].sort())
})

test("a log watcher's sources are the ones the code knows", () => {
  const item = spec.components.schemas.LogSources.properties.sources.items
  assert.deepEqual([...item.properties.id.enum].sort(), [...SOURCES].sort())
})
