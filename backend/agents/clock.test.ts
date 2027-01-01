import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { procStart, readStat } from '../core/procfs.ts'
import { pullUrl } from '../../tests/fixtures/names.ts'
import type { Session } from './sessions.ts'
import { type Transcript, addEntry, emptyTranscript } from './transcript.ts'

process.env.AGENT_HUB_SETTINGS = '/nonexistent/agent-hub/settings.json'
const { classify } = await import('./classify.ts')
const { createAgentd } = await import('./tick.ts')
const { openFeeds } = await import('../services/chat/feed.ts')

const BASE = Date.UTC(2026, 10, 10, 12)
const at = (s: number) => BASE + s * 1000
const ts = (s: number) => new Date(at(s)).toISOString()
const session: Session = { sessionId: 's1', pid: 1, cwd: '/p/app', kind: 'interactive', status: 'idle', startedAt: BASE }
const user = (s: number, content: unknown) => ({ type: 'user', timestamp: ts(s), message: { content } })
const assistant = (s: number, content: unknown, stop_reason = 'tool_use') => ({ type: 'assistant', timestamp: ts(s), message: { content, stop_reason } })
const feed = (entries: unknown[]) => entries.reduce<Transcript>((t, e) => (addEntry(t, e), t), emptyTranscript())

function clockWorld(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'clock-'))
  const [claude, run] = [join(root, 'claude'), join(root, 'run')]
  const transcript = join(claude, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'), 'own.jsonl')
  for (const dir of [join(claude, 'sessions'), join(transcript, '..'), join(run, 'stopped')]) mkdirSync(dir, { recursive: true })
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const upMs = Number(procStart(readStat(process.pid))) * 10
  const at = { wall: BASE, up: upMs }
  const write = (wall: number, e: Record<string, unknown>) => appendFileSync(transcript, `${JSON.stringify({ timestamp: new Date(wall).toISOString(), ...e })}\n`)
  const open = () =>
    createAgentd({
      runner: async () => ({ ok: true, out: '', err: '', exit: 0 }),
      now: () => at.wall,
      uptime: () => `${at.up / 1000} 0`,
      claudeDir: claude,
      run,
      state: run,
      approvals: join(run, 'approvals'),
      jobsDir: join(run, 'jobs'),
      listJobs: async () => '[]',
      scanProcs: () => null,
    })
  return {
    at,
    open,
    write,
    claude,
    transcript,
    start: (status = 'idle') => writeFileSync(join(claude, 'sessions', 'own.json'), JSON.stringify({ sessionId: 'own', pid: process.pid, procStart: procStart(readStat(process.pid)), cwd: root, kind: 'interactive', status, startedAt: at.wall })),
    pass: (ms: number) => {
      at.wall += ms
      at.up += ms
    },
    arm: () => {
      write(at.wall, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'm1', name: 'Monitor', input: { command: 'dominus-watch-pr', description: 'PR' } }], stop_reason: 'tool_use' } })
      write(at.wall, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'm1', content: 'Monitor started (task b5sky, persistent)' }] } })
      write(at.wall, { type: 'assistant', message: { content: [{ type: 'text', text: 'Watching.' }], stop_reason: 'end_turn' } })
    },
  }
}

test('a monitor armed after the clock was set back runs in the session that armed it, also once the clock has caught up and for the next dominusd', async t => {
  const w = clockWorld(t)
  const d = w.open()
  w.start()
  const shown = async (on = d) => (await on.tick()).map(a => [a.startedAt, a.monitors.map(m => m.ended?.reason ?? 'runs')])
  await shown()
  w.pass(10_000)
  w.at.wall -= 7_200_000
  await shown()
  w.pass(20_000)
  w.arm()
  const right = BASE - 7_200_000
  assert.deepEqual(await shown(), [[right, ['runs']]])
  w.pass(3 * 3_600_000)
  assert.deepEqual(await shown(), [[right, ['runs']]])
  assert.deepEqual(await shown(w.open()), [[right, ['runs']]])
})

function busyWorld(t: TestContext) {
  const w = clockWorld(t)
  const tool = (id: string, name: string, input: Record<string, unknown>) => w.write(w.at.wall, { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' } })
  const feeds = openFeeds({ claudeDir: w.claude })
  const shown = async (d: ReturnType<typeof w.open>) => {
    const agents = await d.tick()
    return Promise.all(
      agents.map(async a => {
        const chat = await feeds.page(a, {})
        return { startedAt: a.startedAt, monitors: a.monitors.map(m => m.ended?.reason ?? 'runs'), need: a.need, cmd: a.cmd, queued: chat.queued.map(q => q.text), undelivered: chat.undelivered.length, subagents: chat.agents.map(s => s.state) }
      }),
    )
  }
  const work = () => {
    w.write(w.at.wall, { type: 'user', message: { content: 'Watch the PR' } })
    w.arm()
    tool('a1', 'Agent', { description: 'Read the log', prompt: 'Read it' })
    tool('q1', 'AskUserQuestion', { questions: [{ question: 'Which branch?', header: '', options: [] }] })
    w.write(w.at.wall, { type: 'queue-operation', operation: 'enqueue', content: 'and the docs' })
    const sub = join(w.transcript.replace(/\.jsonl$/, ''), 'subagents', 'agent-1')
    mkdirSync(join(sub, '..'), { recursive: true })
    writeFileSync(`${sub}.meta.json`, JSON.stringify({ toolUseId: 'a1', description: 'Read the log', agentType: 'Explore' }))
    writeFileSync(`${sub}.jsonl`, `${JSON.stringify({ type: 'user', timestamp: new Date(w.at.wall).toISOString(), message: { content: 'Read it' } })}\n`)
    utimesSync(`${sub}.jsonl`, w.at.wall / 1000, w.at.wall / 1000)
  }
  const running = (startedAt: number) => [{ startedAt, monitors: ['runs'], need: 'question', cmd: '? Which branch?', queued: ['and the docs'], undelivered: 0, subagents: ['working'] }]
  return { ...w, shown, work, running }
}

test('a jump forward of the clock changes nothing for a session that runs, also for the next dominusd', async t => {
  const w = busyWorld(t)
  w.start('waiting')
  w.pass(60_000)
  w.work()
  const d = w.open()
  assert.deepEqual(await w.shown(d), w.running(BASE))
  w.pass(20 * 60_000)
  w.at.wall += 8 * 3_600_000
  assert.deepEqual(await w.shown(d), w.running(BASE))
  assert.deepEqual(await w.shown(w.open()), w.running(BASE))
})

test('a start put right after the clock was set back stays there when the clock jumps forward later', async t => {
  const w = busyWorld(t)
  const d = w.open()
  w.start('waiting')
  w.pass(10_000)
  w.at.wall -= 7_200_000
  await w.shown(d)
  w.pass(20_000)
  w.work()
  const right = BASE - 7_200_000
  assert.deepEqual(await w.shown(d), w.running(right))
  w.at.wall += 8 * 3_600_000
  assert.deepEqual(await w.shown(d), w.running(right))
  assert.deepEqual(await w.shown(w.open()), w.running(right))
})

test('an agent cut off by a reboot is seen as cut while the clock is still behind, and after it was set right', async t => {
  const w = clockWorld(t)
  w.write(BASE, { type: 'user', message: { content: 'Fix the build' } })
  w.at.wall = BASE - 5 * 3_600_000
  w.start()
  const d = w.open()
  const cut = async () => (await d.tick()).map(a => a.cut)
  w.pass(5000)
  assert.deepEqual(await cut(), [true], 'the clock is behind')
  w.at.wall += 6 * 3_600_000
  assert.deepEqual(await cut(), [true], 'the clock is right')
})

test('on a day the clock was left alone a session keeps the start its file gives', async t => {
  const w = clockWorld(t)
  w.pass(40_000)
  w.start()
  w.pass(5000)
  const d = w.open()
  assert.deepEqual((await d.tick()).map(a => a.startedAt), [BASE + 40_000])
  w.pass(86_400_000)
  assert.deepEqual((await d.tick()).map(a => a.startedAt), [BASE + 40_000])
})

test('after the clock was set back, a finished turn is done until you open it, whatever was stamped before', () => {
  const now = at(30)
  const t = feed([user(3600, 'go'), assistant(20, [{ type: 'text', text: 'Done.' }], 'end_turn')])
  const look = (reviewedAt: number, review: { left: number; at: number } | null = null) => classify({ session: session, t, reviewedAt, review, now })
  assert.deepEqual([look(at(3500)).state, look(at(3500), { left: 0, at: at(3400) }).state, look(at(25)).state], ['done', 'done', 'idle'])
  assert.equal(look(0).last?.text, 'Done.')
  const before = feed([user(3500, 'go'), assistant(3600, [{ type: 'text', text: 'Done.' }], 'end_turn')])
  const [opened, unopened] = [at(25), 0].map(reviewedAt => classify({ session: session, t: before, reviewedAt, now }).state)
  assert.deepEqual([opened, unopened], ['idle', 'done'])
})

test('after the clock was set back, a monitor’s newest run and event are the ones that came after', () => {
  const now = at(30)
  const armed = (s: number, id: string, task: string) => [assistant(s, [{ type: 'tool_use', id, name: 'Monitor', input: { command: 'dominus-watch-pr', description: 'PR' } }]), user(s, [{ type: 'tool_result', tool_use_id: id, content: `Monitor started (task ${task}, persistent)` }])]
  const t = feed([user(3500, `/dominus:pr-babysit ${pullUrl(1)}`), ...armed(3600, 'm1', 'before'), ...armed(20, 'm2', 'since'), user(22, '<task-notification>\n<task-id>since</task-id>\n<summary>Monitor event: "PR"</summary>\n<event>[failed] unit</event>\n</task-notification>'), assistant(23, [{ type: 'text', text: 'Look.' }], 'end_turn')])
  const a = classify({ session: session, t, reviewedAt: at(3500), now })
  assert.deepEqual([a.monitors.map(m => [m.task, m.state]), a.lastWatch?.event?.line], [[['since', 'action']], '[failed] unit'])
})
