import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Agent } from '../agents/classify.ts'
import { Nudged, isPromptEmpty, nudge } from './nudge.ts'

const rule = '─'.repeat(60)
const screen = (typed: string) => `● ready\n\n${rule} my-agent ─\n❯\u00a0${typed}\n${rule}\n  ⏵⏵ auto mode on\n`
const agent = (o: Partial<Agent>) => ({ id: 's1', jobId: null, cwd: '/p/app', pane: null, ...o }) as Agent
const tab = agent({ pane: { pane: '%3' } as Agent['pane'] })

function world(shown = '', isMoving = true, isMade = true) {
  const calls: string[][] = []
  const tmux = (name: string) => async (...args: string[]) => {
    calls.push([name, ...args])
    const ok = isMade || !args.includes('new-session')
    return { ok, out: args[0] === 'capture-pane' ? shown : '', err: ok ? '' : 'no tmux here', exit: ok ? 0 : 1 }
  }
  return { calls, w: { tabs: tmux('tabs'), hidden: tmux('hidden'), claude: '/bin/claude', isMoving: () => isMoving, sentMs: 1 } }
}

test('only an empty prompt box counts as empty', () => {
  assert.equal(isPromptEmpty(screen('')), true)
  assert.equal(isPromptEmpty(screen('half a thought')), false)
  assert.equal(isPromptEmpty('❯ 1. Yes\n  2. No'), false)
  assert.equal(isPromptEmpty('~/projects ❯ '), false)
  assert.equal(isPromptEmpty(''), false)
})

test('a background agent gets the message through a hidden Claude Code client, which is closed after', async () => {
  const { w, calls } = world()
  assert.equal((await nudge(w, agent({ jobId: 'j1' }), 'go on')).how, Nudged.Sent)
  assert.deepEqual(calls[0]?.slice(-4), ['/bin/claude', '--resume', 's1', 'go on'], '--bg --resume on a running session starts a copy of it')
  assert.equal(calls.at(-1)?.[1], 'kill-session')
  assert.ok(calls.every(c => c[0] === 'hidden'))
})

test('a client that gets nowhere is closed too, and says what it showed', async () => {
  const stuck = world('Session not found', false)
  assert.deepEqual(await nudge(stuck.w, agent({ jobId: 'j1' }), 'go on'), { how: Nudged.Failed, err: 'Session not found' })
  assert.equal(stuck.calls.at(-1)?.[1], 'kill-session')
  assert.deepEqual(await nudge(world('', true, false).w, agent({ jobId: 'j1' }), 'go on'), { how: Nudged.Failed, err: 'no tmux here' })
})

test('a session in a tab is typed to only when its prompt box is empty', async () => {
  const empty = world(screen(''))
  assert.equal((await nudge(empty.w, tab, 'go on')).how, Nudged.Sent)
  assert.deepEqual(empty.calls.slice(1).map(c => c.slice(1)), [['send-keys', '-t', '%3', '-l', 'go on'], ['send-keys', '-t', '%3', 'Enter']])
  const draft = world(screen('half a thought'))
  assert.equal((await nudge(draft.w, tab, 'go on')).how, Nudged.Busy)
  assert.equal(draft.calls.length, 1)
})

test('a session in a terminal Dominus does not run has no way in', async () => {
  assert.equal((await nudge(world().w, agent({}), 'go on')).how, Nudged.NoWay)
})

test('an agent that isn’t Claude Code is never typed to, as its prompt box can’t be read yet', async () => {
  const { w, calls } = world(screen(''))
  assert.deepEqual(await nudge(w, agent({ coder: 'antigravity', pane: { pane: '%3' } as Agent['pane'] }), 'go on'), { how: Nudged.NoWay, err: '' })
  assert.deepEqual(calls, [])
})
