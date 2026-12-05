import assert from 'node:assert/strict'
import type { ChildProcess, SpawnSyncReturns } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Agent } from '../../agents/classify.ts'
import type { Proposal } from '../../agents/proposals.ts'
import type { ApiReply } from '../../core/api.ts'
import { proposalApi } from '../../services/remote.test.ts'
import { start } from './state.ts'
import { type ApprovalsIo, approvalEffects } from './effects.ts'

process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'approvals-effects-')), 'settings.json')

const push: Proposal = { id: 'p1', kind: 'push', status: 'pending', worktree: '/gone', claude_session: 's1', commits: [{ sha: 'aaa1111' }] }

type Settle = Parameters<typeof proposalApi>[0]
const GONE: ApiReply = { status: 422, body: { type: 'git-failed', title: "fatal: cannot change to '/gone'" } }

function fake(over: Partial<ApprovalsIo> & { settle?: Settle; diff?: (q: URLSearchParams) => ApiReply } = {}) {
  const calls = { approval: [] as string[][], draws: 0, quits: 0, emptied: 0 }
  const { settle = (verb, id) => (calls.approval.push([verb, id]), { isOk: true, message: 'Rejected' }), diff = () => GONE, ...rest } = over
  const io: ApprovalsIo = {
    api: proposalApi(settle, diff),
    proposals: () => [],
    fetch: async () => {},
    agents: () => [],
    go: async () => ({ ok: true, message: '' }),
    spawn: (() => ({}) as ChildProcess) as unknown as ApprovalsIo['spawn'],
    draw: () => calls.draws++,
    quit: () => calls.quits++,
    emptied: () => calls.emptied++,
    outside: () => ({ status: 0 }) as SpawnSyncReturns<Buffer>,
    ...rest,
  }
  return { io, calls }
}

test('r asks dominusd to reject it, says what it said, and empties the panel once nothing is left', async () => {
  const s = start([push])
  const { io, calls } = fake()
  await approvalEffects(s, io).run({ do: 'reject', p: push })
  assert.deepEqual(calls.approval, [['reject', 'p1']])
  assert.deepEqual([s.busy, s.note], ['', { text: 'Rejected', tone: 'ok' }])
  assert.equal(s.list.length, 0)
  assert.deepEqual([calls.emptied, calls.quits], [1, 0])
})

test('a diff git can’t read keeps git’s own line', async () => {
  const s = start([push])
  await approvalEffects(s, fake().io).run({ do: 'diff', p: push, commit: '', title: 'all' })
  assert.deepEqual([s.diff?.files, s.diff?.error], [[], "fatal: cannot change to '/gone'"])
})

test('a diff opens on its first file’s text, and another file’s is asked for as it opens', async () => {
  const asked: string[] = []
  const files = [
    { path: 'a.ts', status: 'M', untracked: false, add: 1, del: 1, binary: false },
    { path: 'b.ts', status: 'M', untracked: false, add: 1, del: 1, binary: false },
  ]
  const text = (path: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old ${path}\n+new ${path}\n`
  const { io } = fake({
    diff: q => (asked.push(q.toString()), { status: 200, body: { files, diff: q.get('path') ? text(q.get('path') ?? '') : '', isCut: false } }),
  })
  const s = start([push])
  const fx = approvalEffects(s, io)
  await fx.run({ do: 'diff', p: push, commit: 'aaa1111', title: 'aaa1111' })
  assert.deepEqual(asked, ['commit=aaa1111', 'commit=aaa1111&path=a.ts'])
  assert.deepEqual([s.diff?.open, s.diff?.error], ['a.ts', ''])
  assert.ok(s.diff?.rows.some(r => r.text?.includes('new a.ts')))
  if (s.diff) s.diff.open = 'b.ts'
  await fx.run({ do: 'diffFile', file: files[1] })
  assert.equal(asked.at(-1), 'commit=aaa1111&path=b.ts')
  assert.ok(s.diff?.rows.some(r => r.text?.includes('new b.ts')))
})

test('g with the session gone says so and stays open; with it there, goes and closes Monitors', async () => {
  const s = start([push])
  const gone = fake()
  await approvalEffects(s, gone.io).run({ do: 'go', p: push })
  assert.match(s.note?.text ?? '', /gone/)
  assert.equal(gone.calls.quits, 0)
  const there = fake({ agents: () => [{ id: 's1', pane: null } as Agent] })
  await approvalEffects(s, there.io).run({ do: 'go', p: push })
  assert.equal(there.calls.quits, 1)
})

test('a proposal that came in while the last one settled keeps the panel open on it', async () => {
  const s = start([push])
  const { io, calls } = fake({ proposals: () => [{ ...push, id: 'p2' }] })
  await approvalEffects(s, io).run({ do: 'reject', p: push })
  assert.equal(calls.emptied, 0)
  assert.equal(s.list[0].id, 'p2')
})

test('a settle that failed because its proposal went still guards the one that replaced it', async () => {
  const s = start([push])
  const next: Proposal = { ...push, id: 'p2' }
  const { io } = fake({ proposals: () => [next], settle: () => ({ isOk: false, message: 'That approval is gone' }) })
  await approvalEffects(s, io).run({ do: 'approve', p: push, always: false })
  assert.equal(s.changed, true)
  const settled = start([push])
  await approvalEffects(settled, fake({ proposals: () => [next] }).io).run({ do: 'approve', p: push, always: false })
  assert.equal(settled.changed, false, 'one approved here goes quietly')
})

test('an approve carries the edited reply, always and the commits handed back', async () => {
  const seen: unknown[] = []
  const { io } = fake({ settle: (verb, id, body) => (seen.push([verb, id, body]), { isOk: true, message: 'Posted' }) })
  await approvalEffects(start([push]), io).run({ do: 'approve', p: push, always: true, body: 'Fixed', drop: ['bbb'] })
  assert.deepEqual(seen, [['approve', 'p1', { always: true, body: 'Fixed', drop: ['bbb'] }]])
})

test('a dominusd that won’t answer is shown, and the panel isn’t left busy', async () => {
  const s = start([push])
  const { io } = fake()
  io.api = { ...io.api, ensure: async () => false }
  await approvalEffects(s, io).run({ do: 'reject', p: push })
  assert.deepEqual([s.busy, s.note], ['', { text: "dominusd isn't answering", tone: 'bad' }])
})

test('a close key while it settles closes once it is done; a second closes at once', async () => {
  const s = start([push])
  let finish = (_: { isOk: boolean; message: string }) => {}
  let asked = () => {}
  const reached = new Promise<void>(r => {
    asked = r
  })
  const { io, calls } = fake({
    settle: () =>
      new Promise(resolve => {
        finish = resolve
        asked()
      }),
  })
  const fx = approvalEffects(s, io)
  const done = fx.run({ do: 'reject', p: push })
  fx.closeWhenDone()
  assert.equal(calls.quits, 0)
  assert.match(s.busy, /press again to close now/)
  await reached
  finish({ isOk: true, message: 'Rejected' })
  await done
  assert.equal(calls.quits, 1)
  const again = fake({ settle: () => new Promise(() => {}) })
  const fx2 = approvalEffects(start([push]), again.io)
  void fx2.run({ do: 'reject', p: push })
  fx2.closeWhenDone()
  fx2.closeWhenDone()
  assert.equal(again.calls.quits, 1)
})

test('the editor is $VISUAL before $EDITOR, run with its arguments, and its file is removed', async () => {
  const s = start([{ ...push, kind: 'reply', body: 'Hi' }])
  const seen: string[][] = []
  const { io } = fake({
    outside: (cmd, args) => {
      seen.push([cmd, ...args])
      return { status: 1 } as SpawnSyncReturns<Buffer>
    },
  })
  const env = { VISUAL: process.env.VISUAL, EDITOR: process.env.EDITOR }
  process.env.VISUAL = 'code --wait'
  process.env.EDITOR = 'vi'
  try {
    await approvalEffects(s, io).run({ do: 'editor', p: push, text: 'Hi' })
  } finally {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
  const [cmd, flag, script, , file] = seen[0]
  assert.deepEqual([cmd, flag, script], ['sh', '-c', 'code --wait "$1"'])
  assert.equal(existsSync(file), false)
  assert.match(s.note?.text ?? '', /exited with 1/)
})

test('an editor left alone posts nothing, though the body ended in a newline; one that changed it posts', async () => {
  const reply: Proposal = { ...push, kind: 'reply', body: 'Fixed in abc123.\n' }
  const s = start([reply])
  const { io, calls } = fake()
  await approvalEffects(s, io).run({ do: 'editor', p: reply, text: reply.body ?? '' })
  assert.deepEqual(calls.approval, [])
  assert.equal(s.edited, false)
  const { io: io2, calls: calls2 } = fake({
    outside: (_cmd, args) => {
      writeFileSync(args.at(-1) ?? '', 'Fixed in def456.\n')
      return { status: 0 } as SpawnSyncReturns<Buffer>
    },
  })
  const s2 = start([reply])
  await approvalEffects(s2, io2).run({ do: 'editor', p: reply, text: reply.body ?? '' })
  assert.equal(calls2.approval.length, 1, 'posted at once, as Settings say')
})
