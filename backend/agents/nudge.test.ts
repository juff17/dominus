import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Agent } from './classify.ts'
import { createHost } from './coders/host.ts'
import { Nudged, isPromptEmpty, nudge, runCommand } from './nudge.ts'
import { plainScreen } from './screen.ts'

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
  return { calls, w: { tabs: tmux('tabs'), hidden: tmux('hidden'), claude: () => '/bin/claude', isMoving: () => isMoving, sentMs: 1 } }
}

test('only an empty prompt box counts as empty', () => {
  assert.equal(isPromptEmpty(screen('')), true)
  assert.equal(isPromptEmpty(screen('half a thought')), false)
  assert.equal(isPromptEmpty('❯ 1. Yes\n  2. No'), false)
  assert.equal(isPromptEmpty('~/projects ❯ '), false)
  assert.equal(isPromptEmpty(''), false)
  assert.equal(isPromptEmpty(`${screen('')}\n  ❯ 1. Yes\n    2. No`), false, 'a menu under the box takes the keys')
})

const SUGGESTED = '\u001b[2mTry "fix the tests"\u001b[0m'
const MINE = { plain: 'half a thought', 'before a suggestion': `half ${SUGGESTED}`, 'in gray that is not dim': '\u001b[38;5;246mhalf a thought\u001b[39m', 'on a second line': `${SUGGESTED}\n  half a thought` }

async function looking(typed: string) {
  const dir = mkdtempSync(join(tmpdir(), 'nudge-'))
  const calls: string[][] = []
  let box = typed
  let said = ''
  const tmux = async (...args: string[]) => {
    calls.push(args)
    if (args[0] === 'send-keys' && args.includes('-l')) box = args.at(-1) ?? ''
    if (args[0] === 'send-keys' && args.at(-1) === 'Enter') [box, said] = ['', 'Done']
    const shown = `${said}\n${screen(box)}`
    return { ok: true, out: args[0] !== 'capture-pane' ? '' : args.includes('-e') ? shown : plainScreen(shown), err: '', exit: 0 }
  }
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const host = createHost({ dir, tmux, log: quiet })
  const started = await host.start({ cwd: dir, coder: 'claude', program: 'claude', argv: ['claude', '--bg', 'hello'], name: 'hi' })
  assert.ok(started.ok)
  const w = { tabs: tmux, hidden: tmux, host, claude: () => '/bin/claude', isMoving: () => true, sentMs: 1, readyMs: 1 }
  const typedTexts = () => calls.filter(c => c[0] === 'send-keys' && c.includes('-l')).map(c => c.at(-1))
  return { w, typedTexts, hosted: agent({ jobId: started.job.id }), end: () => rmSync(dir, { recursive: true, force: true }) }
}

const REACHED = { 'a tab': () => tab, 'a hosted agent': (b: { hosted: Agent }) => b.hosted }
for (const [where, of] of Object.entries(REACHED)) {
  test(`${where} whose prompt box shows only Claude Code’s own suggestion gets the message and the command`, async t => {
    const [told, ran] = await Promise.all([looking(SUGGESTED), looking(SUGGESTED)])
    t.after(told.end)
    t.after(ran.end)
    assert.equal((await nudge(told.w, of(told), 'go on')).how, Nudged.Sent)
    assert.deepEqual(told.typedTexts(), ['go on'])
    assert.equal((await runCommand(ran.w, of(ran), '/mcp', isDone)).how, Nudged.Sent)
    assert.deepEqual(ran.typedTexts(), ['/mcp'])
  })

  test(`${where} is left alone when the user typed anything, also beside a suggestion or in a color that isn’t sure to be one`, async t => {
    await Promise.all(Object.entries(MINE).map(async ([how, typed]) => {
      const b = await looking(typed)
      t.after(b.end)
      assert.equal((await nudge(b.w, of(b), 'go on')).how, Nudged.Busy, how)
      assert.equal((await runCommand(b.w, of(b), '/mcp', isDone)).how, Nudged.Busy, how)
      assert.deepEqual(b.typedTexts(), [], how)
    }))
  })
}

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

function typing(o: { draft?: string; answer?: string } = {}) {
  const calls: string[][] = []
  let typed = o.draft ?? ''
  let said = ''
  const tmux = (name: string) => async (...args: string[]) => {
    calls.push([name, ...args])
    if (args[0] === 'send-keys' && args[3] === '-l') typed += args[4]
    if (args[0] === 'send-keys' && args[3] === 'Enter') {
      typed = ''
      said = o.answer ?? 'Done'
    }
    return { ok: true, out: args[0] === 'capture-pane' ? `${said}\n${screen(typed)}` : '', err: '', exit: 0 }
  }
  return { calls, w: { tabs: tmux('tabs'), hidden: tmux('hidden'), claude: () => '/bin/claude', sentMs: 1, readyMs: 1 } }
}
const isDone = (shown: string) => shown.includes('Done')

test('a command is typed into a background agent’s attached screen, because --resume refuses commands', async () => {
  const { w, calls } = typing()
  assert.equal((await runCommand(w, agent({ jobId: 'j1' }), '/mcp', isDone)).how, Nudged.Sent)
  assert.deepEqual(calls[0]?.slice(-3), ['/bin/claude', 'attach', 'j1'])
  assert.deepEqual(calls.filter(c => c[1] === 'send-keys').map(c => c.slice(4)), [['-l', '/mcp'], ['Enter']])
  assert.equal(calls.at(-1)?.[1], 'kill-session')
  assert.ok(calls.every(c => c[0] === 'hidden'))
})

test('a command never touches what the user is typing', async () => {
  for (const a of [agent({ jobId: 'j1' }), tab]) {
    const { w, calls } = typing({ draft: 'half a thought' })
    assert.equal((await runCommand(w, a, '/mcp', isDone)).how, Nudged.Busy)
    assert.ok(!calls.some(c => c[1] === 'send-keys'))
  }
})

test('an agent that isn’t Claude Code is never typed a command', async () => {
  const { w, calls } = typing()
  assert.equal((await runCommand(w, agent({ coder: 'antigravity', pane: { pane: '%3' } as Agent['pane'] }), '/mcp', isDone)).how, Nudged.NoWay)
  assert.deepEqual(calls, [])
})

test('a command that does not finish is a failure, and a session with no way in is said so', async () => {
  assert.equal((await runCommand(typing({ answer: 'Failed to reconnect' }).w, tab, '/mcp', isDone)).how, Nudged.Failed)
  assert.equal((await runCommand(typing().w, agent({}), '/mcp', isDone)).how, Nudged.NoWay)
})
