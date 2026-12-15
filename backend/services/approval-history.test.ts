import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'approval-history-'))

const { KEEP_MS, approvalHistory, missedOf, settledOf } = await import('./approval-history.ts')
const { summary } = await import('./snapshot.ts')
type SettledApproval = import('./approval-history.ts').SettledApproval
type Stored = import('./proposals/types.ts').Stored

const NOW = 1_800_000_000_000
const log = { warn: () => {}, info: () => {} }

const stored = (over: Record<string, unknown> = {}): Stored =>
  ({
    id: '1-push',
    kind: 'push',
    status: 'done',
    at: NOW - 60_000,
    title: 'TB-61 · Push: 1 commit',
    subject: 'TB-61',
    action: 'Push',
    detail: '1 commit',
    key: 'push',
    session: 's-1',
    claude_session: 's-1',
    branch: 'TB-61-retry',
    pr: { key: 'github.com/jl/gad#77', url: 'https://github.com/jl/gad/pull/77', number: 77, forge: 'github', repo: 'gad', ref: '#77' },
    commits: [
      { sha: 'aaaaaaa1', subject: 'Retry payouts', added: 4, removed: 1 },
      { sha: 'bbbbbbb2', subject: 'Log attempts', added: 2, removed: 0 },
    ],
    result: { ok: true, message: 'Pushed 1 commit', at: NOW },
    ...over,
  }) as Stored

const settled = (over: Record<string, unknown> = {}): SettledApproval => {
  const e = settledOf(stored(over), 'user', p => summary(p, []))
  assert.ok(e)
  return e
}

function store(now = () => NOW) {
  const dir = mkdtempSync(join(tmpdir(), 'approval-history-store-'))
  const file = join(dir, 'approval-history.json')
  return { file, open: (links = {}) => approvalHistory({ file, log, now, links: () => links }), done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('a settled push keeps its work, its result and which commits were dropped', () => {
  const e = settled({ status: 'handed', result: { ok: true, message: 'Approved without 1 commit(s)', at: NOW, drop: ['bbbbbbb2'] } })
  assert.deepEqual([e.outcome, e.by, e.title, e.settledAt, e.agentId], ['handed', 'user', 'Push · 1 commit', NOW, 's-1'])
  assert.deepEqual(e.commits.map(c => c.isDropped), [false, true])
  assert.deepEqual([e.work.repo, e.work.mr?.ref, e.work.ticket, e.work.branch], ['gad', '#77', 'TB-61', 'TB-61-retry'])
})

test('an opened PR is filed under the PR it made, on GitHub and GitLab', () => {
  const open = { kind: 'open', pr_title: 'Retry payouts', pr: { key: 'k', url: '', number: '', forge: 'github', repo: 'gad', ref: 'TB-61-retry' } }
  const gh = settled({ ...open, result: { ok: true, message: 'Opened', at: NOW, url: 'https://github.com/jl/gad/pull/78' } })
  assert.deepEqual(gh.work.mr, { ref: '#78', title: 'Retry payouts', url: 'https://github.com/jl/gad/pull/78' })
  const gl = settled({ ...open, result: { ok: true, message: 'Opened', at: NOW, url: 'https://gitlab.com/jl/gad/-/merge_requests/9' } })
  assert.equal(gl.work.mr?.ref, '!9')
  assert.equal(settled({ ...open, status: 'rejected' }).work.mr, null)
})

test('one still waiting has no entry, and fields of the wrong type are dropped', () => {
  assert.equal(settledOf(stored({ status: 'pending' }), 'user', p => summary(p, [])), null)
  const e = settled({ body: 5, thread: 'x', commits: 'x', pr_title: {}, base: 7 })
  assert.deepEqual([e.body, e.thread, e.commits, e.work.base], ['', null, [], ''])
})

test('entries survive a restart, newest first, and a retried one has two', () => {
  const s = store()
  try {
    const past = s.open()
    assert.equal(past.isNew(), true)
    const was = past.version()
    past.add([settled({ status: 'failed', result: { ok: false, message: 'The forge said no', at: NOW - 5000 } })])
    past.add([settled()])
    assert.equal(past.isNew(), false)
    assert.notEqual(past.version(), was)
    const again = s.open().list()
    assert.equal(again.total, 2)
    assert.deepEqual(again.approvals.map(e => [e.id, e.outcome]), [['1-push', 'done'], ['1-push', 'failed']])
    assert.deepEqual(again.approvals[0], settled())
  } finally {
    s.done()
  }
})

test('search reads names, results, text and commits, and a limit keeps the whole count', () => {
  const s = store()
  try {
    const past = s.open()
    past.add([settled(), settled({ id: '2-reply', kind: 'reply', body: 'Same idempotency key', commits: [], result: { ok: true, message: 'Posted', at: NOW - 1 } })])
    assert.deepEqual(past.list(' IDEMPOTENCY ').approvals.map(e => e.id), ['2-reply'])
    assert.deepEqual(past.list('log attempts').approvals.map(e => e.id), ['1-push'])
    assert.equal(past.list('tb-61').total, 2)
    const one = past.list('', 1)
    assert.deepEqual([one.approvals.length, one.total], [1, 2])
  } finally {
    s.done()
  }
})

test('an entry leaves after 90 days, from the list at once and from the file at the next one', () => {
  let now = NOW
  const s = store(() => now)
  try {
    const past = s.open()
    past.add([settled()])
    now = NOW + KEEP_MS + 1
    assert.equal(past.list().total, 0)
    past.add([settled({ id: '3-push', result: { ok: true, message: 'Pushed', at: now } })])
    assert.deepEqual(JSON.parse(readFileSync(s.file, 'utf8')).approvals.map((e: { id: string }) => e.id), ['3-push'])
  } finally {
    s.done()
  }
})

test('a broken or tampered file reads as what is still good in it', () => {
  const s = store()
  try {
    writeFileSync(s.file, 'not json')
    assert.equal(s.open().list().total, 0)
    writeFileSync(s.file, JSON.stringify({ approvals: [null, { id: 'x' }, { id: 'y', outcome: 'done', settledAt: NOW, by: 'root', work: 3, commits: [1], body: {} }] }))
    const { approvals } = s.open().list()
    assert.deepEqual(approvals.map(e => [e.id, e.by, e.body, e.commits, e.work.mr]), [['y', 'user', '', [], null]])
  } finally {
    s.done()
  }
})

test('what the log has and the history does not is filled in once, auto approved ones too', () => {
  const s = store()
  try {
    const past = s.open()
    past.add([settled()])
    const line = { at: NOW + 3, pr: 'github.com/jl/gad#77', kind: 'push', job: null, name: null, ok: true, auto: false, claude_session: 's-1' }
    const logged = [line, { ...line, at: NOW - 9000, auto: true }, { ...line, at: NOW - 8000, kind: 'retry', name: 'unit', ok: false }, { at: 'x', kind: 5 } as object]
    past.add(missedOf(logged, past.list().approvals))
    const { approvals } = past.list()
    assert.deepEqual(approvals.map(e => [e.title, e.by, e.outcome, e.work.mr?.ref, e.work.ticket]), [
      ['Push · 1 commit', 'user', 'done', '#77', 'TB-61'],
      ['Retry job · unit', 'user', 'failed', '#77', 'TB-61'],
      ['Push or rebase', 'auto', 'done', '#77', 'TB-61'],
    ])
    assert.deepEqual(missedOf(logged, approvals), [])
  } finally {
    s.done()
  }
})

test('a logged approval of unknown work is named from its key', () => {
  const of = (pr: string) => {
    const [e] = missedOf([{ at: NOW, kind: 'push', pr, ok: true }], [])
    return [e.work.repo, e.work.mr?.ref, e.work.mr?.url, e.work.branch, e.work.ticket]
  }
  assert.deepEqual(of('github.com/jl/gad#7'), ['gad', '#7', 'https://github.com/jl/gad/pull/7', '', ''])
  assert.deepEqual(of('gitlab.com/a/b/gad#7'), ['gad', '!7', 'https://gitlab.com/a/b/gad/-/merge_requests/7', '', ''])
  assert.deepEqual(of('github.com/jl/gad@TB-9-x'), ['gad', undefined, undefined, 'TB-9-x', 'TB-9'])
  assert.deepEqual(of('github.com/jl/gad/pipelines/5'), ['gad', undefined, undefined, '', ''])
  assert.deepEqual(of('jira:TB-9'), ['', undefined, undefined, '', 'TB-9'])
  assert.deepEqual(of('worktree:/home/jl/gad@x'), ['', undefined, undefined, '', ''])
})

test("a PR the tickets board links takes its ticket when the branch doesn't name one", () => {
  const s = store()
  try {
    const url = 'https://github.com/jl/gad/pull/77'
    const prs = [{ url, ref: '#77', repo: 'jl/gad', number: 77, title: '', forge: 'gh' as const, host: 'github.com', state: 'open' as const, at: NOW }]
    const past = s.open({ 'TB-5': { work: { name: 'x', at: NOW, prs } } })
    past.add([settled({ branch: 'retry' }), settled({ id: '2-push' })])
    assert.deepEqual(past.list().approvals.map(e => e.work.ticket), ['TB-5', 'TB-61'])
    assert.equal(past.list('tb-5').total, 1)
  } finally {
    s.done()
  }
})
