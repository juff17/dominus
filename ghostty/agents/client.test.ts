// Safety: the runtime folder is a temp one, and nothing here starts dominusd.
//   node --test ghostty/agents/client.test.ts
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

// client.ts reads its runtime folder once, as it loads.
const TMP = mkdtempSync(join(tmpdir(), 'hub-client-'))
process.env.XDG_RUNTIME_DIR = TMP
after(() => rmSync(TMP, { recursive: true, force: true }))
const { RUN } = await import('../core/paths.ts')
const { alivePid } = await import('../core/procfs.ts')
const { markReviewed, markStopped, readState } = await import('./client.ts')

const writeState = (s: unknown) => writeFileSync(join(RUN, 'state.json'), JSON.stringify(s))

test('the runtime folder is agent-hub under XDG_RUNTIME_DIR', () => {
  assert.equal(RUN, join(TMP, 'agent-hub'))
})

test('readState is null until agentd has written a state it can read', () => {
  rmSync(RUN, { recursive: true, force: true })
  assert.equal(readState(), null)
  mkdirSync(RUN, { recursive: true })
  writeFileSync(join(RUN, 'state.json'), '{"at": 1, "agents": [')
  assert.equal(readState(), null)
  writeState({ at: 2, agents: [] })
  assert.deepEqual(readState(), { at: 2, agents: [] })
})

test('markReviewed and markStopped leave a file agentd reads, making their folders', () => {
  rmSync(RUN, { recursive: true, force: true })
  markReviewed('s1')
  markStopped('s1', 'b5sky', 'python3 watch_pr.py 7')
  assert.ok(existsSync(join(RUN, 'reviewed', 's1')))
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
