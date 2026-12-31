import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { history, howOf, kindOf, matches, pastPage, ticketOf } from './history.ts'
import type { Job } from './stopped.ts'

const log = { warn: () => {}, info: () => {} }
const slug = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-')

function world(t: { after: (fn: () => void) => void }, roles?: (jobId: string | null | undefined) => 'todo' | 'logs' | null) {
  const root = mkdtempSync(join(tmpdir(), 'history-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const projects = join(root, 'projects')
  const transcript = (id: string, cwd: string, prompt: string, branch = '') => {
    const dir = join(projects, slug(cwd))
    mkdirSync(dir, { recursive: true })
    const path = join(dir, `${id}.jsonl`)
    writeFileSync(path, `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), gitBranch: branch, message: { role: 'user', content: prompt } })}\n`)
    return path
  }
  return { root, projects, transcript, h: history({ file: join(root, 'history.json'), projects, log, roles }) }
}

const job = (id: string, state: string, cwd = '/r/payments', over: Partial<Job> = {}): Job => ({ id: `job-${id}`, sessionId: id, name: '', nameSource: '', cwd, branch: '', startedAt: 1000, live: state === 'running', state, ...over })

test("how a job ended: done is finished, failed is failed, and stopped or vanished is closed", () => {
  assert.deepEqual(['done', 'failed', 'stopped', 'running'].map(howOf), ['finished', 'failed', 'closed', 'closed'])
})

test('the ticket comes from the hand-off, the Jira link, or the worktree or branch name', () => {
  assert.equal(ticketOf('/dominus:ticket-work https://x.atlassian.net/browse/AB-61\nTicket: AB-61 (jira)', '', ''), 'AB-61')
  assert.equal(ticketOf('look at https://x.atlassian.net/browse/ENG-4', '', ''), 'ENG-4')
  assert.equal(ticketOf('fix it', 'AB-7-retry', ''), 'AB-7')
  assert.equal(ticketOf('fix it', '', 'ENG-412-payouts'), 'ENG-412')
  assert.equal(ticketOf('fix it', 'rm-guard', 'main'), '')
})

test('finished and closed agents are listed newest first with their title, worktree, branch and ticket; live ones are not', t => {
  const w = world(t)
  const wt = '/r/payments/.claude/worktrees/AB-61-retry'
  utimesSync(w.transcript('a', wt, '/dominus:ticket-work https://x.atlassian.net/browse/AB-61', 'AB-61-retry'), 2000, 2000)
  utimesSync(w.transcript('b', '/r/jigsaw', 'Make rm-guard approve worktrees'), 3000, 3000)
  w.transcript('c', '/r/live', 'still going')
  w.h.record([job('a', 'done', wt, { startedAt: 2000 }), job('b', 'stopped', '/r/jigsaw', { startedAt: 1000 }), job('c', 'running', '/r/live')])
  const list = w.h.list(new Set(['c']))
  assert.deepEqual(
    list.map(p => [p.id, p.how, p.repo, p.worktree, p.branch, p.ticket, p.title]),
    [
      ['b', 'closed', 'jigsaw', '', '', '', 'Make rm-guard approve worktrees'],
      ['a', 'finished', 'payments', 'AB-61-retry', 'AB-61-retry', 'AB-61', '/dominus:ticket-work https://x.atlassian.net/browse/AB-61'],
    ],
  )
  assert.deepEqual(list.map(p => p.endedAt), [3_000_000, 2_000_000])
  assert.equal(list.find(p => p.id === 'a')?.hasFolder, false)
})

test('past agents read ahead leave room for other work between them, and the list then opens without reading them again', async t => {
  const w = world(t)
  const paths = ['a', 'b', 'c'].map(id => w.transcript(id, '/r/payments', `Task ${id}`))
  for (const p of paths) utimesSync(p, 2000, 2000)
  w.h.record(['a', 'b', 'c'].map(id => job(id, 'done')))
  let turns = 0
  let isOver = false
  const count = () => {
    turns++
    if (!isOver) setImmediate(count)
  }
  setImmediate(count)
  await w.h.readAhead(new Set(['c']))
  isOver = true
  assert.ok(turns >= 2, `${turns} turns for others`)
  for (const id of ['a', 'b', 'c']) utimesSync(w.transcript(id, '/r/payments', 'Written since'), 2000, 2000)
  assert.deepEqual(w.h.list(new Set()).map(p => p.title).sort(), ['Task a', 'Task b', 'Written since'])
})

test('a session that moved into a worktree is listed there, on its branch, once its job says so', t => {
  const w = world(t)
  const wt = join(w.root, 'r', 'dominus', '.claude', 'worktrees', 'logs-and-watchers')
  mkdirSync(wt, { recursive: true })
  w.transcript('m', wt, 'Redesign the log watcher', 'HEAD')
  w.h.record([job('m', 'done', '/r')])
  assert.deepEqual(w.h.list(new Set()).map(p => [p.cwd, p.repo, p.worktree, p.branch, p.hasFolder]), [['/r', 'r', '', 'HEAD', false]])
  w.h.record([job('m', 'done', wt, { branch: 'worktree-logs-and-watchers' })])
  const moved = history({ file: join(w.root, 'history.json'), projects: w.projects, log }).list(new Set())
  assert.deepEqual(moved.map(p => [p.cwd, p.repo, p.worktree, p.branch, p.hasFolder]), [[wt, 'dominus', 'logs-and-watchers', 'worktree-logs-and-watchers', true]])
  assert.ok(matches(moved[0], 'logs-and-watchers'))
})

test('history survives a restart: a new reader finds what the last one recorded', t => {
  const w = world(t)
  w.transcript('a', '/r/x', 'hello')
  w.h.record([job('a', 'done', '/r/x')])
  const again = history({ file: join(w.root, 'history.json'), projects: w.projects, log })
  assert.deepEqual(again.list(new Set()).map(p => p.id), ['a'])
})

test('a job that vanished from the list while running counts as closed once the list is known', t => {
  const w = world(t)
  w.transcript('a', '/r/x', 'hello')
  w.h.record([job('a', 'running', '/r/x')])
  assert.deepEqual(w.h.list(new Set()), [])
  w.h.record([])
  assert.deepEqual(w.h.list(new Set()).map(p => [p.id, p.how]), [['a', 'closed']])
})

test('an agent back on the board is not in History', t => {
  const w = world(t)
  w.transcript('a', '/r/x', 'hello')
  w.h.record([job('a', 'done', '/r/x')])
  assert.equal(w.h.find('a', new Set(['a'])), undefined)
  assert.equal(w.h.find('a', new Set())?.id, 'a')
})

test('past agents are read by id, newest end first, without those on the board or unknown', t => {
  const w = world(t)
  for (const [i, id] of ['a', 'b', 'c'].entries()) utimesSync(w.transcript(id, '/r/x', 'hello'), 1000 + i, 1000 + i)
  w.h.record(['a', 'b', 'c'].map(id => job(id, 'done', '/r/x')))
  assert.deepEqual(w.h.among(['a', 'b', 'a', 'nope'], new Set()).map(p => p.id), ['b', 'a'])
  assert.deepEqual(w.h.among(['a', 'c'], new Set(['c'])).map(p => p.id), ['a'])
})

test('an entry whose transcript Claude Code deleted drops out, and removing one hides it but keeps the transcript', t => {
  const w = world(t)
  const gone = w.transcript('a', '/r/x', 'one')
  const kept = w.transcript('b', '/r/x', 'two')
  w.h.record([job('a', 'done', '/r/x'), job('b', 'done', '/r/x')])
  rmSync(gone)
  assert.deepEqual(w.h.list(new Set()).map(p => p.id), ['b'])
  assert.equal(w.h.hide('b'), true)
  assert.deepEqual(w.h.list(new Set()), [])
  assert.equal(w.h.hide('a'), false)
  assert.ok(existsSync(kept))
})

test('an entry whose transcript is gone drops out once, and its job, still listed, doesn’t bring it back until it runs again', t => {
  const w = world(t)
  const drops: unknown[] = []
  const h = history({ file: join(w.root, 'history.json'), projects: w.projects, log: { ...log, info: (_, fields) => void drops.push(fields?.ids) } })
  const jobs = [job('a', 'done'), job('b', 'done')]
  w.transcript('a', '/r/payments', 'Fix the login')
  h.record(jobs)
  assert.deepEqual(h.list(new Set()).map(p => p.id), ['a'])
  const version = h.version()
  h.record(jobs)
  assert.equal(h.version(), version, 'the same jobs must not rewrite the history file: everything that reads it starts over each time')
  assert.deepEqual(h.list(new Set()).map(p => p.id), ['a'])
  assert.deepEqual(drops, [['b']])
  h.record([job('a', 'done'), job('b', 'running')])
  w.transcript('b', '/r/payments', 'Carry on')
  h.record(jobs)
  assert.deepEqual(h.list(new Set()).map(p => p.id).sort(), ['a', 'b'])
})

test('a transcript that is back is found within the hour, so one bad read can’t empty History for good', t => {
  const w = world(t)
  const clock = { now: 1_000_000 }
  const h = history({ file: join(w.root, 'history.json'), projects: w.projects, log, now: () => clock.now })
  h.record([job('a', 'done')])
  assert.deepEqual(h.list(new Set()), [])
  w.transcript('a', '/r/payments', 'Fix the login')
  clock.now += 59 * 60_000
  h.record([job('a', 'done')])
  assert.deepEqual(h.list(new Set()), [])
  clock.now += 60_000
  h.record([job('a', 'done')])
  assert.deepEqual(h.list(new Set()).map(p => p.id), ['a'])
})

test('a session reopened under a new job keeps the new job’s folder and end, whatever the old job still says', t => {
  const w = world(t)
  const old = job('a', 'done', '/r/x/.claude/worktrees/fix', { startedAt: 1000 })
  const next = job('a', 'stopped', '/r/x/.claude/worktrees/fix-2', { id: 'job-new', startedAt: 2000 })
  w.transcript('a', old.cwd, 'hello')
  w.h.record([old])
  assert.deepEqual(w.h.list(new Set()).map(p => p.jobId), ['job-a'])
  w.h.record([next, old])
  assert.deepEqual(w.h.list(new Set()).map(p => [p.jobId, p.cwd, p.how]), [['job-new', next.cwd, 'closed']])
  const version = w.h.version()
  w.h.record([next, old])
  assert.equal(w.h.version(), version)
})

test('a removed entry comes back after it runs again and ends', t => {
  const w = world(t)
  w.transcript('a', '/r/x', 'hello')
  w.h.record([job('a', 'done', '/r/x')])
  w.h.hide('a')
  w.h.record([job('a', 'running', '/r/x')])
  w.h.record([job('a', 'done', '/r/x')])
  assert.deepEqual(w.h.list(new Set()).map(p => p.id), ['a'])
})

test('search matches the title, repo, worktree, branch or ticket', () => {
  const p = { title: 'Retry payouts', repo: 'payments', worktree: 'AB-61-retry', branch: 'AB-61-retry', ticket: 'AB-61' }
  for (const q of ['retry', 'payments', 'ab-61', 'retry payouts payments', '']) assert.ok(matches(p as never, q), q)
  assert.ok(!matches(p as never, 'jigsaw'))
})

test('a session started on a watch skill is a monitor, one on a draft writer is a drafter, the rest are agents', () => {
  assert.equal(kindOf('/dominus:pr-babysit https://github.com/a/b/pull/1'), 'monitor')
  assert.equal(kindOf('/pr-babysit github.com/a/b@main'), 'monitor')
  assert.equal(kindOf('/dominus:log-watcher payments'), 'monitor')
  assert.equal(kindOf('/dominus:ticket-write write draft dk3j9x2a'), 'drafter')
  assert.equal(kindOf('/dominus:ticket-write revise draft dk3j9x2a\nnotes'), 'drafter')
  assert.equal(kindOf('/dominus:ticket-work https://x.atlassian.net/browse/AB-61'), 'agent')
  assert.equal(kindOf('watch the pr-babysit skill for bugs'), 'agent')
  assert.equal(kindOf(''), 'agent')
})

test('past agents carry the kind their start prompt names', t => {
  const w = world(t)
  utimesSync(w.transcript('m', '/r/payments', '/dominus:pr-babysit https://github.com/a/b/pull/1'), 3000, 3000)
  utimesSync(w.transcript('d', '/r/payments', '/dominus:ticket-write write draft dk3j9x2a'), 2000, 2000)
  utimesSync(w.transcript('a', '/r/payments', 'Fix the payouts retry'), 1000, 1000)
  w.h.record([job('m', 'done'), job('d', 'done'), job('a', 'done')])
  assert.deepEqual(w.h.list(new Set()).map(p => [p.id, p.kind]), [['m', 'monitor'], ['d', 'drafter'], ['a', 'agent']])
})

test('a history page leaves out monitors and drafters unless asked, and counts them either way', () => {
  const at = (id: string, kind: 'agent' | 'monitor' | 'drafter') => ({ id, kind }) as Parameters<typeof pastPage>[0][number]
  const found = [at('m', 'monitor'), at('a', 'agent'), at('d', 'drafter'), at('b', 'agent')]
  const page = (hasHelpers: boolean, limit = 10) => {
    const p = pastPage(found, { hasHelpers, limit })
    return [p.agents.map(x => x.id), p.total, p.helpers]
  }
  assert.deepEqual(page(false), [['a', 'b'], 2, 2])
  assert.deepEqual(page(true), [['m', 'a', 'd', 'b'], 4, 2])
  assert.deepEqual(page(true, 2), [['m', 'a'], 4, 2])
})

test('a past agent keeps the role its job recorded, even once the job is gone, else the one its skill implies', t => {
  let known = true
  const w = world(t, id => (known && id === 'job-a' ? 'todo' : null))
  w.transcript('a', '/r/payments', 'tidy the docs')
  w.transcript('b', '/r/payments', '/dominus:review https://x/pull/1')
  w.transcript('c', '/r/payments', 'fix the page')
  w.h.record([job('a', 'done'), job('b', 'done'), job('c', 'done')])
  known = false
  w.h.record([job('a', 'done', '/r/payments', { name: 'renamed' }), job('b', 'done'), job('c', 'done')])
  const roles = Object.fromEntries(w.h.list(new Set()).map(p => [p.id, p.role]))
  assert.deepEqual(roles, { a: 'todo', b: 'reviewer', c: null })
})

test('a logs chat or log watcher never shows in history, by list or by id', t => {
  const w = world(t, id => (id === 'job-l' ? 'logs' : null))
  w.transcript('l', '/r/payments', 'local logs')
  w.transcript('a', '/r/payments', 'fix the page')
  w.h.record([job('l', 'done'), job('a', 'done')])
  assert.deepEqual(w.h.list(new Set()).map(p => p.id), ['a'])
  assert.equal(w.h.find('l', new Set()), undefined)
  assert.deepEqual(w.h.among(['l', 'a'], new Set()).map(p => p.id), ['a'])
})
