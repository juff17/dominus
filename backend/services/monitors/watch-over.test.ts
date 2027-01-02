import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { type Agent, classify } from '../../agents/classify.ts'
import { addEntry, emptyTranscript } from '../../agents/transcript.ts'
import type { Closable } from '../../agents/control.ts'
import { type Result, bad, ok } from '../../core/result.ts'
import { IDLE_MS, POLLS_ON_MS, type WatchOverWorld, closeOverWatches, watchEnd } from './watch-over.ts'

const root = mkdtempSync(join(tmpdir(), 'watch-over-'))
after(() => rmSync(root, { recursive: true, force: true }))

const PR = 'https://github.com/u/app/pull/7'
const RUN = 'https://github.com/u/app/actions/runs/9'
const WATCH_PR = `/dominus:pr-babysit ${PR}`
const WATCH_RUN = `/dominus:pr-babysit ${RUN}`
const T0 = Date.parse('2026-12-29T10:00:00Z')

type Told = { prompts?: string[]; lines?: string[]; isRunning?: boolean; readAt?: number; now?: number }

function agent({ prompts = [WATCH_PR], lines = [], isRunning = false, readAt = 0, now = Math.max(readAt, T0 + 60_000) }: Told = {}): Agent {
  const t = emptyTranscript()
  const at = new Date(T0).toISOString()
  const say = (content: string) => addEntry(t, { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: `<task-notification>\n<task-id>t1</task-id>\n${content}\n</task-notification>` })
  for (const p of prompts) addEntry(t, { type: 'user', timestamp: at, message: { role: 'user', content: p } })
  addEntry(t, { type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'm1', name: 'Monitor', input: { command: `dominus-watch-pr ${prompts.at(-1)?.split(' ')[1]}`, description: 'watch' } }] } })
  addEntry(t, { type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'm1', content: 'Monitor started (task t1, expires in 8h)' }] } })
  for (const line of lines) say(`<summary>Monitor event: "watch"</summary>\n<event>${line}</event>`)
  if (!isRunning) say('<status>completed</status>\n<summary>Monitor "watch" stream ended</summary>')
  addEntry(t, { type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' } })
  return classify({ session: { sessionId: 'a', pid: 1, cwd: root, kind: 'bg', jobId: 'j', status: 'idle', startedAt: T0 - 1000, statusUpdatedAt: T0 }, t, reviewedAt: readAt, now })
}

const merged = (more: Told = {}) => agent({ lines: [`[merged] ${PR}`], ...more })

let n = 0
function closer(first: Agent, more: Partial<WatchOverWorld> = {}) {
  const closed: string[] = []
  const asked: string[] = []
  const at = { now: T0, agent: first }
  const w: WatchOverWorld = {
    agents: () => [at.agent],
    hasProposal: () => false,
    isWatched: () => false,
    targetEnd: async target => {
      asked.push(target)
      return null
    },
    closable: () => 'yes',
    close: async a => {
      closed.push(a.id)
      return ok('closed')
    },
    file: join(root, `${++n}.json`),
    now: () => at.now,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    ...more,
  }
  return { closed, asked, at, w, step: closeOverWatches(w) }
}

test('a watch is over once its PR ended or its pipeline finished', () => {
  for (const line of [`[merged] ${PR}`, `[closed] ${PR}`, '[done] the pipeline on main passed, so the watch ends']) assert.equal(watchEnd(agent({ lines: [line] })), 'fine', line)
  for (const result of ['passed', 'skipped', 'canceled']) assert.equal(watchEnd(agent({ prompts: [WATCH_RUN], lines: [`[pipeline] ${result} "ci" on main`] })), 'fine', result)
  assert.equal(watchEnd(agent({ prompts: [WATCH_RUN], lines: ['[superseded] a newer push replaced it'] })), 'fine')
  for (const line of ['[pipeline] failed "ci" on main', '[stopped] test failed']) assert.equal(watchEnd(agent({ prompts: [WATCH_RUN], lines: [line] })), 'failed', line)
  assert.equal(watchEnd(agent({ lines: ['[done] test failed on main, so the watch ends'] })), 'failed')
  assert.equal(watchEnd(agent({ lines: ['[pipeline] passed for 1234abcd'] })), null, 'a PR goes on after its pipeline')
  assert.equal(watchEnd(agent({ lines: ['[setup] no login'] })), null)
  assert.equal(watchEnd(merged({ isRunning: true })), null, 'it watches on after the merge')
})

test('a session that wrote code and was told to watch its PR later is never closed here', async () => {
  const author = merged({ prompts: ['Fix the login page', WATCH_PR] })
  assert.equal(author.prompt, WATCH_PR)
  const c = closer(author, { targetEnd: async () => 'fine' })
  c.at.now = T0 + 10 * IDLE_MS
  await c.step()
  assert.deepEqual(c.closed, [])
})

test('a monitor whose PR merged closes after five idle minutes, also when dominusd was down as it merged', async () => {
  const c = closer(merged())
  c.at.now = T0 + IDLE_MS - 1
  await c.step()
  assert.deepEqual(c.closed, [])
  c.at.now = T0 + 24 * 3600_000
  c.at.agent = merged({ now: c.at.now })
  assert.deepEqual(c.at.agent.monitors, [], 'its ended watch left the list')
  await c.step()
  assert.deepEqual(c.closed, ['a'])
  assert.deepEqual(c.asked, [], 'its transcript says how it ended')
})

test('a monitor stays while it is busy, open in a tab, or has a proposal', async () => {
  let isWaiting = true
  let can: Closable = 'busy'
  const c = closer(merged(), { hasProposal: () => isWaiting, closable: () => can })
  c.at.now = T0 + IDLE_MS
  await c.step()
  can = 'yes'
  await c.step()
  isWaiting = false
  c.at.agent = { ...merged(), pane: { pane: '%1' } as Agent['pane'] }
  await c.step()
  assert.deepEqual(c.closed, [])
  c.at.agent = merged()
  await c.step()
  assert.deepEqual(c.closed, ['a'])
})

test('a monitor whose pipeline failed stays until five minutes after the user opened it', async () => {
  const failed = (readAt = 0) => agent({ prompts: [WATCH_RUN], lines: ['[pipeline] failed "ci" on main'], readAt })
  const c = closer(failed())
  c.at.now = T0 + 10 * IDLE_MS
  await c.step()
  c.at.agent = failed(c.at.now)
  assert.equal(c.at.agent.state, 'idle')
  await c.step()
  c.at.now += IDLE_MS - 1
  await c.step()
  assert.deepEqual(c.closed, [])
  c.at.now += 1
  await c.step()
  assert.deepEqual(c.closed, ['a'])
})

test('a watch that broke off closes once its PR is over, asked about every ten minutes', async () => {
  let isOver = false
  const asked: string[] = []
  const c = closer(agent({ lines: ['[unwatched] stopped by the user'] }), {
    targetEnd: async target => {
      asked.push(target)
      return isOver ? 'fine' : null
    },
  })
  c.at.now = T0 + IDLE_MS
  await c.step()
  isOver = true
  await c.step()
  assert.deepEqual([asked, c.closed], [[PR], []])
  c.at.now += 2 * IDLE_MS
  await c.step()
  assert.deepEqual([asked, c.closed], [[PR, PR], ['a']])
})

test('a close that failed is tried again', async () => {
  const answers: Result[] = [bad('no server'), ok('closed')]
  let tries = 0
  const c = closer(merged(), { close: async () => answers[tries++] ?? ok('closed') })
  c.at.now = T0 + IDLE_MS
  await c.step()
  await c.step()
  assert.equal(tries, 1)
  c.at.now += 2 * IDLE_MS
  await c.step()
  await c.step()
  assert.equal(tries, 2)
})

test('a closed monitor the user reopens stays open, also after a restart of dominusd, until it watches again', async () => {
  const c = closer(merged())
  c.at.now = T0 + IDLE_MS
  await c.step()
  const again = closeOverWatches(c.w)
  c.at.now += 10 * IDLE_MS
  await again()
  assert.deepEqual(c.closed, ['a'])
  const cleared = { ...merged(), id: 'cleared', formerIds: ['a'] }
  c.at.agent = cleared
  await again()
  assert.deepEqual(c.closed, ['a'], 'also after a /clear')
  c.at.agent = agent({ isRunning: true, lines: ['[watch] on'] })
  await again()
  c.at.agent = merged()
  await again()
  assert.deepEqual(c.closed, ['a', 'a'])
})

const agy = (prompt: string, more: Partial<Agent> = {}): Agent => ({ ...classify({ session: { sessionId: 'a', pid: 1, cwd: root, kind: 'bg', jobId: 'j', status: 'idle', startedAt: T0, statusUpdatedAt: T0, coder: 'antigravity' }, t: emptyTranscript(), launched: prompt, now: T0 }), ...more })

test('an Antigravity monitor closes once the forge says its PR or pipeline is over', async () => {
  const closes = async (prompt: string, target: string) => {
    let end: 'fine' | null = null
    const asked: string[] = []
    const a = agy(prompt)
    assert.equal(a.monitor, true, 'it is shown as watching')
    const c = closer(a, {
      targetEnd: async x => {
        asked.push(x)
        return end
      },
    })
    c.at.now = T0 + IDLE_MS
    await c.step()
    assert.deepEqual([asked, c.closed], [[target], []], 'still open')
    end = 'fine'
    c.at.now += 2 * IDLE_MS
    await c.step()
    assert.deepEqual(c.closed, ['a'], target)
  }
  await Promise.all([closes(WATCH_PR, PR), closes(WATCH_RUN, RUN), closes('/dominus:pr-babysit github.com/u/app@main', 'github.com/u/app@main')])
})

test('an Antigravity monitor whose watcher follows main after the merge stays', async () => {
  const c = closer(agy(WATCH_PR), { isWatched: target => target === PR, targetEnd: async () => 'fine' })
  c.at.now = T0 + 10 * IDLE_MS
  await c.step()
  assert.deepEqual(c.closed, [])
})

test('an Antigravity monitor that polls on after its PR merged closes after half an hour', async () => {
  const c = closer(agy(WATCH_PR), { targetEnd: async () => 'fine' })
  const poll = async () => {
    c.at.agent = agy(WATCH_PR, { stateSince: c.at.now - 60_000 })
    await c.step()
  }
  c.at.now = T0 + IDLE_MS
  await poll()
  c.at.now += POLLS_ON_MS - 1
  await poll()
  assert.deepEqual(c.closed, [])
  c.at.now += 1
  await poll()
  assert.deepEqual(c.closed, ['a'])
})

test('an Antigravity monitor whose pipeline failed stays until the user opened it', async () => {
  const c = closer(agy(WATCH_RUN, { state: 'done' }), { targetEnd: async () => 'failed' })
  c.at.now = T0 + 10 * POLLS_ON_MS
  await c.step()
  assert.deepEqual(c.closed, [])
  c.at.agent = agy(WATCH_RUN, { state: 'idle' })
  await c.step()
  c.at.now += IDLE_MS
  await c.step()
  assert.deepEqual(c.closed, ['a'])
})

test('an Antigravity monitor whose failed pipeline runs again stays', async () => {
  let end: 'failed' | null = 'failed'
  const c = closer(agy(WATCH_RUN, { state: 'idle' }), { targetEnd: async () => end })
  c.at.now = T0 + IDLE_MS
  await c.step()
  end = null
  c.at.now += IDLE_MS
  await c.step()
  c.at.now += IDLE_MS
  await c.step()
  assert.deepEqual(c.closed, [])
})

test('a failure found after the user last looked waits five minutes, in time for the agent to say so', async () => {
  let end: 'failed' | null = null
  const c = closer(agy(WATCH_RUN, { state: 'idle' }), { targetEnd: async () => end })
  c.at.now = T0 + IDLE_MS
  await c.step()
  end = 'failed'
  c.at.now += 10 * IDLE_MS
  await c.step()
  c.at.now += IDLE_MS - 1
  await c.step()
  assert.deepEqual(c.closed, [])
  c.at.now += 1
  await c.step()
  assert.deepEqual(c.closed, ['a'])
})

test('with the clock set back an hour, a failed watch still closes five minutes after it was opened, and a close is still tried again', async () => {
  const LATER = T0 + 24 * 3600_000
  const c = closer(agent({ prompts: [WATCH_RUN], lines: ['[pipeline] failed "ci" on main'], readAt: LATER }))
  c.at.now = LATER
  await c.step()
  c.at.now -= 3_600_000
  await c.step()
  c.at.now += IDLE_MS
  await c.step()
  assert.deepEqual(c.closed, ['a'])
  const answers: Result[] = [bad('no server'), ok('closed')]
  let tries = 0
  const f = closer(merged(), { close: async () => answers[tries++] ?? ok('closed') })
  f.at.now = LATER
  await f.step()
  f.at.now -= 3_600_000
  await f.step()
  f.at.now += 2 * IDLE_MS
  await f.step()
  assert.equal(tries, 2)
})
