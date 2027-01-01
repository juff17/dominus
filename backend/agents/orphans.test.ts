import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Proposal } from './proposals.ts'

const root = mkdtempSync(join(tmpdir(), 'orphans-'))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.AGENT_HUB_SETTINGS = '/nonexistent/agent-hub/settings.json'
process.env.AGENT_HUB_LOG_DIR ??= join(root, 'logs')
const { ORPHAN_GRACE_MS, UNLISTED_KEEP_MS, orphanSweeper } = await import('./orphans.ts')

const T0 = Date.UTC(2026, 10, 14, 12, 0, 0)

function world() {
  const base = mkdtempSync(join(root, 'w-'))
  const dir = join(base, 'approvals')
  const sessionsDir = join(base, 'sessions')
  mkdirSync(dir)
  mkdirSync(sessionsDir)
  const script = join(base, 'approval.py')
  writeFileSync(script, '')
  const dismissed: string[] = []
  let refuse = false
  const sweeper = orphanSweeper({
    dir,
    sessionsDir,
    dismiss: async p => {
      dismissed.push(p.id)
      if (refuse) return { ok: false, message: 'It’s being approved right now' }
      rmSync(join(dir, `${p.id}.json`))
      return { ok: true, message: 'Dismissed' }
    },
  })
  const propose = (id: string, session: string, extra: Partial<Proposal> = {}) =>
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, kind: 'retry', status: 'pending', claude_session: session, script, ...extra }))
  const left = () => readdirSync(dir).sort()
  return { dir, sessionsDir, sweeper, propose, left, dismissed, refuse: (on: boolean) => (refuse = on) }
}

test("a proposal whose session ended is dropped once it's been gone a minute, through approval.py dismiss", async () => {
  const w = world()
  w.propose('p1', 'gone')
  w.propose('p2', 'alive')
  const live = new Set(['alive'])
  await w.sweeper.sweep(live, T0)
  await w.sweeper.sweep(live, T0 + ORPHAN_GRACE_MS - 1)
  assert.deepEqual(w.left(), ['p1.json', 'p2.json'], 'kept through the grace')
  await w.sweeper.sweep(live, T0 + ORPHAN_GRACE_MS + 10_000)
  assert.deepEqual(w.left(), ['p2.json'])
  assert.deepEqual(w.dismissed, ['p1'])
})

test('a failed proposal goes the same way', async () => {
  const w = world()
  w.propose('f1', 'gone', { status: 'failed' })
  await w.sweeper.sweep(new Set(), T0)
  await w.sweeper.sweep(new Set(), T0 + ORPHAN_GRACE_MS)
  assert.deepEqual(w.left(), [])
})

test('a session back within the grace keeps its proposal, and its clock starts over', async () => {
  const w = world()
  w.propose('p1', 's1')
  await w.sweeper.sweep(new Set(), T0)
  await w.sweeper.sweep(new Set(['s1']), T0 + 30_000)
  await w.sweeper.sweep(new Set(), T0 + ORPHAN_GRACE_MS)
  assert.deepEqual(w.left(), ['p1.json'])
  await w.sweeper.sweep(new Set(), T0 + ORPHAN_GRACE_MS + 30_000 + ORPHAN_GRACE_MS)
  assert.deepEqual(w.left(), [])
})

test('with the background jobs unlisted, a proposal counts as an orphan only after days of looking, however old it is', async () => {
  const w = world()
  w.propose('old', 'gone', { at: T0 - 2 * UNLISTED_KEEP_MS })
  w.propose('undated', 'gone')
  await w.sweeper.sweep(new Set(), T0, false)
  await w.sweeper.sweep(new Set(), T0 + ORPHAN_GRACE_MS, false)
  assert.deepEqual(w.left(), ['old.json', 'undated.json'], 'after a reboot a stopped job can still be restarted and hear them')
  await w.sweeper.sweep(new Set(), T0 + UNLISTED_KEEP_MS, false)
  w.propose('new', 'gone', { at: T0 + UNLISTED_KEEP_MS })
  await w.sweeper.sweep(new Set(), T0 + UNLISTED_KEEP_MS + ORPHAN_GRACE_MS, false)
  assert.deepEqual(w.left(), ['new.json', 'undated.json'])
})

test('one being approved right now is left, and tried again on the next sweep', async () => {
  const w = world()
  w.propose('p1', 'gone')
  await w.sweeper.sweep(new Set(), T0)
  w.refuse(true)
  await w.sweeper.sweep(new Set(), T0 + ORPHAN_GRACE_MS)
  assert.deepEqual(w.left(), ['p1.json'])
  w.refuse(false)
  await w.sweeper.sweep(new Set(), T0 + ORPHAN_GRACE_MS + 10_000)
  assert.deepEqual(w.left(), [])
  assert.deepEqual(w.dismissed, ['p1', 'p1'])
})

test("on its own the sweep removes the file and runs no approval.py; one being approved stays", async () => {
  const base = mkdtempSync(join(root, 'own-'))
  const dir = join(base, 'approvals')
  const sessionsDir = join(base, 'sessions')
  mkdirSync(dir)
  mkdirSync(sessionsDir)
  const script = join(base, 'approval.py')
  writeFileSync(script, `#!/bin/sh\ntouch ${join(base, 'ran')}\n`)
  const sweeper = orphanSweeper({ dir, sessionsDir })
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ id: 'p1', kind: 'retry', status: 'pending', claude_session: 'gone', script }))
  writeFileSync(join(dir, 'p2.json'), JSON.stringify({ id: 'p2', kind: 'push', status: 'pending', claude_session: 'gone', script, running: { pid: 1, at: T0 } }))
  writeFileSync(join(dir, 'p3.json'), JSON.stringify({ id: 'p3', kind: 'push', status: 'failed', claude_session: 'gone', script, tries: [{ outcome: 'failed', settledAt: T0 }] }))
  await sweeper.sweep(new Set(), T0)
  await sweeper.sweep(new Set(), T0 + ORPHAN_GRACE_MS)
  assert.deepEqual(readdirSync(dir).sort(), ['p2.json'])
  assert.deepEqual(readdirSync(`${dir}-settled`), ['p3.json'], 'one that failed is not in the history any more')
  assert.equal(existsSync(join(base, 'ran')), false)
})

test('a retry you approved that waits for its run, or failed when it ran, and the question about a closed session’s worktree, outlive the session', async () => {
  const w = world()
  w.propose('later', 'gone', { status: 'scheduled' })
  w.propose('tree', 'gone', { kind: 'worktree' })
  w.propose('late', 'gone', { status: 'failed', scheduled_by: 'user' })
  await w.sweeper.sweep(new Set(), T0)
  await w.sweeper.sweep(new Set(), T0 + 2 * ORPHAN_GRACE_MS)
  assert.deepEqual(w.left(), ['late.json', 'later.json', 'tree.json'])
})

test("a proposal with no session id, or while the sessions folder can't be read, is never dropped", async () => {
  const w = world()
  w.propose('p1', '')
  await w.sweeper.sweep(new Set(), T0)
  await w.sweeper.sweep(new Set(), T0 + 2 * ORPHAN_GRACE_MS)
  assert.deepEqual(w.left(), ['p1.json'])

  const v = world()
  v.propose('p2', 'gone')
  rmSync(v.sessionsDir, { recursive: true })
  await v.sweeper.sweep(new Set(), T0)
  await v.sweeper.sweep(new Set(), T0 + 2 * ORPHAN_GRACE_MS)
  assert.ok(existsSync(join(v.dir, 'p2.json')))
})

test('a sweep within ten seconds of the last does nothing', async () => {
  const w = world()
  w.propose('p1', 'gone')
  await w.sweeper.sweep(new Set(), T0)
  await w.sweeper.sweep(new Set(), T0 + ORPHAN_GRACE_MS - 5_000)
  await w.sweeper.sweep(new Set(), T0 + ORPHAN_GRACE_MS + 1_000)
  assert.deepEqual(w.left(), ['p1.json'])
  await w.sweeper.sweep(new Set(), T0 + ORPHAN_GRACE_MS + 5_000)
  assert.deepEqual(w.left(), [])
})

test('with the clock set back an hour, a gone session’s proposal is still dropped after its minute', async () => {
  const w = world()
  w.propose('p1', 'gone')
  await w.sweeper.sweep(new Set(), T0)
  await w.sweeper.sweep(new Set(), T0 - 3_600_000)
  await w.sweeper.sweep(new Set(), T0 - 3_600_000 + ORPHAN_GRACE_MS)
  assert.deepEqual(w.left(), [])
})
