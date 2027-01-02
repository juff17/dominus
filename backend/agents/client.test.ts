import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const TMP = mkdtempSync(join(tmpdir(), 'hub-client-'))
process.env.XDG_RUNTIME_DIR = TMP
process.env.XDG_STATE_HOME = join(TMP, 'state')
process.env.AGENT_HUB_LOG_DIR ??= join(TMP, 'logs')
after(() => rmSync(TMP, { recursive: true, force: true }))
const { dir } = await import('../core/contract.ts')
const { REVIEWED, STATE, STOPPED } = await import('../core/paths.ts')
const RUN = dir('run')
const { alivePid } = await import('../core/procfs.ts')
const { logger } = await import('../core/log.ts')
const { markReviewed, markStopped } = await import('./client.ts')
const { stoppedByUser } = await import('./watching/shared.ts')

test('the runtime folder is agent-hub under XDG_RUNTIME_DIR', () => {
  assert.equal(RUN, join(TMP, 'agent-hub'))
})

test('markReviewed and markStopped leave a file agentd reads, making their folders', () => {
  rmSync(RUN, { recursive: true, force: true })
  markReviewed('s1')
  markStopped('s1', 'b5sky', 'python3 watch_pr.py 7')
  assert.equal(REVIEWED, join(TMP, 'state', 'agent-hub', 'reviewed'))
  assert.equal(STOPPED, join(TMP, 'state', 'agent-hub', 'stopped'), 'what the user stopped stays stopped after a reboot')
  assert.ok(existsSync(join(REVIEWED, 's1')))
  assert.ok(existsSync(join(STOPPED, 's1.b5sky')))
  assert.equal(readFileSync(join(STATE, 'stop-requests', 's1.b5sky'), 'utf8'), 'python3 watch_pr.py 7')
  markReviewed('s1')
})

test('a stop request markStopped writes is found by the watcher it stopped, so that watcher doesn’t start again', () => {
  const was = process.env.CLAUDE_CODE_SESSION_ID
  process.env.CLAUDE_CODE_SESSION_ID = 's2'
  try {
    const why = 'stoppedByUser didn’t find the stop request markStopped wrote. Keep it named <session>.<task> and written whole in one step, or a watcher the user stopped starts again.'
    markStopped('s2', 'task9', 'node /x/bin/watch.ts https://github.com/o/r/pull/7')
    assert.equal(readFileSync(join(STATE, 'stop-requests', 's2.task9'), 'utf8'), 'node /x/bin/watch.ts https://github.com/o/r/pull/7', why)
    assert.equal(stoppedByUser(['watch.ts', 'https://github.com/o/r/pull/7'], logger('client')), true, why)
  } finally {
    if (was === undefined) delete process.env.CLAUDE_CODE_SESSION_ID
    else process.env.CLAUDE_CODE_SESSION_ID = was
  }
})

test('alivePid: this process yes, none or a gone pid no, another user\'s yes', () => {
  assert.equal(alivePid(process.pid), true)
  assert.equal(alivePid(0), false)
  assert.equal(alivePid(undefined), false)
  assert.equal(alivePid(2 ** 30), false)
  assert.equal(alivePid(1), true)
})
