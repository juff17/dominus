import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { needs } from '../fixtures/shell/lib.mjs'
import { BIN, sandbox } from '../harness.mjs'

let box
before(() => {
  box = sandbox('attach')
})
after(() => box?.cleanup())

test('opening a hosted agent that isn’t running says so instead of closing at once', { skip: needs('tmux') }, () => {
  const jobs = join(box.root, 'jobs')
  mkdirSync(jobs, { recursive: true })
  writeFileSync(join(jobs, 'aa11bb22.json'), '{}')
  const env = { ...box.env, DOMINUS_JOBS_DIR: jobs, DOMINUS_JOBS_SOCKET: `attach-${process.pid}` }
  const r = spawnSync(join(BIN, 'dominus-attach'), ['aa11bb22'], { env, encoding: 'utf8', input: 'x', timeout: 20_000 })
  assert.equal(r.status, 1, r.stderr)
  assert.match(r.stdout, /isn’t running\. Restart it/)
})
