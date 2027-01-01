import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import { logger } from '../../core/log.ts'
import type { LogHub } from './hub.ts'
import { reportBook } from './reports.ts'
import type { Listener } from './stream.ts'
import { type WatcherWorld, watcherService } from './watchers.ts'

const dirs: string[] = []
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), 'watchers-'))
  dirs.push(d)
  return d
}
let listeners: Listener[] = []
const hub = {
  open: (_p: unknown, l: Listener) => {
    listeners.push(l)
    return { stream: { lines: [], status: null, problem: null }, close: () => void (listeners = listeners.filter(x => x !== l)) }
  },
  details: async () => ({}),
} as unknown as LogHub
const log = logger('logs')
const agent = (o: Partial<Agent>): Agent => ({ id: 's1', jobId: 'job-1', state: 'idle', stopped: false, ...o }) as Agent

function setup(dir = fresh(), o: Partial<WatcherWorld> = {}) {
  const at = { now: 1_000_000 }
  const calls: unknown[][] = []
  const state = { agents: [agent({})] as Agent[] | null }
  const notes: string[] = []
  const w = watcherService({
    hub,
    reports: reportBook({ now: () => at.now, log, dir, note: () => 'n1', editNote: () => true, dropNote: id => void calls.push(['drop', id]) }),
    agents: () => state.agents,
    start: async () => ({ isOk: true, message: '', jobId: 'job-1' }),
    resume: async (x, prompt) => (calls.push(['resume', x.session || x.jobId, prompt]), { isOk: true, message: '', jobId: 'job-1' }),
    close: async a => (calls.push(['close', a.id]), { isOk: true, message: '' }),
    note: (_x, title, message) => `n${notes.push(`${title}: ${message}`)}`,
    dropNote: id => void calls.push(['dropNote', id]),
    dropHold: x => void calls.push(['dropHold', x.id]),
    isAntigravity: () => false,
    isHeld: () => true,
    isTrusted: () => false,
    command: id => `wait ${id}`,
    folder: () => '/code',
    limit: () => 10,
    timing: () => ({ gather: 0, hush: 1000, flood: 5 }),
    isNewLogin: false,
    isCut: () => false,
    resumesAfterRestart: () => true,
    claim: id => void calls.push(['claim', id]),
    now: () => at.now,
    random: () => 'abcde',
    log,
    dir,
    ...o,
  })
  return { w, at, calls, state, dir, notes }
}
const ask = { prompt: 'Tell me if payments break', place: 'prod-1/ns/api', until: null, lines: [] }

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

test('a resume cut short by dominusd stopping is taken up by the next one, which doesn’t call the watcher failed', async () => {
  const a = setup()
  await a.w.start(ask)
  await a.w.step()
  a.w.close()
  const b = setup(a.dir, { isNewLogin: true })
  assert.equal(b.w.isResuming(), true)
  b.w.close()
  const c = setup(a.dir)
  assert.equal(c.w.isResuming(), true)
  c.state.agents = [agent({ stopped: true, failed: true })]
  c.at.now = a.at.now + 200_000
  await c.w.step()
  c.at.now += 30_000
  await c.w.step()
  assert.deepEqual(c.calls.filter(x => x[0] === 'resume').map(x => x[1]), ['s1'])
  assert.deepEqual([c.w.views()[0]?.state, c.w.isResuming()], ['running', false])
  c.w.close()
  const d = setup(a.dir)
  assert.equal(d.w.isResuming(), false, 'resumed once, it isn’t resumed by every later start')
  d.w.close()
})

test('with the clock set back an hour, a watcher whose session is gone is still stopped', async () => {
  const s = setup()
  await s.w.start(ask)
  s.at.now += 4_000_000
  await s.w.step()
  s.state.agents = []
  await s.w.step()
  s.at.now -= 3_600_000
  await s.w.step()
  s.at.now += 30_000
  await s.w.step()
  assert.equal(s.w.views()[0]?.state, 'stopped')
  s.w.close()
})

test('a time of day told just before the computer shuts down is not told again the next morning', async () => {
  const a = setup()
  a.at.now = new Date(2026, 11, 1, 17, 56).getTime()
  const { watcher } = await a.w.start(ask)
  assert.ok(watcher)
  const x = await a.w.update(watcher, { wakeOn: [{ on: 'daily', at: '18:00' }] })
  const told: string[] = []
  a.w.take(x, events => void told.push(...events.map(e => e.text)), () => {})
  a.at.now += 4.5 * 60_000
  await a.w.step()
  await new Promise(r => setTimeout(r))
  a.w.close()
  const b = setup(a.dir)
  b.at.now = new Date(2026, 11, 2, 9, 0).getTime()
  const y = b.w.get('wabcde')
  assert.ok(y)
  b.w.take(y, events => void told.push(...events.map(e => e.text)), () => {})
  await b.w.step()
  await new Promise(r => setTimeout(r))
  assert.deepEqual(told, ['It is 18:00'])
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
  s.state.agents = [agent({})]
  await s.w.step()
  s.state.agents = [agent({ stopped: true })]
  for (let i = 0; i < 18; i++) {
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
    await s.w.step()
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

test('a broken file is kept beside the new one, never written over', async () => {
  const dir = fresh()
  writeFileSync(join(dir, 'watchers.json'), '{ broken')
  const s = setup(dir)
  await s.w.start(ask)
  const kept = readdirSync(dir).filter(f => f.startsWith('watchers.json.broken-'))
  assert.deepEqual(kept.map(f => readFileSync(join(dir, f), 'utf8')), ['{ broken'])
  assert.ok(readdirSync(dir).includes('watchers.json'))
})

test('an agent cut off by a lost connection is left to carry on, not started again or ended', async () => {
  let isCut = true
  const s = setup(fresh(), { isCut: () => isCut })
  await s.w.start({ prompt: 'watch checkout', place: '', until: null, lines: [] })
  for (const agents of [[agent({})], []]) {
    s.state.agents = agents
    for (let i = 0; i < 5; i++) {
      s.at.now += 100_000
      await s.w.step()
    }
  }
  assert.deepEqual(s.calls, [])
  assert.equal(s.w.views()[0]?.state, 'running')
  isCut = false
})

test('an agent that is not waiting is stopped, started again and told so, and never called quiet', async () => {
  const s = setup()
  const { watcher } = await s.w.start(ask)
  assert.ok(watcher)
  s.at.now += 100_000
  await s.w.step()
  assert.equal(s.w.views()[0]?.say, 'Not watching yet')
  const off = s.w.take(watcher, () => {}, () => {})
  for (let i = 0; i < 5; i++) {
    s.at.now += 60_000
    await s.w.step()
  }
  assert.deepEqual([s.w.views()[0]?.say, s.calls], ['All quiet', []])
  off()
  await s.w.step()
  s.at.now += 61_000
  await s.w.step()
  assert.deepEqual(s.calls.map(c => c.slice(0, 2)), [['close', 's1'], ['resume', 's1']], 'Close first: --resume on a running session starts a second copy of it')
  assert.match(String(s.calls[1]?.[2]), /without the waiting command running.*: wait wabcde$/)
  s.w.close()
})

test('a watcher that ends by itself leaves a note with the real reason; one the user stops does not', async () => {
  const s = setup(undefined, { resume: async () => ({ isOk: false, message: 'Not logged in' }) })
  await s.w.start(ask)
  s.at.now += 200_000
  await s.w.step()
  s.state.agents = [agent({ stopped: true })]
  for (let i = 0; i < 18; i++) {
    await s.w.step()
    s.at.now += 30_000
  }
  assert.equal(s.w.views()[0]?.say, 'Its session could not be resumed: Not logged in')
  assert.deepEqual([s.notes.length, /stopped watching: .*Not logged in/.test(s.notes[0] ?? '')], [1, true])
  const t = setup()
  await t.w.start(ask)
  t.w.closed('s1', 'job-1')
  assert.deepEqual([t.w.views()[0]?.state, t.notes], ['stopped', []])
})

test('a place it can’t read is told to the user after a while, and taken back when it can', async () => {
  const s = setup()
  await s.w.start(ask)
  await s.w.step()
  for (const l of listeners) l({ type: 'problem', problem: 'Log in to prod-1 again' })
  await s.w.step()
  assert.match(s.w.views()[0]?.say ?? '', /^Can’t read /)
  assert.deepEqual(s.notes, [])
  s.at.now += 181_000
  await s.w.step()
  await s.w.step()
  assert.equal(s.notes.length, 1)
  assert.match(s.notes[0] ?? '', /can’t read .*: Log in to prod-1 again/)
  for (const l of listeners) l({ type: 'problem', problem: null })
  await s.w.step()
  assert.deepEqual(s.calls.filter(c => c[0] === 'dropNote'), [['dropNote', 'n1']])
  s.w.close()
})

test('the note about a place it can’t read is not left again when its turn ends in the same check', async () => {
  const s = setup()
  const { watcher } = await s.w.start(ask)
  assert.ok(watcher)
  s.w.take(watcher, () => {}, () => {})
  for (const l of listeners) l({ type: 'problem', problem: 'Log in again' })
  await s.w.step()
  await s.w.update(watcher, { doing: 'Checking' })
  s.at.now += 181_000
  await s.w.step()
  await s.w.step()
  assert.deepEqual([s.w.views()[0]?.doing, s.notes.length], ['', 1])
  s.w.close()
})

test('a change made while another watcher is being resumed is kept', async () => {
  let n = 0
  let go = () => {}
  const resuming = Promise.withResolvers<void>()
  const s = setup(undefined, {
    random: () => `abcd${++n}`,
    start: async () => ({ isOk: true, message: '', jobId: `job-${n}` }),
    resume: () =>
      new Promise(r => {
        go = () => r({ isOk: true, message: '', jobId: 'job-1' })
        resuming.resolve()
      }),
  })
  await s.w.start(ask)
  const b = (await s.w.start({ ...ask, prompt: 'Second' })).watcher
  assert.ok(b)
  s.state.agents = [agent({}), agent({ id: 's2', jobId: 'job-2' })]
  s.at.now += 100_000
  const b1 = s.w.get(b.id)
  assert.ok(b1)
  s.w.take(b1, () => {}, () => {})
  s.state.agents = [agent({ stopped: true }), agent({ id: 's2', jobId: 'job-2' })]
  await s.w.step()
  s.at.now += 130_000
  const stepping = s.w.step()
  await resuming.promise
  await s.w.update(b1, { name: 'Payments' })
  go()
  await stepping
  assert.equal(s.w.get(b.id)?.name, 'Payments')
  s.w.close()
})

test('its end waits for an agent in the middle of a turn, and is not waited on again', async () => {
  const s = setup()
  const { watcher } = await s.w.start({ ...ask, until: s.at.now + 60_000 })
  assert.ok(watcher)
  const ended: string[] = []
  s.w.take(watcher, () => {}, why => ended.push(why))
  s.state.agents = [agent({ state: 'working' })]
  s.at.now += 61_000
  await s.w.step()
  assert.deepEqual([s.w.views()[0]?.state, ended, s.calls, s.w.isOver(watcher)], ['running', ['ended'], [], true])
  s.state.agents = [agent({})]
  await s.w.step()
  assert.deepEqual([s.w.views()[0]?.state, s.calls, s.notes], ['stopped', [['close', 's1']], []])
})

test('picked lines are kept only as far as they are shown', async () => {
  const s = setup()
  const l = { ref: 'L1', at: 1, place: 'p', pod: 'p', short: 'p', container: 'c', level: 'info' as const, text: 'x', kind: 'line' as const, head: null }
  const r = await s.w.start({ ...ask, lines: Array.from({ length: 2000 }, () => l) })
  assert.equal(r.watcher?.lines.length, 40)
  s.w.close()
})

test('a session that is slow to show after a resume is not resumed again', async () => {
  const s = setup()
  await s.w.start(ask)
  s.at.now += 200_000
  await s.w.step()
  s.state.agents = [agent({ stopped: true })]
  for (let i = 0; i < 5; i++) {
    await s.w.step()
    s.at.now += 21_000
  }
  assert.equal(s.calls.filter(c => c[0] === 'resume').length, 1)
  s.w.close()
})

test('its end comes even when its session can’t be closed', async () => {
  const s = setup(undefined, { close: async () => ({ isOk: false, message: 'it is asking something' }) })
  await s.w.start({ ...ask, until: s.at.now + 60_000 })
  s.state.agents = [agent({ state: 'needs' })]
  s.at.now += 61_000
  await s.w.step()
  assert.equal(s.w.views()[0]?.state, 'stopped')
})

test('a start that waits for the user to trust the repo makes the whole watcher when it runs', async () => {
  let isTrusted = false
  let trust = async () => ({ isOk: false, message: '' })
  const s = setup(undefined, {
    start: async (_x, _prompt, again) => {
      trust = again
      return isTrusted ? { isOk: true, message: '', jobId: 'job-1' } : { isOk: false, message: 'Trust it on the Board' }
    },
  })
  assert.equal((await s.w.start(ask)).watcher, null)
  assert.deepEqual(s.w.views(), [])
  isTrusted = true
  assert.equal((await trust()).isOk, true)
  assert.deepEqual(s.w.views().map(x => [x.state, x.jobId, x.prompt]), [['running', 'job-1', ask.prompt]])
  s.w.close()
})

test('a resume held until its folder is trusted waits for it, once, and runs through the same resume', async () => {
  let trusted = false
  let trust: () => Promise<{ isOk: boolean; message: string }> = async () => ({ isOk: false, message: '' })
  const s = setup(undefined, {
    resume: async (x, prompt, again) => {
      s.calls.push(['resume', x.session || x.jobId, prompt])
      trust = again
      return trusted ? { isOk: true, message: '', jobId: 'job-2' } : { isOk: false, message: 'Trust the folder on the Board', isHeld: true }
    },
  })
  await s.w.start(ask)
  s.at.now += 200_000
  await s.w.step()
  s.state.agents = [agent({ stopped: true })]
  for (let i = 0; i < 20; i++) {
    await s.w.step()
    s.at.now += 30_000
  }
  assert.deepEqual([s.calls.filter(c => c[0] === 'resume').length, s.w.views()[0]?.state, s.w.views()[0]?.say], [1, 'running', 'Waiting for you to trust its folder, on the Board'])
  trusted = true
  assert.equal((await trust()).isOk, true)
  assert.deepEqual([s.calls.filter(c => c[0] === 'resume').length, s.w.get(s.w.views()[0]?.id ?? '')?.jobId], [2, 'job-2'])
  s.w.close()
})

test('a held resume the check already ran is not run a second time when the Board gets to it', async () => {
  let isHeld = true
  let n = 0
  let trust: () => Promise<{ isOk: boolean; message: string }> = async () => ({ isOk: false, message: '' })
  const s = setup(undefined, {
    resume: async (_x, _prompt, again) => {
      if (++n > 1) return { isOk: true, message: '', jobId: 'job-2' }
      trust = again
      return { isOk: false, message: 'Trust it', isHeld: true }
    },
    isHeld: () => isHeld,
    isTrusted: () => true,
  })
  await s.w.start(ask)
  s.at.now += 200_000
  await s.w.step()
  s.state.agents = [agent({ stopped: true })]
  s.at.now += 30_000
  await s.w.step()
  s.at.now += 30_000
  await s.w.step()
  isHeld = false
  await s.w.step()
  assert.equal(n, 2)
  assert.deepEqual([await trust(), n], [{ isOk: true, message: '' }, 2])
  s.w.close()
})

test('a watcher that ends while it waits for trust takes its hold off the Board', async () => {
  const s = setup(undefined, { resume: async () => ({ isOk: false, message: 'Trust it', isHeld: true }) })
  await s.w.start(ask)
  s.at.now += 200_000
  await s.w.step()
  s.state.agents = [agent({ stopped: true })]
  s.at.now += 30_000
  await s.w.step()
  s.at.now += 30_000
  await s.w.step()
  s.w.closed('s1', 'job-1')
  assert.deepEqual(s.calls.filter(c => c[0] === 'dropHold').length, 1)
})

test('an idle session that can’t be stopped to start it again ends as failed, with a note, instead of trying for ever', async () => {
  const s = setup(undefined, { close: async () => ({ isOk: false, message: 'refused' }) })
  await s.w.start(ask)
  for (let i = 0; i < 400; i++) {
    s.at.now += 2000
    await s.w.step()
  }
  assert.deepEqual([s.w.views()[0]?.state, s.notes.length], ['failed', 1])
})

test('a session started or resumed for a watcher that ended meanwhile is closed when it shows', async () => {
  let go: (r: { isOk: boolean; message: string; jobId: string }) => void = () => {}
  const s = setup(undefined, { start: () => new Promise(r => (go = r)) })
  const starting = s.w.start(ask)
  s.at.now += 100_000
  await s.w.step()
  assert.equal(s.w.views()[0]?.state, 'failed')
  go({ isOk: true, message: '', jobId: 'job-9' })
  assert.equal((await starting).watcher, null)
  s.state.agents = [agent({ id: 's9', jobId: 'job-9' })]
  await s.w.step()
  assert.deepEqual(s.calls.filter(c => c[0] === 'close'), [['close', 's9']])
})

test('the note about a place it can’t read is the same one after a restart, and goes when it can read again', async () => {
  const a = setup()
  await a.w.start(ask)
  await a.w.step()
  for (const l of listeners) l({ type: 'problem', problem: 'Log in again' })
  await a.w.step()
  a.at.now += 181_000
  await a.w.step()
  assert.equal(a.notes.length, 1)
  a.w.close()
  const b = setup(a.dir)
  b.at.now = a.at.now + 1000
  await b.w.step()
  for (const l of listeners) l({ type: 'problem', problem: 'Log in again' })
  b.at.now += 200_000
  await b.w.step()
  assert.deepEqual(b.notes, [])
  for (const l of listeners) l({ type: 'problem', problem: null })
  await b.w.step()
  assert.deepEqual(b.calls.filter(c => c[0] === 'dropNote'), [['dropNote', 'n1']])
  b.w.close()
})

test('a watcher with nothing to read yet is not called quiet', async () => {
  const s = setup()
  const { watcher } = await s.w.start({ ...ask, place: '' })
  assert.ok(watcher)
  s.w.take(watcher, () => {}, () => {})
  s.at.now += 200_000
  await s.w.step()
  assert.deepEqual([s.w.views()[0]?.mood, s.w.views()[0]?.say], ['busy', 'Nothing to read yet'])
  s.w.close()
})

test('a watcher held for trust still ends at its end time, and takes its hold off the Board', async () => {
  const s = setup(undefined, { resume: async () => ({ isOk: false, message: 'Trust it', isHeld: true }) })
  await s.w.start({ ...ask, until: s.at.now + 400_000 })
  s.at.now += 200_000
  await s.w.step()
  s.state.agents = [agent({ stopped: true })]
  s.at.now += 30_000
  await s.w.step()
  s.at.now += 30_000
  await s.w.step()
  assert.deepEqual([s.w.views()[0]?.mood, s.w.views()[0]?.say], ['needs', 'Waiting for you to trust its folder, on the Board'])
  s.at.now += 200_000
  await s.w.step()
  assert.deepEqual([s.w.views()[0]?.state, s.calls.filter(c => c[0] === 'dropHold').length], ['stopped', 1])
})

test('a hold dismissed on the Board ends the watcher; a folder trusted some other way resumes it', async () => {
  for (const [isTrusted, state] of [[false, 'stopped'], [true, 'running']] as const) {
    let isHeld = true
    let n = 0
    const s = setup(undefined, { resume: async () => (++n === 1 ? { isOk: false, message: 'Trust it', isHeld: true } : { isOk: true, message: '', jobId: 'job-2' }), isHeld: () => isHeld, isTrusted: () => isTrusted })
    await s.w.start(ask)
    s.at.now += 200_000
    await s.w.step()
    s.state.agents = [agent({ stopped: true })]
    s.at.now += 30_000
    await s.w.step()
    s.at.now += 30_000
    await s.w.step()
    isHeld = false
    await s.w.step()
    assert.deepEqual([s.w.views()[0]?.state, n], [state, isTrusted ? 2 : 1])
    s.w.close()
  }
})

test('a left session that can’t be closed yet is given up after a while, not tried for ever', async () => {
  let closes = 0
  let go: (r: { isOk: boolean; message: string; jobId: string }) => void = () => {}
  const s = setup(undefined, { start: () => new Promise(r => (go = r)), close: async () => (closes++, { isOk: false, message: 'working' }) })
  const starting = s.w.start(ask)
  s.at.now += 100_000
  await s.w.step()
  go({ isOk: true, message: '', jobId: 'job-9' })
  await starting
  s.state.agents = [agent({ id: 's9', jobId: 'job-9', state: 'working' })]
  for (let i = 0; i < 300; i++) {
    s.at.now += 2000
    await s.w.step()
  }
  assert.ok(closes > 100 && closes < 160, `${closes} tries, one every 2 s for about 5 minutes`)
})

test('a saved place it can’t read is left out, and logged with the reason', async () => {
  const dir = fresh()
  await setup(dir).w.start(ask)
  const file = join(dir, 'watchers.json')
  writeFileSync(file, readFileSync(file, 'utf8').replace(/"reads":\s*\[[^\]]*\]/, '"reads":["prod-1/ns/api","prod-1"]'))
  const warned: unknown[][] = []
  const { w } = setup(dir, { log: { ...log, warn: (...said) => void warned.push(said) } })
  assert.deepEqual(w.views()[0]?.reads, ['prod-1/ns/api'])
  assert.deepEqual(warned, [['saved place unreadable', { id: 'wabcde', place: 'prod-1', err: 'It names no service to read' }]])
})

test('a watcher that ran in Antigravity is started anew in Claude Code with its whole request, and its old session closed', async () => {
  const a = setup()
  await a.w.start(ask)
  await a.w.step()
  a.w.close()
  const starts: string[] = []
  const b = setup(a.dir, { isNewLogin: true, start: async (_x, prompt) => (starts.push(prompt), { isOk: true, message: '', jobId: 'job-2' }) })
  b.state.agents = [agent({ stopped: true, failed: true, coder: 'antigravity' })]
  b.at.now = a.at.now + 1000
  await b.w.step()
  await b.w.step()
  assert.equal(starts.length, 1)
  assert.match(starts[0], /^Dominus log watcher wabcde\nThe user asks: Tell me if payments break\n[\s\S]*The waiting command: wait wabcde\n\nYou take over this watch.*prod-1\/ns\/api/)
  assert.deepEqual(b.calls.filter(c => c[0] !== 'claim'), [['close', 's1']])
  const [x] = b.w.views()
  assert.deepEqual([x.state, x.jobId, b.w.get('wabcde')?.session], ['running', 'job-2', ''])
  b.state.agents = [agent({ id: 's2', jobId: 'job-2' })]
  await b.w.step()
  assert.equal(b.w.get('wabcde')?.session, 's2')
  b.w.close()
})

test('a watcher from Antigravity that can’t start in Claude Code keeps its session and says why', async () => {
  const a = setup()
  await a.w.start(ask)
  await a.w.step()
  a.w.close()
  const b = setup(a.dir, { isNewLogin: true, isAntigravity: s => s === 's1', start: async () => ({ isOk: false, message: 'Claude Code isn’t installed' }) })
  b.state.agents = [agent({ stopped: true })]
  b.at.now = a.at.now + 1000
  await b.w.step()
  assert.deepEqual([b.calls.filter(c => c[0] !== 'claim'), b.w.get('wabcde')?.session], [[], 's1'])
  assert.match(b.w.get('wabcde')?.why ?? '', /isn’t installed/)
  b.w.close()
})

test('a watcher that started just before the clock was set back is stopped once its session is gone', async () => {
  const s = setup()
  s.at.now += 4_000_000
  await s.w.start(ask)
  await s.w.step()
  s.at.now -= 3_600_000
  s.state.agents = []
  await s.w.step()
  s.at.now += 30_000
  await s.w.step()
  assert.equal(s.w.views()[0]?.state, 'stopped')
  s.w.close()
})

test('a watcher resumed before and after the clock was set back gets its time to come up, both times', async () => {
  const a = setup()
  await a.w.start(ask)
  await a.w.step()
  a.w.close()
  const b = setup(a.dir, { isNewLogin: true })
  b.at.now += 8_000_000
  const resumes = () => b.calls.filter(c => c[0] === 'resume').length
  b.state.agents = [agent({ stopped: true })]
  await b.w.step()
  assert.equal(resumes(), 1)
  b.at.now -= 3_600_000
  await b.w.step()
  b.at.now += 30_000
  await b.w.step()
  assert.equal(resumes(), 2, 'it was gone for long enough')
  await b.w.step()
  b.at.now += 30_000
  await b.w.step()
  assert.equal(resumes(), 2)
  b.w.close()
})
