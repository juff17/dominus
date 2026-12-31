import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Agent } from '../agents/classify.ts'
import type { RunResult } from '../core/proc.ts'
import type { Host } from '../agents/coders/host.ts'
import { MADE_WORKTREE } from '../core/prompts/shared.ts'
import { starter } from '../agents/start.ts'
import { type AgentWorld, agentServices } from './agents.ts'

process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'agents-settings-')), 'settings.json')

type Call = string[]
const quiet = { enabled: () => false, debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
const okRun = (out = ''): RunResult => ({ ok: true, out, err: '', exit: 0 })
const failRun = (err: string): RunResult => ({ ok: false, out: '', err, exit: 1 })

function world(agents: Agent[], answer: (call: Call) => RunResult | undefined = () => undefined, claudeDir = '/c', over: Partial<AgentWorld> = {}) {
  const calls: Call[] = []
  const record = (call: Call) => {
    calls.push(call)
    return answer(call) ?? okRun()
  }
  const w = {
    run: async (args: string[]) => record(['run', ...args]),
    tabs: async (...args: string[]) => record(['tabs', ...args]),
    start: () => assert.fail('nothing is started'),
    claude: '/bin/claude',
    claudeDir,
    agents: () => agents,
    now: () => 0,
    log: quiet,
    processes: () => [],
    kill: () => {},
    markStopped: () => {},
    ...over,
  } as unknown as AgentWorld
  return { svc: agentServices(w), calls }
}

const pane = { pane: '%4', session: 'ghostty-1', win: 1, window: '@5', tab: 2, pid: 1, looked: false }
const agent = (extra: Partial<Agent>): Agent => ({ id: 'fin', title: 'Run the suite', state: 'done', pane: null, jobId: null, monitors: [], ...extra }) as unknown as Agent

test('closing a tab closes it on the tab server, and its terminal with it', async () => {
  const a = agent({ pane })
  const { svc, calls } = world([a], c => (c[1] === 'list-windows' ? okRun('@5\tghostty-1\t2\t/p\n@6\tghostty-1\t2\t/p\n') : undefined))
  const r = await svc.close(a, 'tab 2')
  assert.equal(r.isOk, true, r.message)
  assert.deepEqual(calls.slice(1), [
    ['tabs', 'kill-window', '-t', '@5'],
    ['tabs', 'kill-session', '-t', '=term-tab4'],
  ])
})

test('a window’s last tab gets a fresh one in its folder first, so the window stays open', async () => {
  const a = agent({ pane })
  const { svc, calls } = world([a], c => (c[1] === 'list-windows' ? okRun('@5\tghostty-1\t1\t/home/u/repo\n') : undefined))
  await svc.close(a, 'tab 2')
  assert.deepEqual(calls.slice(1, 3), [
    ['tabs', 'new-window', '-d', '-t', '=ghostty-1:', '-c', '/home/u/repo'],
    ['tabs', 'kill-window', '-t', '@5'],
  ])
})

test('closing a background agent stops its job', async () => {
  const a = agent({ jobId: 'job3' })
  const { svc, calls } = world([a])
  const r = await svc.close(a, 'bg')
  assert.equal(r.message, 'Stopped Run the suite; claude attach job3 resumes it')
  assert.deepEqual(calls, [
    ['run', '/bin/claude', 'stop', 'job3'],
    ['tabs', 'kill-session', '-t', '=term-job3'],
  ])
})

test('a job that died mid-turn is removed with claude rm, as claude stop leaves it listed', async () => {
  const failed = agent({ jobId: 'job3', stopped: true, failed: true })
  const { svc, calls } = world([failed])
  const r = await svc.close(failed, 'bg')
  assert.deepEqual(calls, [
    ['run', '/bin/claude', 'rm', 'job3'],
    ['tabs', 'kill-session', '-t', '=term-job3'],
  ])
  assert.equal(r.message, 'Removed Run the suite; claude --resume still lists its conversation')
  const bad = world([failed], c => (c.includes('rm') ? failRun('has unpushed commits\n') : undefined))
  const no = await bad.svc.close(failed, 'bg')
  assert.deepEqual(bad.calls, [['run', '/bin/claude', 'rm', 'job3']])
  assert.equal(no.message, 'Couldn’t close Run the suite: has unpushed commits')
})

test('only a stopped agent is restarted, and one that fails says why', async () => {
  const stopped = agent({ jobId: 'job3', stopped: true })
  const { svc, calls } = world([stopped])
  assert.deepEqual([(await svc.restart(agent({ jobId: 'job3' }))).code, calls], ['not-stopped', []])
  assert.equal((await svc.restart(stopped)).message, 'Restarted Run the suite')
  assert.deepEqual(calls, [['run', '/bin/claude', 'respawn', 'job3']])
  const failed = await world([stopped], () => failRun('no such job')).svc.restart(stopped)
  assert.deepEqual([failed.isOk, failed.message], [false, 'Couldn’t restart Run the suite: no such job'])
})

test('restarting all takes only the agents asked for that are still stopped, and counts the failures', async () => {
  const all = ['a', 'b', 'c'].map(id => agent({ id, jobId: `job-${id}`, stopped: true }))
  const { svc, calls } = world([...all, agent({ id: 'd', jobId: 'job-d' })], c => (c.includes('job-b') ? failRun('no') : undefined))
  assert.deepEqual(svc.restartAllCheck().ids, ['a', 'b', 'c'])
  const r = await svc.restartAll(['a', 'b', 'd'])
  assert.deepEqual([r.isOk, r.message], [false, 'Restarted 1 of 2 stopped agents'])
  assert.deepEqual(calls.map(c => c.at(-1)), ['job-a', 'job-b'])
})

test('a working agent isn’t closed', async () => {
  const a = agent({ jobId: 'job3', state: 'working' })
  const { svc, calls } = world([a])
  const r = await svc.close(a, 'bg')
  assert.equal(r.isOk, false)
  assert.deepEqual(calls, [])
})

test('a working or waiting agent is stopped when the user asks for it', async () => {
  for (const state of ['working', 'needs'] as const) {
    const a = agent({ jobId: 'job3', state })
    const { svc, calls } = world([a])
    const r = await svc.close(a, 'bg', { whileBusy: true })
    assert.equal(r.isOk, true, state)
    assert.deepEqual(calls[0], ['run', '/bin/claude', 'stop', 'job3'], state)
  }
})

test('a second answer while the first is still checking the screen sends no key, so it can’t land on the next dialog', async () => {
  const claudeDir = mkdtempSync(join(tmpdir(), 'answer-'))
  mkdirSync(join(claudeDir, 'sessions'))
  writeFileSync(join(claudeDir, 'sessions', '41.json'), JSON.stringify({ status: 'waiting' }))
  const screen = '────────────────\n Bash command\n   ls -la\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n'
  const asking = agent({ id: 'ask', state: 'needs', need: 'permission', pane, pid: 41, cmd: 'Allow Bash(ls -la)?' })
  const { svc, calls } = world([asking], call => (call.includes('capture-pane') ? okRun(screen) : undefined), claudeDir)
  await Promise.all([svc.answer(asking, true), svc.answer(asking, true)])
  assert.equal(calls.filter(c => c.includes('send-keys')).length, 1, 'Refuse a second key press while the first is still checking the screen. It could land on the next dialog and approve a call the user never saw.')
})

type Started = Parameters<Host['start']>[0]
function hosted(agents: Agent[] = []) {
  const started: Started[] = []
  const host = {
    has: () => true,
    stop: async () => okRun(),
    remove: async () => okRun(),
    start: async (spec: Started) => (started.push(spec), { ok: true, job: { id: 'job9' } }),
  } as unknown as Host
  return { ...world(agents, () => undefined, '/c', { host, start: starter({ spawn: () => assert.fail('it runs in the host'), claude: '/bin/claude', host, log: quiet }), fetchFirst: () => false }), started }
}

test('closing an Antigravity agent names the command that opens it again', async () => {
  const a = agent({ jobId: 'job3', coder: 'antigravity' })
  assert.equal((await hosted([a]).svc.close(a, 'bg')).message, 'Stopped Run the suite; agy --conversation fin resumes it')
  const failed = agent({ jobId: 'job3', coder: 'antigravity', stopped: true, failed: true })
  assert.equal((await hosted([failed]).svc.close(failed, 'bg')).message, 'Removed Run the suite; agy --conversation fin still opens its conversation')
})

test('an Antigravity agent starts in a worktree made for it, and one that can’t run read-only is refused before any is made', async () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'agents-repo-')))
  mkdirSync(join(repo, '.git'))
  const spec = { kind: 'task', cwd: repo, prompt: 'Fix the export', worktree: true, coder: 'antigravity' } as const
  const made = hosted()
  assert.equal((await made.svc.start(spec)).isOk, true)
  const path = join(repo, '.claude', 'worktrees', 'fix-the-export')
  assert.deepEqual([made.calls.some(c => c.includes('worktree') && c.includes(path)), made.started[0]?.cwd], [true, path])
  assert.ok(made.started[0]?.argv.some(x => x.includes(MADE_WORKTREE)))
  const refused = hosted()
  const r = await refused.svc.start({ ...spec, readOnly: true })
  assert.deepEqual([r.isOk, refused.calls, refused.started], [false, [], []])
  assert.match(r.message, /read-only/)
})
