import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, rmdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { here, joinPath, realpath } from '../lib/ts/pypath.ts'

const WHY = 'Join paths without collapsing `..`, because the guard resolves links afterwards and `link/..` is the parent of the link’s target. A removed working folder must resolve to /.'

function folder(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pypath-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('joinPath keeps .. as it is and lets an absolute part start over, like os.path.join', () => {
  assert.equal(joinPath('/a/link', '../api.token'), '/a/link/../api.token', WHY)
  assert.equal(joinPath('/a/link/', '..'), '/a/link/..', WHY)
  assert.equal(joinPath('', 'b'), 'b')
  assert.equal(joinPath('/a', '/b'), '/b')
})

test('realpath of link/.. lands in the folder of the link’s target, not beside the link', t => {
  const dir = folder(t)
  mkdirSync(join(dir, 'real', 'inner'), { recursive: true })
  mkdirSync(join(dir, 'links'))
  symlinkSync(join(dir, 'real', 'inner'), join(dir, 'links', 'link'))
  assert.equal(realpath(joinPath(join(dir, 'links', 'link'), '..')), join(dir, 'real'), WHY)
})

test('here() is / once the working folder is removed, so the guard still decides a command run from a deleted folder', t => {
  const dir = folder(t)
  const gone = join(dir, 'gone')
  mkdirSync(gone)
  const back = process.cwd()
  try {
    process.chdir(gone)
    rmdirSync(gone)
    assert.equal(here(), '/', WHY)
  } finally {
    process.chdir(back)
  }
})
