import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

import { SOURCES } from '../../backend/services/monitors/sources.ts'
import { REPO } from '../harness.mjs'

const spec = parse(readFileSync(join(REPO, 'docs/api/openapi.yaml'), 'utf8'))

test("a log watcher's sources are the ones the code knows", () => {
  const item = spec.components.schemas.LogSources.properties.sources.items
  assert.deepEqual([...item.properties.id.enum].sort(), [...SOURCES].sort())
})
