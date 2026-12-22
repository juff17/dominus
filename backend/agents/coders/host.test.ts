import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { RunResult } from '../../core/proc.ts'
import { createHost, jobStateOf, mergeJobs, parseHostPanes } from './host.ts'
import { listHostJobs, readHostJob, splitClaudeArgv, writeJobScript } from './jobs.ts'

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
  assert.match(body, /^unset TMUX$/m)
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
  const tmux = async (...args: string[]): Promise<RunResult> => {
    calls.push(args)
    if (args[0] === 'list-panes') return ok(paneOut)
    return ok()
  }
  const host = createHost({ dir, tmux, log: quietLog, now: () => 500 })
  const started = await host.start({ cwd: dir, program: 'claude', argv: ['claude', '--bg', '--model', 'haiku', 'hello'], name: 'hi' })
  assert.equal(started.ok, true)
  const id = started.job.id
  assert.equal(listHostJobs(dir, quietLog).length, 1)
  assert.ok(readHostJob(dir, id, quietLog)?.sessionId)

  paneOut = `${id}\t%1\t42\t0\t\t${dir}`
  const running = await host.listJobs()
  assert.equal(running.ok, true)
  assert.equal(running.jobs[0]?.state, 'running')
  assert.equal(running.jobs[0]?.live, true)

  const sent = await host.send(id, 'continue')
  assert.equal(sent.ok, true)
  assert.deepEqual(calls.slice(-2), [['send-keys', '-t', `${id}:`, '-l', '--', 'continue'], ['send-keys', '-t', `${id}:`, 'Enter']])

  await host.stop(id)
  paneOut = ''
  const stopped = await host.listJobs()
  assert.equal(stopped.ok, true)
  assert.equal(stopped.jobs[0]?.state, 'stopped')
  assert.equal(stopped.jobs[0]?.live, false)

  paneOut = `${id}\t%1\t42\t1\t143\t${dir}`
  await host.restart(id)
  assert.equal(calls.at(-1)?.[0], 'respawn-pane')
  assert.equal(readHostJob(dir, id, quietLog)?.stoppedByUser, undefined)

  await host.remove(id)
  assert.equal(listHostJobs(dir, quietLog).length, 0)
}))

test('mergeJobs prefers hosted jobs and keeps legacy jobs with other ids', () => {
  const j = (id: string, state: string) => ({ id, sessionId: `s-${id}`, name: '', nameSource: '', cwd: '/', branch: '', startedAt: 1, live: state === 'running', state })
  assert.deepEqual(mergeJobs([j('a', 'running')], [j('a', 'stopped'), j('b', 'failed')]).map(x => [x.id, x.state]), [['a', 'running'], ['b', 'failed']])
})
