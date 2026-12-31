import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { until } from './ask.mjs'
import { world } from './world.mjs'

/** @type {Awaited<ReturnType<typeof world>>} */
let w

before(async () => {
  w = await world()
})
after(async () => {
  await w?.close()
})

test('a stop closes the API at once, also while a job is stuck, or the dominusd started next would find it answering and quit', async () => {
  const d = await w.dominusd()
  const tmux = join(w.root, 'bin', 'tmux')
  const asked = join(w.root, 'tmux-asked')
  const jobsLog = join(w.env.XDG_STATE_HOME, 'agent-hub', 'logs', 'jobs.log')
  const saysStuck = () => existsSync(jobsLog) && /jobs still running .*"read agents"/.test(readFileSync(jobsLog, 'utf8'))
  const exited = new Promise(resolve => d.child.once('exit', resolve))
  try {
    writeFileSync(tmux, `#!/bin/sh\ntrap '' TERM\n: >"${asked}"\nexec sleep 60\n`)
    chmodSync(tmux, 0o755)
    await until('reading the agents to hang', () => existsSync(asked))
    d.child.kill('SIGTERM')
    const answers = () => d.get('/v1/health').then(() => true, () => false)
    await until('the API to close', async () => !(await answers()))
    assert.equal(saysStuck(), false, 'the API answered until dominusd gave up on the stuck job')
  } finally {
    rmSync(tmux, { force: true })
  }
  await exited
  assert.equal(saysStuck(), true, 'no job was stuck, so this proved nothing')
})
