import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { type Job, jobPlacer, jobTitle, readHead, stoppedJobs } from './stopped.ts'

type Cleanup = { after: (fn: () => void) => void }

const user = (content: string, gitBranch = 'main') => ({ type: 'user', timestamp: '2026-12-16T10:00:00.000Z', gitBranch, message: { role: 'user', content } })
const ai = (aiTitle: string) => ({ type: 'ai-title', aiTitle })
const agent = (agentName: string) => ({ type: 'agent-name', agentName })
const custom = (customTitle: string) => ({ type: 'custom-title', customTitle })
const filler = (kb: number) => ({ type: 'attachment', text: 'x'.repeat(kb * 1024) })
const SLUG = 'fix-session-titles'

function head(t: Cleanup, entries: unknown[], raw = '') {
  const dir = mkdtempSync(join(tmpdir(), 'stopped-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 's.jsonl')
  writeFileSync(path, raw + entries.map(e => `${JSON.stringify(e)}\n`).join(''))
  return readHead(path)
}

const title = (h: ReturnType<typeof readHead>, name = '') => jobTitle({ name, nameSource: '' }, h, 'repo')

test('a title and prompt far into a transcript are found', t => {
  const h = head(t, [filler(400), user('go'), filler(400), ai('Fix session titles'), filler(400)])
  assert.deepEqual([title(h), h.prompt], ['Fix session titles', 'go'])
})

test('the slug Claude Code gives a job later never replaces its title', t => {
  const turn = [ai(SLUG), agent(SLUG)]
  const start = [user('go'), ai('Fix session titles')]
  assert.equal(title(head(t, [...start, ...turn]), SLUG), 'Fix session titles', 'a short transcript')
  assert.equal(title(head(t, [...start, filler(600), ...turn, filler(10), ...turn]), SLUG), 'Fix session titles', 'a long one')
  assert.equal(title(head(t, [...start, filler(600), ai(SLUG), filler(100), agent(SLUG), filler(20), ...turn]), SLUG), 'Fix session titles', 'a pair cut by where the end is read from')
})

test('the slug a hosted job starts under gives way to the title Claude writes, and a chosen name does not', t => {
  const named = head(t, [user('Track the agent context'), ai('Agent context tracking')])
  assert.equal(title(named, 'track-the-agent-context'), 'Agent context tracking')
  assert.equal(title(named, 'new-session'), 'Agent context tracking', 'a blank start')
  assert.equal(jobTitle({ name: 'monitor #91', nameSource: 'user' }, named, 'repo'), 'monitor #91')
  assert.equal(title(head(t, [user('Track the agent context')]), 'track-the-agent-context'), 'track-the-agent-context', 'no title yet')
})

test('a rename late in a long transcript wins', t => {
  assert.equal(title(head(t, [user('go'), ai('Fix session titles'), filler(600), custom('Titles')])), 'Titles')
})

test('a broken line is skipped, and the branch stays the one it started on', t => {
  const h = head(t, [user('go', 'first'), ai('Fix session titles'), user('more', 'second')], '{"type":"user",\n')
  assert.deepEqual([title(h), h.branch], ['Fix session titles', 'first'])
})

test('a job is placed in the worktree its job file names, and read again only once that file changes', t => {
  const root = mkdtempSync(join(tmpdir(), 'placer-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'jobs', 'j1', 'state.json')
  mkdirSync(join(root, 'jobs', 'j1'), { recursive: true })
  const job = (id: string): Job => ({ id, sessionId: `s-${id}`, name: '', nameSource: '', cwd: '/p', branch: '', startedAt: 0, live: false, state: 'done' })
  const place = jobPlacer(root)
  const where = () => place([job('j1'), job('none')]).map(j => [j.cwd, j.branch])
  writeFileSync(file, JSON.stringify({ cwd: '/p' }))
  utimesSync(file, 1, 1)
  assert.deepEqual(where(), [['/p', ''], ['/p', '']])
  writeFileSync(file, JSON.stringify({ cwd: '/p', worktreePath: '/p/r/.claude/worktrees/w', worktreeBranch: 'worktree-w' }))
  utimesSync(file, 1, 1)
  assert.deepEqual(where(), [['/p', ''], ['/p', '']], 'an unchanged file time is not read again')
  utimesSync(file, 2, 2)
  assert.deepEqual(where(), [['/p/r/.claude/worktrees/w', 'worktree-w'], ['/p', '']])
  writeFileSync(file, '{not json')
  utimesSync(file, 3, 3)
  assert.deepEqual(where(), [['/p', ''], ['/p', '']])
})

test('an agent that started just before the clock was set back is listed once it stops, and one that just started is not', () => {
  const at = 10_000_000
  const job: Job = { id: 'j1', sessionId: 's1', name: '', nameSource: '', cwd: '/p', branch: '', startedAt: at, live: false, state: 'failed' }
  assert.deepEqual([at + 1000, at + 30_000, at - 3_600_000].map(now => stoppedJobs([job], new Set(), now).length), [0, 1, 1])
})
