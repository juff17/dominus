// Safety: the runtime and state folders are temp ones, and nothing here starts dominusd.
//   node --test ghostty/agents/client.test.ts
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

// client.ts reads its runtime folder once, as it loads.
const TMP = mkdtempSync(join(tmpdir(), 'hub-client-'))
process.env.XDG_RUNTIME_DIR = TMP
process.env.XDG_STATE_HOME = join(TMP, 'state')
after(() => rmSync(TMP, { recursive: true, force: true }))
const { REVIEWED, RUN } = await import('../core/paths.ts')
const { alivePid } = await import('../core/procfs.ts')
const { markReviewed, markStopped } = await import('./client.ts')

test('the runtime folder is agent-hub under XDG_RUNTIME_DIR', () => {
  assert.equal(RUN, join(TMP, 'agent-hub'))
})

test('markReviewed and markStopped leave a file agentd reads, making their folders', () => {
  rmSync(RUN, { recursive: true, force: true })
  markReviewed('s1')
  markStopped('s1', 'b5sky', 'python3 watch_pr.py 7')
  // A review mark outlasts the login; a stop mark doesn't.
  assert.equal(REVIEWED, join(TMP, 'state', 'agent-hub', 'reviewed'))
  assert.ok(existsSync(join(REVIEWED, 's1')))
  assert.ok(existsSync(join(RUN, 'stopped', 's1.b5sky')))
  // The watcher the session re-arms reads the command it was stopped with.
  assert.equal(readFileSync(join(RUN, 'stop-requests', 's1.b5sky'), 'utf8'), 'python3 watch_pr.py 7')
  // Again is fine.
  markReviewed('s1')
})

test('alivePid: this process yes, none or a gone pid no, another user\'s yes', () => {
  assert.equal(alivePid(process.pid), true)
  assert.equal(alivePid(0), false)
  assert.equal(alivePid(undefined), false)
  assert.equal(alivePid(2 ** 30), false)
  // init answers EPERM to a signal from us: it runs, it just isn't ours.
  assert.equal(alivePid(1), true)
})
