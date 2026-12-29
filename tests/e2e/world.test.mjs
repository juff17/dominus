import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { run } from '../../backend/core/proc.ts'
import { latestUrl } from '../../backend/release/layout.ts'
import { changeJobs } from './jobs.mjs'
import { world } from './world.mjs'

const LATE_WORDS = `import { spawn } from 'node:child_process'
spawn('sh', ['-c', 'sleep 0.5; echo ENOSPC >&2'], { stdio: ['ignore', 'ignore', 'inherit'] }).unref()
process.exit(7)`

let w

before(async () => {
  w = await world()
})
after(async () => {
  await w?.close()
})

test('a dominusd that exits at start is reported with everything it said, however late it arrives', async () => {
  const early = ['--import', `data:text/javascript,${encodeURIComponent(LATE_WORDS)}`]
  await assert.rejects(w.dominusd({ nodeArgs: early }), /dominusd exited 7: ENOSPC/)
})

test('agents respawned at the same moment all start, and none is lost from the job list', async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `job-many-${i}`)
  changeJobs(w.root, jobs => jobs.push(...ids.map(id => ({ kind: 'background', id, sessionId: `s-${id}`, name: id, cwd: w.root, startedAt: 1 }))))
  const ran = await Promise.all(ids.map(id => run([join(w.bin, 'claude'), 'respawn', id], { env: w.env })))
  assert.deepEqual(ran.filter(r => !r.ok).map(r => r.err), [])
  const jobs = JSON.parse(readFileSync(join(w.root, 'jobs.json'), 'utf8'))
  assert.deepEqual(jobs.filter(j => j.pid === w.agentPid && ids.includes(j.id)).map(j => j.id), ids)
})

test('a test world never points at GitHub for the newest release, whose notice would cover the app', () => {
  assert.equal(new URL(latestUrl(w.env)).hostname, '127.0.0.1')
})
