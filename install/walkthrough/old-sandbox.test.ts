import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { BWRAP_COPY, BWRAP_PROFILE, BWRAP_SETTINGS, hasOldSandbox } from './old-sandbox.ts'

const OURS = JSON.stringify({ sandbox: { bwrapPath: BWRAP_COPY } })

test('the old sandbox is found by any file it left, and never when its settings file holds more than ours did', t => {
  const found = (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), 'old-sandbox-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), body)
    }
    return hasOldSandbox(root)
  }
  assert.equal(found({}), false)
  assert.equal(found({ [BWRAP_SETTINGS]: OURS }), true)
  assert.equal(found({ [BWRAP_PROFILE]: 'profile' }), true)
  assert.equal(found({ [BWRAP_COPY]: 'x' }), true)
  assert.equal(found({ [BWRAP_SETTINGS]: JSON.stringify({ sandbox: { bwrapPath: BWRAP_COPY }, permissions: {} }), [BWRAP_COPY]: 'x' }), false, 'someone else’s settings still name the copy')
  assert.equal(found({ [BWRAP_SETTINGS]: 'not json', [BWRAP_COPY]: 'x' }), false)
})
