import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import { logger } from '../../core/log.ts'
import type { LogHub } from './hub.ts'
import { reportBook } from './reports.ts'
import { type WatcherWorld, watcherService } from './watchers.ts'

const dirs: string[] = []
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), 'watchers-'))
  dirs.push(d)
  return d
}
const hub = { open: () => ({ stream: { lines: [], status: null, problem: null }, close: () => {} }), details: async () => ({}) } as unknown as LogHub
const log = logger('logs')
const agent = (o: Partial<Agent>): Agent => ({ id: 's1', jobId: 'job-1', state: 'idle', stopped: false, ...o }) as Agent

function setup(dir = fresh(), o: Partial<WatcherWorld> = {}) {
  const at = { now: 1_000_000 }
  const calls: unknown[][] = []
  const state = { agents: [agent({})] as Agent[] | null }
  const w = watcherService({
    hub,
    reports: reportBook({ now: () => at.now, log, dir, note: () => 'n1', dropNote: id => void calls.push(['drop', id]) }),
    agents: () => state.agents,
    start: async () => ({ isOk: true, message: '', jobId: 'job-1' }),
    resume: async (x, prompt) => (calls.push(['resume', x.session || x.jobId, prompt]), ''),
    close: async a => void calls.push(['close', a.id]),
    command: id => `wait ${id}`,
    folder: () => '/code',
    limit: () => 10,
    timing: () => ({ gather: 0, hush: 1000, flood: 5 }),
    isNewLogin: false,
    resumesAfterRestart: () => true,
    claim: id => void calls.push(['claim', id]),
    now: () => at.now,
    random: () => 'abcde',
    log,
    dir,
    ...o,
  })
  return { w, at, calls, state, dir }
}
const ask = { prompt: 'Tell me if payments break', place: 'prod-eu/ns/api', until: null, lines: [] }

test('after a reboot it resumes in its own session, once, and is told to wait again', async () => {
  const a = setup()
  await a.w.start(ask)
  await a.w.step()
  a.w.close()
  const b = setup(a.dir, { isNewLogin: true })
  assert.deepEqual(b.calls, [['claim', 'job-1']])
  b.state.agents = [agent({ stopped: true })]
  b.at.now = a.at.now + 1000
  await b.w.step()
  await b.w.step()
  const resumes = b.calls.filter(c => c[0] === 'resume')
  assert.equal(resumes.length, 1)
  assert.equal(resumes[0]?.[1], 's1')
  assert.match(String(resumes[0]?.[2]), /The computer restarted\. .*: wait wabcde$/)
  b.w.close()
})

test('with Restart stopped agents off, a reboot stops it and says why', async () => {
  const a = setup()
  await a.w.start(ask)
  a.w.close()
  const b = setup(a.dir, { isNewLogin: true, resumesAfterRestart: () => false })
  assert.deepEqual(b.w.views().map(x => [x.state, x.say]), [['stopped', 'The computer restarted']])
  b.w.close()
})

test('a session Claude Code closed for being idle is resumed, three times an hour at most', async () => {
  const s = setup()
  await s.w.start(ask)
  s.at.now += 200_000
  s.state.agents = [agent({ stopped: true })]
  for (let i = 0; i < 12; i++) {
    await s.w.step()
    s.at.now += 30_000
  }
  assert.equal(s.calls.filter(c => c[0] === 'resume').length, 3)
  assert.deepEqual(s.w.views().map(x => [x.state, x.say]), [['failed', 'Its session kept ending']])
  s.w.close()
})

test('gone from Claude Code’s list is stopped; failed is failed; not listed yet is neither', async () => {
  for (const [agents, state] of [[[], 'stopped'], [[agent({ stopped: true, failed: true })], 'failed'], [null, 'running']] as const) {
    const s = setup()
    await s.w.start(ask)
    s.at.now += 200_000
    s.state.agents = agents as Agent[] | null
    await s.w.step()
    s.at.now += 30_000
    await s.w.step()
    assert.equal(s.w.views()[0]?.state, state)
    s.w.close()
  }
})

test('its end time stops it and closes its session', async () => {
  const s = setup()
  await s.w.start({ ...ask, until: s.at.now + 60_000 })
  await s.w.step()
  assert.equal(s.w.views()[0]?.state, 'running')
  s.at.now += 61_000
  await s.w.step()
  assert.deepEqual([s.w.views()[0]?.state, s.calls], ['stopped', [['close', 's1']]])
  s.w.close()
})

test('a start that fails leaves nothing behind', async () => {
  const s = setup(undefined, { start: async () => ({ isOk: false, message: 'Workspace not trusted' }) })
  const r = await s.w.start(ask)
  assert.deepEqual([r.result.message, s.w.views()], ['Workspace not trusted', []])
})

test('a broken file is kept beside the new one, never written over', () => {
  const dir = fresh()
  writeFileSync(join(dir, 'watchers.json'), '{ broken')
  setup(dir)
  assert.equal(readFileSync(join(dir, 'watchers.json.broken'), 'utf8'), '{ broken')
  assert.ok(readdirSync(dir).includes('watchers.json'))
})
