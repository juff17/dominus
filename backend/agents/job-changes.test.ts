import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, after, test } from 'node:test'
import { writeAtomic } from '../core/json.ts'
import type { Agent } from './classify.ts'
import type { Job } from './stopped.ts'

const BASE = Date.UTC(2026, 10, 10, 12, 0, 0)
const HOUR = 3_600_000

type Listed = { id: string; sessionId: string; state: string; pid?: number; name?: string; startedAt?: number }

const settingsDir = mkdtempSync(join(tmpdir(), 'job-changes-settings-'))
after(() => rmSync(settingsDir, { recursive: true, force: true }))
const settings = join(settingsDir, 'settings.json')
writeFileSync(settings, '{"hub.restartStopped":false}')
process.env.AGENT_HUB_SETTINGS = settings
const { createAgentd } = await import('./tick.ts')

function claudeJobs(t: TestContext, { first }: { first: Listed[] }) {
  const root = mkdtempSync(join(tmpdir(), 'job-changes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const claude = join(root, 'claude')
  const folder = join(claude, 'jobs')
  mkdirSync(join(claude, 'sessions'), { recursive: true })
  mkdirSync(folder)
  const jobs = new Map<string, Listed>()
  const list = { asked: 0, isBroken: false, whileListing: () => {} }
  let clock = BASE
  let recorded: Job[] = []
  const file = (id: string) => join(folder, id, 'state.json')
  const write = (j: Listed) => {
    mkdirSync(join(folder, j.id), { recursive: true })
    writeAtomic(file(j.id), JSON.stringify({ state: j.state, sessionId: j.sessionId, name: j.name, cwd: '/p/api', detail: String(clock) }))
  }
  const d = createAgentd({
    listJobs: async () => {
      list.asked++
      if (list.isBroken) return null
      const said = JSON.stringify([...jobs.values()].map(j => ({ kind: 'background', cwd: '/p/api', startedAt: BASE - HOUR, ...j })))
      const during = list.whileListing
      list.whileListing = () => {}
      during()
      return said
    },
    isClaudeHere: () => true,
    restart: async () => ({ ok: true, err: '' }),
    runner: async () => ({ ok: true, out: '', err: '', exit: 0 }),
    now: () => clock,
    claudeDir: claude,
    jobsDir: join(root, 'hosted'),
    run: root,
    state: root,
    approvals: join(root, 'approvals'),
    tabsSocket: 'tabs-sock',
    scanProcs: () => [],
    onJobs: all => (recorded = all),
  })
  const step = async (): Promise<Agent[]> => {
    clock += 1000
    const agents = await d.tick()
    await d.jobsListed()
    return agents
  }
  const w = {
    root,
    folder,
    file,
    list,
    jobs,
    write,
    job: (j: Listed) => {
      jobs.set(j.id, j)
      write(j)
    },
    remove: (id: string) => {
      jobs.delete(id)
      rmSync(join(folder, id), { recursive: true })
    },
    loseFolder: (id: string) => rmSync(join(folder, id), { recursive: true }),
    live: (id: string, jobId: string) => writeFileSync(join(claude, 'sessions', `${id}.json`), JSON.stringify({ sessionId: id, pid: process.pid, cwd: '/p/api', kind: 'bg', jobId, status: 'busy', startedAt: BASE - HOUR })),
    ended: (id: string) => rmSync(join(claude, 'sessions', `${id}.json`)),
    pass: async (seconds: number) => {
      for (let i = 0; i < seconds; i++) {
        // ast-grep-ignore: await-in-loop
        await step()
      }
    },
    askedIn: async (seconds: number) => {
      const before = list.asked
      await w.pass(seconds)
      return list.asked - before
    },
    secondsUntil: async (isSo: (agents: Agent[]) => boolean) => {
      for (let n = 1; n <= 60; n++) {
        // ast-grep-ignore: await-in-loop
        if (isSo(await step())) return n
      }
      return Number.POSITIVE_INFINITY
    },
    recorded: (id: string) => recorded.find(j => j.id === id),
  }
  for (const j of first) w.job(j)
  return w
}

const WAITING: Listed = { id: 'j1', sessionId: 's1', state: 'blocked' }
const DONE: Listed = { id: 'j2', sessionId: 's2', state: 'done' }
const isStopped = (id: string, is = true) => (agents: Agent[]) => agents.some(a => a.id === id && a.stopped) === is
const isShownIn = (seconds: number, most: number, what: string) => assert.ok(seconds <= most, `${what} took ${seconds} seconds to show`)

test('with nothing starting, stopping or changing, claude is asked for its jobs at most twice a minute', async t => {
  const w = claudeJobs(t, { first: [WAITING, DONE, { id: 'j3', sessionId: 's3', state: 'working', pid: process.pid }] })
  w.live('s3', 'j3')
  await w.pass(5)
  assert.ok(w.list.asked >= 1)
  const asked = await w.askedIn(120)
  assert.ok(asked >= 3 && asked <= 4, `asked ${asked} times in two minutes`)
})

test('a job that is stopped, fails, starts, is renamed or is removed outside Dominus shows within four seconds, which leaves a second for a slow tick', async t => {
  const w = claudeJobs(t, { first: [WAITING, DONE] })
  await w.pass(7)
  for (let wait = 0; wait < 8; wait++) {
    // ast-grep-ignore: await-in-loop
    await w.pass(wait)
    assert.equal(w.recorded('j1')?.state, 'blocked')
    w.job({ ...WAITING, state: 'stopped' })
    // ast-grep-ignore: await-in-loop
    isShownIn(await w.secondsUntil(isStopped('s1', false)), 4, `a stop after ${wait} quiet seconds`)
    assert.equal(w.recorded('j1')?.state, 'stopped')
    w.job(WAITING)
    // ast-grep-ignore: await-in-loop
    isShownIn(await w.secondsUntil(isStopped('s1')), 4, 'a job that is back')
  }
  w.job({ ...DONE, state: 'failed' })
  isShownIn(await w.secondsUntil(agents => agents.some(a => a.id === 's2' && a.failed)), 4, 'a failure')
  await w.pass(7)
  w.job({ id: 'j4', sessionId: 's4', state: 'blocked', name: 'nightly' })
  isShownIn(await w.secondsUntil(isStopped('s4')), 4, 'a new job')
  await w.pass(7)
  w.job({ id: 'j4', sessionId: 's4', state: 'blocked', name: 'weekly' })
  isShownIn(await w.secondsUntil(() => w.recorded('j4')?.name === 'weekly'), 4, 'a new name')
  await w.pass(7)
  w.remove('j4')
  isShownIn(await w.secondsUntil(isStopped('s4', false)), 4, 'a removal')
})

test('an agent that ends shows as stopped within five seconds, though its job file stays as it was', async t => {
  const w = claudeJobs(t, { first: [{ ...WAITING, pid: process.pid }] })
  w.live('s1', 'j1')
  await w.pass(7)
  w.ended('s1')
  w.jobs.set('j1', WAITING)
  isShownIn(await w.secondsUntil(isStopped('s1')), 5, 'an end')
})

test('while claude still counts an ended agent as running, it is asked again soon', async t => {
  const w = claudeJobs(t, { first: [{ ...WAITING, pid: process.pid }] })
  w.live('s1', 'j1')
  await w.pass(7)
  w.ended('s1')
  await w.pass(4)
  w.jobs.set('j1', WAITING)
  isShownIn(await w.secondsUntil(isStopped('s1')), 6, 'an end claude noticed late')
})

test('a working agent whose own turns change its file has claude asked no more than every five seconds, and new words alone not at all', async t => {
  const w = claudeJobs(t, { first: [{ ...WAITING, state: 'working', pid: process.pid }] })
  w.live('s1', 'j1')
  await w.pass(7)
  let asked = w.list.asked
  for (let i = 0; i < 60; i++) {
    w.job({ ...WAITING, state: i % 2 ? 'working' : 'done', pid: process.pid })
    // ast-grep-ignore: await-in-loop
    await w.pass(1)
  }
  assert.ok(w.list.asked - asked >= 8 && w.list.asked - asked <= 12, `asked ${w.list.asked - asked} times in a minute of turns`)
  await w.pass(7)
  asked = w.list.asked
  for (let i = 0; i < 60; i++) {
    w.job({ ...WAITING, state: 'working', pid: process.pid })
    // ast-grep-ignore: await-in-loop
    await w.pass(1)
  }
  assert.ok(w.list.asked - asked <= 2, `asked ${w.list.asked - asked} times in a minute of words`)
})

test('a change that lands while claude is listing is listed again, even one that puts the file back', async t => {
  const w = claudeJobs(t, { first: [WAITING] })
  await w.pass(7)
  w.list.whileListing = () => w.job({ id: 'j5', sessionId: 's5', state: 'blocked' })
  w.job({ ...WAITING, name: 'renamed' })
  isShownIn(await w.secondsUntil(isStopped('s5')), 8, 'a change during a listing')
  await w.pass(7)
  w.job({ id: 'j6', sessionId: 's6', state: 'blocked' })
  w.jobs.set('j1', { ...WAITING, state: 'stopped' })
  w.list.whileListing = () => w.jobs.set('j1', WAITING)
  await w.secondsUntil(isStopped('s1', false))
  isShownIn(await w.secondsUntil(isStopped('s1')), 6, 'a file that went back')
})

test('a listing that fails keeps the last list, and is tried again five seconds later, not in a tight loop', async t => {
  const w = claudeJobs(t, { first: [WAITING] })
  await w.pass(7)
  w.list.isBroken = true
  w.job({ id: 'j6', sessionId: 's6', state: 'blocked' })
  const asked = await w.askedIn(60)
  assert.ok(asked >= 9 && asked <= 13, `asked ${asked} times in a minute of failures`)
  assert.equal(w.recorded('j1')?.state, 'blocked')
  w.list.isBroken = false
  isShownIn(await w.secondsUntil(isStopped('s6')), 7, 'the first list that works')
})

test('where the job files can’t be watched, a stopped job still shows within five seconds', async t => {
  const w = claudeJobs(t, { first: [WAITING] })
  await w.pass(7)
  await t.test('a job with no file', async () => {
    w.jobs.set('j7', { id: 'j7', sessionId: 's7', state: 'blocked' })
    await w.pass(40)
    w.jobs.set('j7', { id: 'j7', sessionId: 's7', state: 'stopped' })
    isShownIn(await w.secondsUntil(isStopped('s7', false)), 5, 'a stop')
    w.jobs.delete('j7')
    await w.pass(10)
  })
  await t.test('a folder that is gone', async () => {
    rmSync(w.folder, { recursive: true })
    await w.pass(40)
    w.jobs.set('j1', { ...WAITING, state: 'stopped' })
    isShownIn(await w.secondsUntil(isStopped('s1', false)), 5, 'a stop')
    mkdirSync(w.folder)
    w.job(WAITING)
    await w.pass(10)
  })
  await t.test('a file that is not JSON', async () => {
    writeFileSync(w.file('j1'), '{')
    await w.pass(40)
    w.jobs.set('j1', { ...WAITING, state: 'stopped' })
    isShownIn(await w.secondsUntil(isStopped('s1', false)), 5, 'a stop')
    w.job(WAITING)
    await w.pass(10)
  })
  await t.test('a folder that can’t be read', { skip: process.getuid?.() === 0 && 'root reads every folder' }, async () => {
    chmodSync(w.folder, 0o000)
    try {
      w.jobs.set('j1', { ...WAITING, state: 'stopped' })
      isShownIn(await w.secondsUntil(isStopped('s1', false)), 5, 'a stop just after it closed')
      await w.pass(40)
      w.jobs.set('j1', WAITING)
      isShownIn(await w.secondsUntil(isStopped('s1')), 5, 'a job that is back')
    } finally {
      chmodSync(w.folder, 0o755)
    }
  })
})

test('a finished job whose folder was deleted does not have claude asked more often, and shows when it starts again', async t => {
  const w = claudeJobs(t, { first: [WAITING, DONE, { id: 'j3', sessionId: 's3', state: 'stopped' }] })
  await w.pass(7)
  w.loseFolder('j2')
  w.loseFolder('j3')
  await w.pass(7)
  const asked = await w.askedIn(120)
  assert.ok(asked >= 3 && asked <= 4, `asked ${asked} times in two minutes`)
  w.jobs.set('j2', { ...DONE, state: 'working', pid: process.pid })
  w.live('s2', 'j2')
  isShownIn(await w.secondsUntil(() => w.recorded('j2')?.live === true), 4, 'a start')
  w.job({ ...DONE, state: 'blocked' })
  w.ended('s2')
  isShownIn(await w.secondsUntil(isStopped('s2')), 4, 'a file that is back')
})

test('a running agent whose folder was deleted does not have claude asked more often, and its end still shows', async t => {
  const w = claudeJobs(t, { first: [{ ...WAITING, state: 'working', pid: process.pid }] })
  w.live('s1', 'j1')
  await w.pass(7)
  w.loseFolder('j1')
  await w.pass(7)
  const asked = await w.askedIn(120)
  assert.ok(asked >= 3 && asked <= 4, `asked ${asked} times in two minutes`)
  w.ended('s1')
  await w.pass(4)
  w.jobs.set('j1', WAITING)
  isShownIn(await w.secondsUntil(isStopped('s1')), 5, 'an end claude noticed late')
})

test('a running agent with neither a file nor a session has claude asked often, so its end shows within five seconds', async t => {
  const w = claudeJobs(t, { first: [DONE] })
  w.jobs.set('j1', { ...WAITING, pid: process.pid })
  await w.pass(40)
  const asked = await w.askedIn(60)
  assert.ok(asked >= 15, `asked ${asked} times in a minute it could not see the agent`)
  w.jobs.set('j1', WAITING)
  isShownIn(await w.secondsUntil(isStopped('s1')), 5, 'an end')
})

test('a finished job whose file is there but is not JSON still has claude asked often', async t => {
  const w = claudeJobs(t, { first: [DONE] })
  await w.pass(7)
  writeFileSync(w.file('j2'), '{')
  await w.pass(7)
  const asked = await w.askedIn(60)
  assert.ok(asked >= 15, `asked ${asked} times in a minute it could not read the file`)
})

test('a job file that can be read again is watched again, though its time never changed', { skip: process.getuid?.() === 0 && 'root reads every file' }, async t => {
  const w = claudeJobs(t, { first: [WAITING] })
  chmodSync(w.file('j1'), 0o000)
  const closed = await w.askedIn(60)
  assert.ok(closed >= 15, `asked ${closed} times in a minute it could not read the file`)
  chmodSync(w.file('j1'), 0o600)
  await w.pass(7)
  const asked = await w.askedIn(60)
  assert.ok(asked <= 2, `asked ${asked} times in a minute once it could`)
})

test('a hosted job that ended shows within five seconds, with claude not asked for it', async t => {
  const w = claudeJobs(t, { first: [DONE] })
  await w.pass(8)
  const { asked } = w.list
  writeAtomic(join(w.root, 'hosted', 'aa11bb22.json'), JSON.stringify({ id: 'aa11bb22', coder: 'claude', sessionId: 's-hosted', cwd: '/p/api', name: 'QA', program: 'claude', args: [], startedAt: BASE - HOUR, endedAt: BASE, exitCode: 1 }))
  isShownIn(await w.secondsUntil(() => w.recorded('aa11bb22')?.state === 'failed'), 5, 'a hosted agent’s end')
  assert.equal(w.list.asked, asked)
})

test('a job that never came up shows as soon as it has had its time to start, not at the next listing', async t => {
  const w = claudeJobs(t, { first: [DONE] })
  await w.pass(8)
  w.job({ id: 'j8', sessionId: 's8', state: 'working', startedAt: BASE + 9000 })
  await w.pass(29)
  isShownIn(await w.secondsUntil(isStopped('s8')), 8, 'a job that never came up')
})
