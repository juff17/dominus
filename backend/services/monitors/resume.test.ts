import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Agent, Monitor } from '../../agents/classify.ts'
import type { Logger } from '../../core/log.ts'
import { GONE_MS, MOST_TRIES, REARM_MS, RETRY_MS, monitorResumer, resumeArgv, wasCutShort } from './resume.ts'
import { loginId } from '../../core/login-id.ts'

const root = mkdtempSync(join(tmpdir(), 'resume-'))
after(() => rmSync(root, { recursive: true, force: true }))
let files = 0
const newFile = () => join(root, `running-${++files}.json`)
const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as unknown as Logger

const monitor = (o: Partial<Monitor> = {}): Monitor => ({ key: 's1:t1', task: 't1', description: 'PR #7', kind: 'pr-babysit', command: 'dominus-watch-pr', state: 'watching', busy: false, event: null, startedAt: 1, ended: null, history: [], ...o })
const agent = (o: Partial<Agent> = {}): Agent => ({ id: 's1', jobId: 'job1', cwd: '/p/app', title: 'monitor #7', monitors: [monitor()], ...o }) as Agent

type Setup = { file?: string; login?: string; isOn?: boolean; agents?: Agent[] | null; isCutShort?: boolean; errs?: string[] }

function hub({ file = newFile(), login = 'a', isOn = true, agents = [], isCutShort = true, errs = [] }: Setup = {}) {
  const seen = { agents, now: 1000, resumed: [] as string[], claimed: [] as string[], notes: [] as string[] }
  const r = monitorResumer({
    agents: () => seen.agents,
    login,
    isOn: () => isOn,
    claim: job => void seen.claimed.push(job),
    wasCutShort: () => isCutShort,
    resume: async id => {
      seen.resumed.push(id)
      return errs.shift() ?? ''
    },
    note: (title, message) => void seen.notes.push(`${title}: ${message}`),
    file,
    now: () => seen.now,
    log: quiet,
  })
  return { file, seen, step: r.step, closed: r.closed }
}

const onDisk = (file: string): string[] => Object.keys(JSON.parse(readFileSync(file, 'utf8')).sessions)

async function beforeRestart(agents = [agent()]): Promise<string> {
  const h = hub({ agents })
  await h.step()
  return h.file
}

test('a monitor running at a restart is resumed once, and its job is claimed before anything respawns it', async () => {
  const file = await beforeRestart()
  const h = hub({ file, login: 'b' })
  assert.deepEqual(h.seen.claimed, ['job1'])
  await h.step()
  await h.step()
  assert.deepEqual(h.seen.resumed, ['s1'])
})

test('nothing is resumed before the first list of agents, or when only dominusd restarted', async () => {
  const file = await beforeRestart()
  const early = hub({ file, login: 'b', agents: null })
  await early.step()
  assert.deepEqual(early.seen.resumed, [])
  const same = hub({ file: await beforeRestart(), login: 'a' })
  await same.step()
  assert.deepEqual(same.seen.resumed, [])
})

test('a session already running again is never resumed, because that would start a copy; left without its monitor, the user is told', async () => {
  const h = hub({ file: await beforeRestart(), login: 'b', agents: [agent({ monitors: [] })] })
  await h.step()
  assert.deepEqual([h.seen.resumed, h.seen.notes], [[], []])
  h.seen.now += GONE_MS
  await h.step()
  assert.deepEqual([h.seen.resumed.length, h.seen.notes.length, onDisk(h.file)], [0, 1, []])
})

test('a stopped session in the list still counts as gone', async () => {
  const h = hub({ file: await beforeRestart(), login: 'b', agents: [agent({ monitors: [], stopped: true })] })
  await h.step()
  assert.deepEqual(h.seen.resumed, ['s1'])
})

test('a resume cut short by dominusd stopping is taken up by the next one', async () => {
  const file = await beforeRestart()
  hub({ file, login: 'b' })
  const next = hub({ file, login: 'b' })
  await next.step()
  assert.deepEqual(next.seen.resumed, ['s1'])
})

test('with the setting off a restart resumes nothing and forgets them', async () => {
  const h = hub({ file: await beforeRestart(), login: 'b', isOn: false })
  await h.step()
  assert.deepEqual([h.seen.resumed, h.seen.claimed, onDisk(h.file)], [[], [], []])
})

test('a monitor that ended while dominusd was off is left alone', async () => {
  const h = hub({ file: await beforeRestart(), login: 'b', isCutShort: false })
  await h.step()
  assert.deepEqual([h.seen.resumed, onDisk(h.file)], [[], []])
})

test('a closed or finished monitor is forgotten after a while, so a shutdown that ends sessions first forgets none', async () => {
  const h = hub({ agents: [agent(), agent({ id: 's2', jobId: 'job2' })] })
  await h.step()
  h.seen.agents = [agent({ id: 's2', jobId: 'job2', monitors: [monitor({ state: 'ended', ended: { reason: 'done', at: 1 } })] })]
  await h.step()
  h.seen.now += GONE_MS - 1
  await h.step()
  assert.deepEqual(onDisk(h.file), ['s1', 's2'])
  h.seen.now += 1
  await h.step()
  assert.deepEqual(onDisk(h.file), [])
})

test('a monitor whose session the user closed is not resumed after a reboot, even while the list still shows it', async () => {
  const h = hub({ agents: [agent(), agent({ id: 's2', jobId: 'job2' })] })
  await h.step()
  h.closed('s1')
  assert.deepEqual(onDisk(h.file), ['s2'])
  await h.step()
  assert.deepEqual(onDisk(h.file), ['s2'], 'a list read before the close brings nothing back')
  const next = hub({ file: h.file, login: 'b' })
  await next.step()
  assert.deepEqual(next.seen.resumed, ['s2'])
})

test('a closed session opened again with a new monitor is kept again', async () => {
  const h = hub({ agents: [agent()] })
  await h.step()
  h.closed('s1')
  h.seen.agents = [agent({ monitors: [monitor(), monitor({ key: 's1:t2', task: 't2', startedAt: h.seen.now + 1 })] })]
  await h.step()
  assert.deepEqual(onDisk(h.file), ['s1'])
})

test('a session closed while another is being resumed is not resumed after it', async () => {
  const h = hub({ file: await beforeRestart([agent(), agent({ id: 's2', jobId: 'job2' })]), login: 'b' })
  const step = h.step()
  h.closed('s2')
  await step
  assert.deepEqual([h.seen.resumed, onDisk(h.file)], [['s1'], ['s1']])
})

test('a monitor armed again within that time is kept', async () => {
  const h = hub({ agents: [agent()] })
  await h.step()
  h.seen.agents = [agent({ monitors: [] })]
  await h.step()
  h.seen.now += GONE_MS - 1
  h.seen.agents = [agent()]
  await h.step()
  h.seen.agents = [agent({ monitors: [] })]
  h.seen.now += GONE_MS - 1
  await h.step()
  assert.deepEqual(onDisk(h.file), ['s1'])
})

test('a resume that fails is tried again after a minute, then the user is told', async () => {
  const h = hub({ file: await beforeRestart(), login: 'b', errs: Array(MOST_TRIES).fill('no network') })
  await h.step()
  await h.step()
  assert.equal(h.seen.resumed.length, 1)
  for (let i = 1; i < MOST_TRIES; i++) {
    h.seen.now += RETRY_MS
    await h.step()
  }
  h.seen.now += RETRY_MS
  await h.step()
  assert.equal(h.seen.resumed.length, MOST_TRIES)
  assert.equal(h.seen.notes.length, 1)
  assert.match(h.seen.notes[0], /^monitor #7: .*no network/)
})

test('a resumed session that never arms its monitor is told to the user; one that did is not, even if it ended at once', async () => {
  const idle = hub({ file: await beforeRestart(), login: 'b' })
  await idle.step()
  idle.seen.agents = [agent({ monitors: [] })]
  await idle.step()
  idle.seen.now += REARM_MS
  await idle.step()
  assert.equal(idle.seen.notes.length, 1)

  const merged = hub({ file: await beforeRestart(), login: 'b' })
  await merged.step()
  merged.seen.agents = [agent({ monitors: [monitor({ startedAt: 2000, state: 'ended', ended: { reason: 'merged', at: 2001 } })] })]
  await merged.step()
  merged.seen.now += REARM_MS
  await merged.step()
  assert.deepEqual(merged.seen.notes, [])
})

test('sessions without a background job are not kept, and a broken entry is skipped', async () => {
  assert.deepEqual(onDisk(await beforeRestart([agent({ jobId: null })])), [])
  const file = newFile()
  writeFileSync(file, JSON.stringify({ login: 'a', sessions: { '--help': { jobId: 'j', cwd: '/p', monitors: [] }, s2: { jobId: '--x', cwd: '/p', monitors: [] }, s3: 4 } }))
  const h = hub({ file, login: 'b' })
  await h.step()
  assert.deepEqual(h.seen.resumed, [])
})

test('the login id holds until the runtime folder is cleared', () => {
  const path = join(root, 'run', 'login')
  const id = loginId(path)
  assert.equal(loginId(path), id)
  rmSync(path)
  assert.notEqual(loginId(path), id)
})

test('the resume keeps the session and names the monitors that stopped', () => {
  const argv = resumeArgv('s1', ['PR #7', 'PR #8'])
  assert.deepEqual(argv.slice(0, 4), ['claude', '--bg', '--resume', 's1'], 'claude respawn brings the session back idle, with its Monitor gone, so a prompt must re-arm it')
  assert.match(argv[4], /Monitors: PR #7; PR #8\./)
})

test('a monitor the shutdown killed was cut short; one whose watch finished or was stopped was not', () => {
  const m = (description: string, at: number, reason?: string) => ({ description, at, ended: reason ? { reason, at: at + 1 } : null })
  assert.equal(wasCutShort([m('a', 1)]), true)
  assert.equal(wasCutShort([m('a', 1, 'Monitor "a" stopped')]), true)
  assert.equal(wasCutShort([m('a', 1, 'Monitor "a" script failed (exit 144)')]), true)
  assert.equal(wasCutShort([m('a', 1, 'expired')]), true)
  assert.equal(wasCutShort([m('a', 1, 'Monitor "a" stream ended')]), false)
  assert.equal(wasCutShort([m('a', 1, 'stopped')]), false)
  assert.equal(wasCutShort([m('a', 5, 'Monitor "a" stream ended'), m('a', 1, 'expired')]), false, 'only the last of one watch counts')
  assert.equal(wasCutShort([m('a', 1, 'Monitor "a" stopped'), m('b', 2, 'Monitor "b" stream ended')]), true)
  assert.equal(wasCutShort([]), false)
})

test('an Antigravity monitor cut off by a restart can’t be told to watch again, so the user is told once instead', async () => {
  const file = await beforeRestart([agent({ coder: 'antigravity' })])
  const h = hub({ file, login: 'b' })
  await h.step()
  await h.step()
  assert.deepEqual([h.seen.resumed, h.seen.notes.length, onDisk(file)], [[], 1, []])
  assert.match(h.seen.notes[0], /AGY can’t pick a monitor back up/)
  const stopped = hub({ file: await beforeRestart([agent({ coder: 'antigravity' })]), login: 'b', isCutShort: false })
  await stopped.step()
  assert.deepEqual(stopped.seen.notes, [], 'one the user stopped just before says nothing')
})

test('with the clock set back an hour, an ended monitor is still forgotten after a while, and a failed resume still tried again', async () => {
  const h = hub({ agents: [agent()] })
  await h.step()
  h.seen.agents = []
  await h.step()
  h.seen.now -= 3_600_000
  await h.step()
  h.seen.now += GONE_MS
  await h.step()
  assert.deepEqual(onDisk(h.file), [])
  const f = hub({ file: await beforeRestart(), login: 'b', errs: ['no claude'] })
  await f.step()
  f.seen.now -= 3_600_000
  await f.step()
  f.seen.now += RETRY_MS
  await f.step()
  assert.deepEqual(f.seen.resumed, ['s1', 's1'])
})

test('a monitor armed again after the clock was set back counts as resumed', async () => {
  const h = hub({ file: await beforeRestart(), login: 'b' })
  h.seen.now = 10_000_000
  await h.step()
  h.seen.now -= 3_600_000
  const armed = { ...monitor(), startedAt: h.seen.now }
  h.seen.agents = [agent({ monitors: [armed] })]
  await h.step()
  h.seen.agents = [agent({ monitors: [{ ...armed, state: 'ended', ended: { reason: 'done', at: h.seen.now } }] })]
  await h.step()
  h.seen.now += REARM_MS
  await h.step()
  assert.deepEqual([h.seen.notes, onDisk(h.file)], [[], []])
})
