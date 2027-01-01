import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import type { LogLine } from '../../core/logline.ts'
import { logger } from '../../core/log.ts'
import { type Turn, chatService } from './chat.ts'
import type { LogHub } from './hub.ts'

const dirs: string[] = []
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))
const line = (ref: string): LogLine => ({ ref, at: 1000, place: 'local/p/api', pod: 'api', short: 'api', container: '', level: 'info', text: 'x', kind: 'line', head: null })
const hub = { find: (r: string) => line(r), streamOf: () => undefined, details: async () => Promise.reject(new Error('no')), reach: async () => null, codeOf: () => null } as unknown as LogHub

function setup(o: { agents?: () => Agent[] | null; hub?: LogHub } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'chat-'))
  dirs.push(dir)
  const at = { now: 100_000 }
  const calls: string[] = []
  const turns: Turn[] = []
  const state = { agents: [] as Agent[] | null }
  const c = chatService({
    hub: o.hub ?? hub,
    agents: o.agents ?? (() => state.agents),
    start: async env => (calls.push(`start ${env}`), { isOk: true, message: '', jobId: 'job-1' }),
    restart: async a => (calls.push(`restart ${a.jobId}`), { isOk: true, message: '', jobId: a.jobId ?? '' }),
    turnsOf: async () => turns,
    now: () => at.now,
    log: logger('logs'),
    dir,
  })
  return { c, at, calls, turns, state, dir }
}
const agent = (o: Partial<Agent> = {}): Agent => ({ id: 's1', jobId: 'job-1', state: 'idle', stopped: false, ...o }) as Agent

test('an answer to an earlier round does not answer the reply that came after it', () => {
  const s = setup()
  const { selection } = s.c.select(['L1'])
  const first = s.c.comment('prod', selection.id, 'why does this fail?')
  const second = s.c.reply(first.comment.id, 'and api-2?')
  assert.match(second.typed, /^\[comment c\d+\.2 /)
  s.c.answer(first.comment.id, 'The db is down.')
  assert.equal(s.c.commentOf(first.comment.id)?.state, 'waiting')
  s.c.answer(`${first.comment.id}.2`, 'api-2 too.')
  assert.equal(s.c.commentOf(first.comment.id)?.state, 'answered')
})

test('two comments sent as one prompt are each answered from the chat', () => {
  const s = setup()
  s.state.agents = [agent()]
  const { selection } = s.c.select(['L1'])
  const a = s.c.comment('prod', selection.id, 'one?')
  const b = s.c.comment('prod', selection.id, 'two?')
  s.turns.push({ role: 'user', text: `${a.typed}\n${b.typed}`, at: s.at.now }, { role: 'assistant', text: 'Both are the same timeout.', at: s.at.now + 1 })
  return s.c.open('prod').then(async () => {
    await s.c.settle()
    assert.deepEqual([s.c.commentOf(a.comment.id)?.state, s.c.commentOf(b.comment.id)?.state], ['answered', 'answered'])
  })
})

test('a stopped chat is restarted once, however often it is opened before the list catches up', async () => {
  const s = setup()
  s.state.agents = []
  await s.c.open('prod')
  s.state.agents = [agent({ stopped: true })]
  await s.c.open('prod')
  await s.c.open('prod')
  assert.deepEqual(s.calls, ['start prod', 'restart job-1'])
})

test('after a restart of dominusd it waits for the job list before starting a second session', async () => {
  const first = setup()
  first.state.agents = []
  await first.c.open('prod')
  let isListed = false
  const calls: string[] = []
  const again = chatService({
    hub,
    agents: () => (isListed ? [agent({ stopped: true })] : null),
    start: async () => (calls.push('start'), { isOk: true, message: '', jobId: 'job-2' }),
    restart: async a => (calls.push(`restart ${a.jobId}`), { isOk: true, message: '', jobId: a.jobId ?? '' }),
    turnsOf: async () => [],
    now: () => first.at.now + 1000,
    log: logger('logs'),
    dir: first.dir,
  })
  setTimeout(() => (isListed = true), 600)
  await again.open('prod')
  assert.deepEqual(calls, ['restart job-1'])
})

test('a view told too late to the hook is told again next time', async () => {
  const s = setup()
  s.c.setView('prod', [{ place: 'local/p/api', query: '', levels: null, time: { mode: 'live' } }])
  await s.c.context('prod', [], false, s.at.now - 5000)
  assert.doesNotMatch(await s.c.context('prod', [], false), /Same view as before/)
  assert.match(await s.c.context('prod', [], false), /Same view as before/)
})

const PANE = { place: 'local/p/api', query: '', levels: null, time: { mode: 'live' } } as const
function slowHub() {
  const never = new Promise<never>(() => {})
  const answer = { status: async (): Promise<unknown> => ({ status: { say: 'Running', version: '1.2', rollout: null, notReady: [], kind: 'service', following: null, code: null } }), reach: async (): Promise<number | null> => 50_000 }
  return { answer, never, hub: { ...hub, details: () => answer.status(), reach: () => answer.reach() } as unknown as LogHub }
}

test('a status read that runs out of time falls back to the one just read, so the view is still the same', async () => {
  const slow = slowHub()
  const s = setup({ hub: slow.hub })
  s.c.setView('prod', [PANE])
  assert.match(await s.c.context('prod', [], false), /\nStatus: Running, version 1\.2\nHistory: back to /)
  slow.answer.status = () => slow.never
  slow.answer.reach = () => slow.never
  assert.match(await s.c.context('prod', [], false), /Same view as before/)
  s.at.now += 61_000
  assert.doesNotMatch(await s.c.context('prod', [], true), /Status: |History: /, 'a status over a minute old is not shown as current')
})

test('a status read that fails is not hidden behind the last good one', async () => {
  const slow = slowHub()
  const s = setup({ hub: slow.hub })
  s.c.setView('prod', [PANE])
  await s.c.context('prod', [], false)
  slow.answer.status = async () => Promise.reject(new Error('gone'))
  assert.doesNotMatch(await s.c.context('prod', [], false), /Same view as before|Status: /)
})

test('an old view is forgotten', () => {
  const s = setup()
  s.c.setView('prod', [{ place: 'local/p/api', query: '', levels: null, time: { mode: 'live' } }])
  assert.deepEqual(s.c.placesOnScreen('prod'), ['local/p/api'])
  s.at.now += 13 * 3600_000
  assert.deepEqual(s.c.placesOnScreen('prod'), [])
})

test('a reply the chat answers in plain text is marked answered', async () => {
  const s = setup()
  s.state.agents = [agent()]
  await s.c.open('prod')
  const { selection } = s.c.select(['L1'])
  const first = s.c.comment('prod', selection.id, 'why?')
  s.c.answer(first.comment.id, 'The db.')
  s.at.now += 10_000
  const second = s.c.reply(first.comment.id, 'and api-2?')
  s.turns.push({ role: 'user', text: second.typed, at: s.at.now }, { role: 'assistant', text: 'api-2 too.', at: s.at.now + 1 })
  await s.c.settle()
  assert.equal(s.c.commentOf(first.comment.id)?.state, 'answered')
})

test('a stopped chat that ran in Antigravity is replaced by a new one, as it would come back without its hooks', async () => {
  const s = setup()
  await s.c.open('prod')
  s.state.agents = [agent({ stopped: true, coder: 'antigravity' })]
  s.at.now += 120_000
  await s.c.open('prod')
  assert.deepEqual(s.calls, ['start prod', 'start prod'])
})

test('a chat that was started or restarted just before the clock was set back is not taken for running', async () => {
  const s = setup()
  s.at.now += 8_000_000
  await s.c.open('prod')
  s.at.now -= 3_600_000
  await s.c.open('prod')
  s.state.agents = [agent({ stopped: true })]
  await s.c.open('prod')
  s.at.now -= 3_600_000
  await s.c.open('prod')
  assert.deepEqual(s.calls, ['start prod', 'start prod', 'restart job-1', 'restart job-1'])
})

test('a comment is answered from the chat also when the clock was set back in between', async () => {
  const s = setup()
  s.at.now = 10_000_000
  s.state.agents = [agent()]
  await s.c.open('prod')
  const { selection } = s.c.select(['L1'])
  const { comment, typed } = s.c.comment('prod', selection.id, 'why?')
  s.at.now -= 3_600_000
  s.turns.push({ role: 'user', at: s.at.now, text: typed }, { role: 'assistant', at: s.at.now, text: 'The db.' })
  s.at.now += 5000
  await s.c.settle()
  assert.equal(s.c.commentOf(comment.id)?.state, 'answered')
})
