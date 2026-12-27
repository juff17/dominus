import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { world } from './world.mjs'

let w

before(async () => {
  w = await world()
})
after(async () => {
  await w?.close()
})

async function until(what, isSo) {
  for (let i = 0; i < 300; i++) {
    if (isSo()) return
    await sleep(100)
  }
  throw new Error(`never: ${what}`)
}

const stopped = child => new Promise(r => (child.once('exit', r), child.kill('SIGTERM')))

test('a monitor that was running before a reboot is resumed in its own session after it, once', async () => {
  const run = join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub')
  const kept = join(w.box.env.XDG_STATE_HOME, 'agent-hub', 'monitors', 'running.json')
  w.box.settings({ 'hub.restartStopped': true })
  const first = await w.dominusd()
  await until('the running monitor is saved', () => existsSync(kept) && 's-mon' in JSON.parse(readFileSync(kept, 'utf8')).sessions)
  await stopped(first.child)

  rmSync(run, { recursive: true })
  rmSync(join(w.box.claude, 'sessions', 's-mon.json'))
  const transcript = join(w.box.claude, 'projects', join(w.root, 'projects', 'api').replace(/[^a-zA-Z0-9]/g, '-'), 's-mon.jsonl')
  const killed = '<task-notification>\n<task-id>t1</task-id>\n<status>killed</status>\n<summary>Monitor "PR #77 pipeline" stopped</summary>\n</task-notification>'
  assert.ok(existsSync(transcript))
  appendFileSync(transcript, `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), content: killed })}\n`)
  const jobs = JSON.parse(readFileSync(join(w.root, 'jobs.json'), 'utf8'))
  delete jobs.find(j => j.id === 'job-mon').pid
  writeFileSync(join(w.root, 'jobs.json'), JSON.stringify(jobs))

  await w.dominusd()
  const resumes = () => w.calls('claude-calls').filter(c => c.args[0] === '--resume')
  await until('the monitor is resumed', () => resumes().length > 0)
  await until('the resume is saved as done', () => JSON.parse(readFileSync(kept, 'utf8')).sessions['s-mon'].isWaiting === undefined)
  assert.equal(resumes().length, 1)
  const [, id, prompt] = resumes()[0].args
  assert.equal(id, 's-mon')
  assert.match(prompt, /PR #77 pipeline/)
  assert.ok(!w.calls('claude-calls').some(c => c.args[0] === 'respawn' && c.args[1] === 'job-mon'), 'the monitor was respawned with nothing to arm it')
})
