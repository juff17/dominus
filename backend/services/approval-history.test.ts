import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { pullUrl, REPO_NAME } from '../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'approval-history-'))

const { KEEP_MS, approvalHistory, settledOf } = await import('./approval-history.ts')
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
    title: 'AB-61 · Push: 1 commit',
    subject: 'AB-61',
    action: 'Push',
    detail: '1 commit',
    key: 'push',
    session: 's-1',
    claude_session: 's-1',
    branch: 'AB-61-retry',
    pr: { key: 'github.com/jd/gizmo#77', url: pullUrl(77), number: 77, forge: 'github', repo: REPO_NAME, ref: '#77' },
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
  return { file, open: () => approvalHistory({ file, log, now }), done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('a settled push keeps its work, its result and which commits were dropped', () => {
  const e = settled({ status: 'handed', result: { ok: true, message: 'Approved without 1 commit(s)', at: NOW, drop: ['bbbbbbb2'] } })
  assert.deepEqual([e.outcome, e.by, e.title, e.settledAt, e.agentId], ['handed', 'user', 'Push · 1 commit', NOW, 's-1'])
  assert.deepEqual(e.commits.map(c => c.isDropped), [false, true])
  assert.deepEqual([e.work.repo, e.work.mr?.ref, e.work.ticket, e.work.branch], [REPO_NAME, '#77', 'AB-61', 'AB-61-retry'])
})

test('an opened PR is filed under the PR it made, on GitHub and GitLab', () => {
  const open = { kind: 'open', pr_title: 'Retry payouts', pr: { key: 'k', url: '', number: '', forge: 'github', repo: REPO_NAME, ref: 'AB-61-retry' } }
  const gh = settled({ ...open, result: { ok: true, message: 'Opened', at: NOW, url: pullUrl(78) } })
  assert.deepEqual(gh.work.mr, { ref: '#78', title: 'Retry payouts', url: pullUrl(78) })
  const gl = settled({ ...open, result: { ok: true, message: 'Opened', at: NOW, url: 'https://gitlab.com/jd/gizmo/-/merge_requests/9' } })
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
    assert.equal(past.list('ab-61').total, 2)
    assert.equal(past.list('PR!77').total, 2)
    assert.equal(past.list('#77').total, 2)
    assert.deepEqual(past.list('2-reply', 1).approvals.map(e => e.id), ['2-reply'])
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

test('openedBy names the PRs a session opened and their tickets, and nothing that was not opened', () => {
  const s = store()
  const open = (id: string, session: string, n: number, over: Record<string, unknown> = {}) =>
    settled({ id, kind: 'open', claude_session: session, branch: `AB-${n}-x`, pr: { key: 'k', url: '', number: '', forge: 'github', repo: REPO_NAME, ref: `AB-${n}-x` }, result: { ok: true, message: 'Opened', at: NOW - n, url: `https://github.com/jd/gizmo/pull/${n}` }, ...over })
  const past = s.open()
  past.add([open('1', 's-1', 1), open('2', 's-1', 2), open('3', 's-2', 3), open('4', 's-1', 4, { status: 'rejected' }), settled({ id: '5' })])
  assert.deepEqual(past.openedBy('s-1'), [
    { url: pullUrl(1), ticket: 'AB-1', at: NOW - 1 },
    { url: pullUrl(2), ticket: 'AB-2', at: NOW - 2 },
  ])
  assert.deepEqual(past.openedBy('s-9'), [])
  assert.deepEqual(past.openersOf('http://github.com/JD/gizmo/pull/3/').map(o => [o.session, o.ticket]), [['s-2', 'AB-3']])
  assert.deepEqual(past.openersOf(pullUrl(4)), [], 'a rejected opening opened nothing')
  past.add([open('6', 's-9', 6)])
  assert.deepEqual(past.openedBy('s-9').map(o => o.ticket), ['AB-6'])
  assert.deepEqual(past.linkedTo('s-9'), [{ url: pullUrl(6), ticket: 'AB-6', title: '' }])
  assert.deepEqual(past.linkedTo('s-1').map(l => l.ticket), ['AB-61', 'AB-1', 'AB-2'], 'a PR it pushed to is linked too')
  s.done()
})

test('a whole page brings the older approvals of the work it shows, and leaves other work for the next page', () => {
  const s = store()
  try {
    const past = s.open()
    const at = (id: string, ago: number, over: Record<string, unknown> = {}) => settled({ id, result: { ok: true, message: 'ok', at: NOW - ago }, ...over })
    const other = { branch: 'AB-9-other', subject: 'AB-9', pr: { key: 'k', url: pullUrl(9), number: 9, forge: 'github', repo: REPO_NAME, ref: '#9' } }
    past.add([at('1', 0), at('2', 10, other), at('3', 20)])
    const ids = (limit: number, isWhole?: boolean) => past.list('', limit, isWhole).approvals.map(e => e.id)
    assert.deepEqual(ids(1), ['1'])
    assert.deepEqual(ids(1, true), ['1', '3'])
    assert.deepEqual(ids(2, true), ['1', '2', '3'])
    assert.equal(past.list('', 1, true).total, 3)
  } finally {
    s.done()
  }
})

test('the comments posted on a PR are the line comments that went out there, whatever ending its link has', () => {
  const s = store()
  try {
    const h = s.open()
    const comment = (id: string, over: Record<string, unknown> = {}) => settled({ id, kind: 'comment', body: `${id} body\r\n`, ...over })
    h.add([
      comment('1-comment-a'),
      comment('2-comment-b', { status: 'rejected' }),
      comment('3-comment-c', { pr: { url: pullUrl(78), forge: 'github', repo: REPO_NAME, ref: '#78' } }),
      comment('4-general-d', { kind: 'general' }),
      comment('5-comment-e', { posted_body: 'see ![a](https://up/a.png)' }),
    ])
    assert.deepEqual([...h.postedOn('https://github.com/JD/gizmo/pull/77/files')].sort(), ['1-comment-a body', 'see ![a](https://up/a.png)'])
    assert.equal(h.postedOn('not a link').size, 0)
  } finally {
    s.done()
  }
})

test('history that can’t be read is never replaced by an empty one', { skip: process.getuid?.() === 0 }, () => {
  const s = store()
  const dir = dirname(s.file)
  try {
    s.open().add([settled()])
    const good = readFileSync(s.file, 'utf8')
    chmodSync(s.file, 0o000)
    const past = s.open()
    assert.throws(() => past.add([settled({ id: '2-push' })]), /EACCES/)
    chmodSync(s.file, 0o600)
    past.add([settled({ id: '3-push' })])
    assert.deepEqual(past.list().approvals.map(e => e.id).sort(), ['1-push', '2-push', '3-push'])
    writeFileSync(s.file, good.slice(0, -5))
    s.open().add([settled({ id: '4-push' })])
    assert.deepEqual(s.open().list().approvals.map(e => e.id), ['4-push'])
    const kept = readdirSync(dir).filter(f => f.includes('.broken-'))
    assert.deepEqual(kept.map(f => readFileSync(join(dir, f), 'utf8')), [good.slice(0, -5)])
  } finally {
    s.done()
  }
})
