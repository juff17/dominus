import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock, test } from 'node:test'
import type { RunResult } from '../../core/proc.ts'
import { createHost, jobStateOf, mergeJobs, parseHostPanes } from './host.ts'
import { type HostJob, listHostJobs, readHostJob, saveHostJob, splitClaudeArgv, updateHostJob, writeJobScript } from './jobs.ts'

const quietLog = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

const withDir = (fn: (dir: string) => void | Promise<void>) => async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dominus-host-'))
  try {
    await fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const ok = (out = ''): RunResult => ({ ok: true, out, err: '', exit: 0 })

test('splitClaudeArgv pulls rules, settings, session id, name and prompt out of claude --bg argv', () => {
  const split = splitClaudeArgv(['claude', '--bg', '--name', 'fix bug', '--model', 'sonnet', '--effort', 'high', '--append-system-prompt', 'be brief', '--settings', '{"env":{"A":"1"}}', 'fix the bug'])
  assert.deepEqual(split.args, ['--name', 'fix bug', '--model', 'sonnet', '--effort', 'high'])
  assert.equal(split.name, 'fix bug')
  assert.equal(split.rules, 'be brief')
  assert.equal(split.settings, '{"env":{"A":"1"}}')
  assert.equal(split.prompt, 'fix the bug')
})

test('writeJobScript puts rules, settings and prompt in files so tmux never hits a length limit', withDir(dir => {
  const job = { id: 'job1', coder: 'claude' as const, sessionId: 'sess-1', cwd: dir, name: 'n', program: 'claude', args: ['--model', 'sonnet'], rules: 'long rules', settings: '{"a":1}', prompt: "user's prompt", startedAt: 100 }
  const script = writeJobScript(dir, job, false)
  const body = readFileSync(script, 'utf8')
  assert.match(body, /^unset TMUX TMUX_PANE$/m, 'A bare tmux command in the agent would reach the hidden server')
  assert.ok(body.includes(`export DOMINUS_JOB_DIR='${join(dir, 'job1')}'`), 'diagram-pane finds a hosted agent’s job through it')
  assert.match(body, /'--session-id' 'sess-1'/)
  assert.match(body, /--append-system-prompt-file/)
  assert.match(body, /--settings/)
  assert.match(body, /prompt\.txt/)
  assert.equal(readFileSync(join(dir, 'job1', 'rules.txt'), 'utf8'), 'long rules')
  assert.equal(readFileSync(join(dir, 'job1', 'settings.json'), 'utf8'), '{"a":1}')
  assert.equal(readFileSync(join(dir, 'job1', 'prompt.txt'), 'utf8'), "user's prompt")

  const resumed = readFileSync(writeJobScript(dir, job, true), 'utf8')
  assert.match(resumed, /'--resume' 'sess-1'/)
  assert.doesNotMatch(resumed, /prompt\.txt/)

  const agy = { ...job, id: 'agy1', coder: 'antigravity' as const, program: 'agy', args: ['--mode', 'auto'], settings: '{"attribution":{"commit":""},"env":{"DOMINUS_ROLE":"new"}}' }
  const agyFresh = readFileSync(writeJobScript(dir, agy, false), 'utf8')
  assert.match(agyFresh, /^export DOMINUS_RULES_FILE=/m)
  assert.match(agyFresh, /^export DOMINUS_ROLE='new'$/m)
  assert.match(agyFresh, /exec 'agy' '--mode' 'auto' -i "\$\(cat /)
  const agyResume = readFileSync(writeJobScript(dir, agy, true), 'utf8')
  assert.match(agyResume, /'--conversation' 'sess-1'/)
  assert.doesNotMatch(agyResume, /prompt\.txt/)
}))

test('parseHostPanes parses live and dead tmux panes with exit codes', () => {
  const panes = parseHostPanes(['a1\t%1\t100\t0\t\t/repo', 'b2\t%2\t200\t1\t143\t/repo', 'c3\t%3\t300\t1\t0\t/repo'].join('\n'))
  assert.deepEqual(panes.get('a1'), { jobId: 'a1', pane: '%1', pid: 100, dead: false, exitCode: null, cwd: '/repo' })
  assert.deepEqual(panes.get('b2'), { jobId: 'b2', pane: '%2', pid: 200, dead: true, exitCode: 143, cwd: '/repo' })
  assert.deepEqual(panes.get('c3'), { jobId: 'c3', pane: '%3', pid: 300, dead: true, exitCode: 0, cwd: '/repo' })
})

test('jobStateOf tells running, done, stopped by user and failed apart', () => {
  const base = { id: 'j', coder: 'claude' as const, sessionId: 's', cwd: '/', name: '', program: 'claude', args: [], startedAt: 1 }
  assert.deepEqual(jobStateOf(base, { jobId: 'j', pane: '%1', pid: 10, dead: false, exitCode: null, cwd: '/' }), { state: 'running', live: true })
  assert.deepEqual(jobStateOf({ ...base, stoppedByUser: true }, { jobId: 'j', pane: '%1', pid: 10, dead: true, exitCode: 143, cwd: '/' }), { state: 'stopped', live: false })
  assert.deepEqual(jobStateOf(base, { jobId: 'j', pane: '%1', pid: 10, dead: true, exitCode: 0, cwd: '/' }), { state: 'done', live: false })
  assert.deepEqual(jobStateOf(base, { jobId: 'j', pane: '%1', pid: 10, dead: true, exitCode: 137, cwd: '/' }), { state: 'failed', live: false })
  assert.deepEqual(jobStateOf(base, undefined), { state: 'failed', live: false })
})

test('host starts, lists, stops, restarts and removes a hosted job', withDir(async dir => {
  const calls: string[][] = []
  let paneOut = ''
  let killFails = false
  const tmux = async (...args: string[]): Promise<RunResult> => {
    calls.push(args)
    if (args[0] === 'list-panes') return ok(paneOut)
    if (args[0] === 'kill-session' && killFails) return { ok: false, out: '', err: 'server busy', exit: 1 }
    return ok()
  }
  const host = createHost({ dir, tmux, log: quietLog, now: () => 500 })
  const started = await host.start({ coder: 'claude', cwd: dir, program: 'claude', argv: ['claude', '--bg', '--model', 'haiku', 'hello'], name: 'hi' })
  assert.equal(started.ok, true)
  const id = started.job.id
  assert.equal(listHostJobs(dir, quietLog).length, 1)
  assert.ok(readHostJob(dir, id, quietLog)?.sessionId)

  paneOut = `${id}\t%1\t42\t0\t\t${dir}`
  const running = await host.listJobs()
  assert.equal(running.ok, true)
  assert.equal(running.jobs[0]?.state, 'running')
  assert.equal(running.jobs[0]?.live, true)
  assert.equal(calls.at(-1)?.at(-1), '#{session_name}\t#{pane_id}\t#{pane_pid}\t#{pane_dead}\t#{pane_dead_status}\t#{pane_current_path}', 'the columns the answers above are read by')

  const sent = await host.send(id, 'continue')
  assert.equal(sent.ok, true)
  assert.equal(calls.at(-3)?.[0], 'if-shell', 'a scrolled-back pane would swallow the message')
  assert.deepEqual(calls.slice(-2), [['send-keys', '-t', `${id}:`, '-l', '--', 'continue'], ['send-keys', '-t', `${id}:`, 'Enter']])

  await host.stop(id)
  assert.deepEqual(calls.at(-1), ['kill-session', '-t', id])
  paneOut = ''
  const stopped = await host.listJobs()
  assert.equal(stopped.ok, true)
  assert.equal(stopped.jobs[0]?.state, 'stopped')
  assert.equal(stopped.jobs[0]?.live, false)

  paneOut = `${id}\t%1\t42\t1\t143\t${dir}`
  await host.restart(id)
  assert.equal(calls.at(-1)?.[0], 'respawn-pane')
  assert.equal(readHostJob(dir, id, quietLog)?.stoppedByUser, undefined)

  killFails = true
  assert.equal((await host.remove(id)).ok, false)
  assert.equal(listHostJobs(dir, quietLog).length, 1, 'an agent that could not be killed keeps its record')
  killFails = false
  await host.remove(id)
  assert.deepEqual(calls.at(-1), ['kill-session', '-t', id])
  assert.equal(listHostJobs(dir, quietLog).length, 0)
}))

test('resuming an ended hosted session keeps its job id and the flags the resume leaves out', withDir(async dir => {
  let paneOut = ''
  let canStart = true
  const calls: string[][] = []
  const tmux = async (...args: string[]): Promise<RunResult> => {
    calls.push(args)
    if (args[0] === 'list-panes') return ok(paneOut)
    if (args.includes('new-session') && !canStart) return { ok: false, out: '', err: 'no space', exit: 1 }
    return ok()
  }
  const host = createHost({ dir, tmux, log: quietLog, now: () => 500 })
  const first = await host.start({ coder: 'claude', cwd: dir, program: 'claude', argv: ['claude', '--bg', '--model', 'haiku', '--permission-mode', 'auto', '--append-system-prompt', 'rules', '--settings', '{"env":{}}', 'watch it'], name: 'monitor #1' })
  assert.ok(first.ok)
  const { id, sessionId } = first.job
  const resume = () => host.start({ coder: 'claude', cwd: dir, program: 'claude', argv: ['claude', '--bg', '--resume', sessionId, 'arm it again'], name: 'monitor #1' })

  paneOut = `${id}\t%1\t42\t0\t\t${dir}`
  assert.equal((await resume()).ok, false, 'two processes must never share a session')

  paneOut = `${id}\t%1\t42\t1\t0\t${dir}`
  await host.listJobs()
  canStart = false
  assert.equal((await resume()).ok, false)
  assert.equal(readHostJob(dir, id, quietLog)?.prompt, 'watch it', 'a failed resume leaves the job as it was')

  canStart = true
  const again = await resume()
  assert.ok(again.ok)
  assert.deepEqual([again.job.id, again.job.sessionId, again.job.prompt], [id, sessionId, 'arm it again'])
  assert.deepEqual([again.job.args, again.job.rules, again.job.settings, again.job.exitCode], [['--model', 'haiku', '--permission-mode', 'auto'], 'rules', '{"env":{}}', undefined])
  assert.equal(listHostJobs(dir, quietLog).length, 1)
  assert.ok(calls.some(c => c[0] === 'kill-session' && c[2] === id), 'the dead pane gives up its name first')
}))

test('the hidden server takes no keys of its own and passes copies, links and modified keys on', withDir(async dir => {
  const calls: string[][] = []
  const tmux = async (...args: string[]): Promise<RunResult> => (calls.push(args), ok())
  const host = createHost({ dir, tmux, log: quietLog })
  const started = await host.start({ coder: 'claude', cwd: dir, program: 'claude', argv: ['claude', '--bg', 'hello'], name: 'hi' })
  assert.ok(started.ok)
  await host.restart(started.job.id)
  const starts = calls.filter(c => c.includes('new-session')).map(c => c.join(' '))
  assert.equal(starts.length, 2)
  for (const s of starts) for (const want of ['prefix None', 'prefix2 None', 'set-clipboard on', 'extended-keys on', 'mouse on', 'hyperlinks']) assert.ok(s.includes(want), want)
}))

test('an ended job is kept two weeks from when it ended, and a job that only just died is never dropped for its age', withDir(async dir => {
  const DAY = 24 * 3600_000
  let clock = 0
  const tmux = async (): Promise<RunResult> => ok()
  const host = createHost({ dir, tmux, log: quietLog, now: () => clock })
  const started = await host.start({ coder: 'claude', cwd: dir, program: 'claude', argv: ['claude', '--bg', 'hello'], name: 'hi' })
  assert.ok(started.ok)
  const states = async () => {
    const r = await host.listJobs()
    return r.ok && r.jobs.map(j => j.state)
  }
  clock = 40 * DAY
  assert.deepEqual(await states(), ['failed'])
  clock += 13 * DAY
  assert.deepEqual(await states(), ['failed'])
  clock += 2 * DAY
  assert.deepEqual(await states(), [])
  assert.equal(listHostJobs(dir, quietLog).length, 0)
}))

test('a restart resumes a conversation only when there is one, and sends the first prompt only if no session ever took it', withDir(async dir => {
  const projects = join(dir, 'projects')
  const host = createHost({ dir, tmux: async () => ok(), log: quietLog, projects })
  const started = await host.start({ coder: 'claude', cwd: '/repo', program: 'claude', argv: ['claude', '--bg', 'hello'], name: 'hi' })
  assert.ok(started.ok)
  const { id, sessionId } = started.job
  const restarted = async () => {
    assert.ok((await host.restart(id)).ok)
    return readFileSync(join(dir, id, 'launch.sh'), 'utf8')
  }
  const lost = await restarted()
  assert.ok(lost.includes(`'--session-id' '${sessionId}'`), 'claude --resume exits when the session has no conversation')
  assert.match(lost, /prompt\.txt/)

  updateHostJob(dir, id, { hasStarted: true }, quietLog)
  const cleared = await restarted()
  assert.ok(cleared.includes(`'--session-id' '${sessionId}'`))
  assert.doesNotMatch(cleared, /prompt\.txt/, 'a prompt from before a /clear must not run again')

  mkdirSync(join(projects, '-repo'), { recursive: true })
  writeFileSync(join(projects, '-repo', `${sessionId}.jsonl`), '{}\n')
  const talked = await restarted()
  assert.ok(talked.includes(`'--resume' '${sessionId}'`))
  assert.doesNotMatch(talked, /prompt\.txt/)
}))

test('a job is marked stopped before its pane is killed, so a listing in between can’t take it for a crash, and a failed kill takes the mark back', withDir(async dir => {
  let isKilled = true
  const during: (boolean | undefined)[] = []
  let id = ''
  const tmux = async (...args: string[]): Promise<RunResult> => {
    if (args[0] !== 'kill-session') return ok()
    during.push(readHostJob(dir, id, quietLog)?.stoppedByUser)
    return isKilled ? ok() : { ok: false, out: '', err: 'server busy', exit: 1 }
  }
  const host = createHost({ dir, tmux, log: quietLog })
  const started = await host.start({ coder: 'claude', cwd: dir, program: 'claude', argv: ['claude', '--bg', 'hello'], name: 'hi' })
  assert.ok(started.ok)
  id = started.job.id
  isKilled = false
  assert.equal((await host.stop(id)).ok, false)
  assert.equal(readHostJob(dir, id, quietLog)?.stoppedByUser, undefined)
  isKilled = true
  assert.equal((await host.stop(id)).ok, true)
  assert.equal(readHostJob(dir, id, quietLog)?.stoppedByUser, true)
  assert.deepEqual(during, [true, true])
}))

test('mergeJobs prefers hosted jobs and keeps legacy jobs of other sessions', () => {
  const j = (id: string, state: string, sessionId = `s-${id}`) => ({ id, sessionId, name: '', nameSource: '', cwd: '/', branch: '', startedAt: 1, live: state === 'running', state })
  assert.deepEqual(mergeJobs([j('a', 'running')], [j('a', 'stopped'), j('b', 'failed')]).map(x => [x.id, x.state]), [['a', 'running'], ['b', 'failed']])
  assert.deepEqual(mergeJobs([j('new', 'running', 's-1')], [j('old', 'done', 's-1')]).map(x => x.id), ['new'], 'a session reopened under the host is one job')
})

test('a session resumed outside Dominus after its hosted job ended is the newer job, live or not', () => {
  const j = (id: string, o: { live?: boolean; state?: string; startedAt?: number }) => ({ id, sessionId: 's-1', name: '', nameSource: '', cwd: '/', branch: '', startedAt: 1, live: false, state: 'done', ...o })
  const idsOf = (hosted: ReturnType<typeof j>, legacy: ReturnType<typeof j>) => mergeJobs([hosted], [legacy]).map(x => x.id)
  assert.deepEqual(idsOf(j('host', {}), j('bg', { live: true, state: 'running' })), ['bg'])
  assert.deepEqual(idsOf(j('host', {}), j('bg', { state: 'running', startedAt: 2 })), ['bg'], 'one Claude Code closed is still there to restart')
  assert.deepEqual(idsOf(j('host', { live: true, state: 'running' }), j('bg', { live: true, state: 'running', startedAt: 2 })), ['host'])
  assert.deepEqual(idsOf(j('host', { state: 'failed', startedAt: 2 }), j('bg', { state: 'failed' })), ['host'])
  assert.deepEqual(idsOf(j('host', { state: 'failed' }), j('bg', { startedAt: 2 })), ['host'])
})

const record = (id: string, more: Partial<HostJob> = {}): HostJob => ({ id, coder: 'claude', sessionId: `sess-${id}`, cwd: '/', name: '', program: 'claude', args: ['--model', 'sonnet'], startedAt: 1, ...more })

test('a hosted agent’s record is read again only when its file changed', withDir(dir => {
  const listed = () => new Map(listHostJobs(dir, quietLog).map(j => [j.id, j]))
  saveHostJob(dir, record('live'))
  saveHostJob(dir, record('over', { endedAt: 5 }))
  saveHostJob(dir, record('gone', { endedAt: 5 }))
  const first = listed()
  assert.equal(listed().get('live'), first.get('live'))
  assert.equal(listed().get('over'), first.get('over'))
  updateHostJob(dir, 'over', { endedAt: undefined }, quietLog)
  rmSync(join(dir, 'gone.json'))
  const then = listed()
  assert.deepEqual([...then.keys()].sort(), ['live', 'over'])
  assert.equal(then.get('over')?.endedAt, undefined, 'an ended agent that started again still counts as ended')
  assert.equal(then.get('live'), first.get('live'))
}))

test('a record another program swaps in or writes in place is seen', withDir(dir => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 1000 })
  try {
    const ended = () => Object.fromEntries(listHostJobs(dir, quietLog).map(j => [j.id, j.endedAt]))
    const write = (job: HostJob, file = `${job.id}.json`) => writeFileSync(join(dir, file), JSON.stringify(job))
    write(record('live'))
    write(record('over', { endedAt: 5 }))
    assert.deepEqual(ended(), { live: undefined, over: 5 })
    write(record('over', { endedAt: 7 }), 'over.tmp')
    renameSync(join(dir, 'over.tmp'), join(dir, 'over.json'))
    assert.deepEqual(ended(), { live: undefined, over: 7 })
    write(record('live', { endedAt: 6 }))
    assert.deepEqual(ended(), { live: 6, over: 7 }, 'a running agent’s record written in place is not seen at once')
    write(record('over'))
    mock.timers.tick(10_000)
    assert.deepEqual(ended(), { live: 6, over: undefined })
  } finally {
    mock.timers.reset()
  }
}))

test('a half-written record leaves the others alone and is read as soon as it is whole', withDir(dir => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 1000 })
  try {
    const ids = () => listHostJobs(dir, quietLog).map(j => j.id).sort()
    const whole = JSON.stringify(record('half', { endedAt: 5 }))
    saveHostJob(dir, record('fine', { endedAt: 5 }))
    writeFileSync(join(dir, 'half.json'), whole.slice(0, 40))
    assert.deepEqual(ids(), ['fine'])
    writeFileSync(join(dir, 'half.json'), whole)
    assert.deepEqual(ids(), ['fine', 'half'])
  } finally {
    mock.timers.reset()
  }
}))

test('a caller can’t change the records the next one gets', withDir(dir => {
  saveHostJob(dir, record('a'))
  const jobs = listHostJobs(dir, quietLog)
  const [job] = jobs
  assert.throws(() => Object.assign(job, { endedAt: 5 }), TypeError)
  assert.throws(() => (job.args as string[]).push('--more'), TypeError)
  jobs.pop()
  assert.deepEqual(listHostJobs(dir, quietLog), [record('a')])
}))

test('a job whose pane is gone is ended, also when it started just before the clock was set back', withDir(async dir => {
  let clock = 10_000_000
  const host = createHost({ dir, tmux: async () => ok(), log: quietLog, now: () => clock })
  assert.ok((await host.start({ cwd: dir, coder: 'claude', program: 'claude', argv: ['claude', '--bg', 'hello'], name: 'hi' })).ok)
  const endedAt = async () => {
    const r = await host.listJobs()
    return r.ok && r.jobs.map(j => j.endedAt)
  }
  assert.deepEqual(await endedAt(), [undefined])
  clock -= 3_600_000
  assert.deepEqual(await endedAt(), [clock])
}))
