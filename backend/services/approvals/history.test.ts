import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pullUrl, REPO_NAME } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'approval-history-'))

const { settledIn } = await import('../../agents/proposals.ts')
const { approvalHistory } = await import('./history.ts')
const { addTry, settledOf } = await import('./tries.ts')
const { fileStore } = await import('./engine.ts')
const { quiet } = await import('../data/old-state.test.ts')
const { summary } = await import('./summary.ts')
type SettledApproval = import('./tries.ts').SettledApproval
type Stored = import('./types.ts').Stored

const NOW = 1_800_000_000_000
const YEAR = 365 * 24 * 3600_000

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

function store() {
  const root = mkdtempSync(join(tmpdir(), 'approval-history-store-'))
  const dir = join(root, 'approvals')
  const old = join(root, 'approval-history.json')
  mkdirSync(dir)
  const files = fileStore(dir)
  return {
    dir,
    old,
    files,
    open: () => approvalHistory({ dir, old, log: quiet().log }),
    settle: (...all: Stored[]) => {
      for (const p of all) {
        addTry(p, settledOf(p, 'user', x => summary(x, [])))
        files.save(p)
      }
    },
    writeOld: (approvals: unknown) => writeFileSync(old, typeof approvals === 'string' ? approvals : JSON.stringify({ v: 1, approvals })),
    names: (of = dir) => readdirSync(of).filter(n => n.endsWith('.json')).sort(),
    done: () => rmSync(root, { recursive: true, force: true }),
  }
}
type Store = ReturnType<typeof store>
const isRoot = process.getuid?.() === 0
function holding(name: string, run: (s: Store) => void, skip = false): void {
  test(name, { skip }, () => {
    const s = store()
    try {
      run(s)
    } finally {
      s.done()
    }
  })
}
const failed = (ago: number, message = 'The forge said no') => ({ status: 'failed', result: { ok: false, message, at: NOW - ago } })
const idsOf = (r: { approvals: { id: string }[] }): string[] => r.approvals.map(e => e.id)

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

holding('one record holds every try, newest first, and a restart changes nothing', s => {
  const past = s.open()
  const was = past.version()
  const p = stored(failed(5000))
  s.settle(p)
  s.settle(stored({ tries: p.tries }))
  assert.notEqual(past.version(), was)
  for (const h of [past, s.open()]) assert.deepEqual(h.list().approvals.map(e => [e.id, e.outcome]), [['1-push', 'done'], ['1-push', 'failed']])
  assert.deepEqual(s.open().list().approvals[0], settled())
  assert.deepEqual(s.names(), ['1-push.json'])
})

holding('a settled approval that leaves the approvals is kept once, at any age, and without the terminal it came from', s => {
  s.settle(stored({ pane: '%3', tmux: '/tmp/x', at: NOW - 3 * YEAR, body: 'Same idempotency key', result: { ok: true, message: 'Pushed', at: NOW - 3 * YEAR } }))
  const past = s.open()
  const before = past.list()
  const was = past.version()
  assert.equal(s.files.takeOut('1-push'), true)
  assert.deepEqual(past.list(), before)
  assert.equal(past.version(), was, 'the history is read again though it says the same')
  assert.deepEqual([s.names(), s.names(settledIn(s.dir))], [[], ['1-push.json']])
  assert.deepEqual(idsOf(s.open().list({ q: 'idempotency' })), ['1-push'])
  const text = readFileSync(join(settledIn(s.dir), '1-push.json'), 'utf8')
  assert.equal(text.split('Same idempotency key').length, 2, 'its text is stored twice')
  assert.doesNotMatch(text, /%3|tmux/)
})

holding('one that never settled is gone when it leaves', s => {
  s.files.save(stored({ status: 'pending' }))
  s.files.takeOut('1-push')
  assert.deepEqual([s.names(), s.open().list().total], [[], 0])
})

holding('search reads names, results, text and commits, and a limit keeps the whole count', s => {
  s.settle(stored(), stored({ id: '2-reply', kind: 'reply', body: 'Same idempotency key', commits: [], result: { ok: true, message: 'Posted', at: NOW - 1 } }))
  const past = s.open()
  assert.deepEqual(idsOf(past.list({ q: ' IDEMPOTENCY ' })), ['2-reply'])
  assert.deepEqual(idsOf(past.list({ q: 'log attempts' })), ['1-push'])
  assert.deepEqual(['ab-61', 'PR!77', '#77'].map(q => past.list({ q }).total), [2, 2, 2])
  assert.deepEqual(idsOf(past.list({ q: '2-reply', limit: 1 })), ['2-reply'])
  const one = past.list({ limit: 1 })
  assert.deepEqual([one.approvals.length, one.total], [1, 2])
})

holding('pages follow each other without a gap or a repeat, also when one more settles between them', s => {
  const at = (id: string, ago: number) => stored({ id, result: { ok: true, message: 'ok', at: NOW - ago } })
  s.settle(at('1', 0), at('2', 10), at('3', 10), at('4', 20), at('5', 30))
  const past = s.open()
  const first = past.list({ limit: 2 })
  assert.deepEqual(idsOf(first), ['1', '3'])
  s.settle(at('9', -5))
  const next = (before: string) => past.list({ limit: 2, before })
  assert.deepEqual(idsOf(next(`3:${NOW - 10}`)), ['2', '4'])
  assert.deepEqual([idsOf(next(`4:${NOW - 20}`)), next(`4:${NOW - 20}`).total], [['5'], 6])
  assert.deepEqual(idsOf(next(`gone:${NOW - 15}`)), ['4', '5'])
  assert.deepEqual(idsOf(next(`5:${NOW - 30}`)), [])
})

holding('an agent sees only what it proposed', s => {
  s.settle(stored(), stored({ id: '2-push', claude_session: 's-2' }))
  assert.deepEqual(idsOf(s.open().list({ agentId: 's-2' })), ['2-push'])
  assert.equal(s.open().list({ agentId: 's-2', q: '1-push' }).total, 0)
  assert.deepEqual([s.open().list({ agentId: ['cleared', 's-2'] }).total, s.open().list({ agentId: ['cleared'] }).total], [1, 0], 'an agent asks with every id it had')
})

holding('openedBy names the PRs a session opened and their tickets, and nothing that was not opened', s => {
  const open = (id: string, session: string, n: number, over: Record<string, unknown> = {}) =>
    stored({ id, kind: 'open', claude_session: session, branch: `AB-${n}-x`, pr: { key: 'k', url: '', number: '', forge: 'github', repo: REPO_NAME, ref: `AB-${n}-x` }, result: { ok: true, message: 'Opened', at: NOW - n, url: `https://github.com/jd/gizmo/pull/${n}` }, ...over })
  s.settle(open('1', 's-1', 1), open('2', 's-1', 2), open('3', 's-2', 3), open('4', 's-1', 4, { status: 'rejected' }), stored({ id: '5' }))
  const past = s.open()
  assert.deepEqual(past.openedBy('s-1'), [
    { url: pullUrl(1), ticket: 'AB-1', at: NOW - 1 },
    { url: pullUrl(2), ticket: 'AB-2', at: NOW - 2 },
  ])
  assert.deepEqual(past.openedBy('s-9'), [])
  assert.deepEqual(past.openersOf('http://github.com/JD/gizmo/pull/3/').map(o => [o.session, o.ticket]), [['s-2', 'AB-3']])
  assert.deepEqual(past.openersOf(pullUrl(4)), [], 'a rejected opening opened nothing')
  s.settle(open('6', 's-9', 6))
  assert.deepEqual(past.openedBy('s-9').map(o => o.ticket), ['AB-6'])
  assert.deepEqual(past.linkedTo('s-9'), [{ url: pullUrl(6), ticket: 'AB-6', title: '' }])
  assert.deepEqual(past.linkedTo('s-1').map(l => l.ticket), ['AB-61', 'AB-1', 'AB-2'], 'a PR it pushed to is linked too')
})

holding('a whole page brings the older approvals of the work it shows, and leaves other work for the next page', s => {
  const at = (id: string, ago: number, over: Record<string, unknown> = {}) => stored({ id, result: { ok: true, message: 'ok', at: NOW - ago }, ...over })
  const other = { branch: 'AB-9-other', subject: 'AB-9', pr: { key: 'k', url: pullUrl(9), number: 9, forge: 'github', repo: REPO_NAME, ref: '#9' } }
  s.settle(at('1', 0), at('2', 10, other), at('3', 20))
  const ids = (limit: number, isWhole?: boolean) => idsOf(s.open().list({ limit, isWhole }))
  assert.deepEqual(ids(1), ['1'])
  assert.deepEqual(ids(1, true), ['1', '3'])
  assert.deepEqual(ids(2, true), ['1', '2', '3'])
  assert.equal(s.open().list({ limit: 1, isWhole: true }).total, 3)
  assert.deepEqual(idsOf(s.open().list({ limit: 1, isWhole: true, before: `1:${NOW}` })), ['2'])
  assert.deepEqual(idsOf(s.open().list({ limit: 1, isWhole: true, before: `2:${NOW - 10}` })), ['3'])
})

holding('the comments posted on a PR are the line comments that went out there, whatever ending its link has', s => {
  const comment = (id: string, over: Record<string, unknown> = {}) => stored({ id, kind: 'comment', body: `${id} body\r\n`, ...over })
  s.settle(
    comment('1-comment-a'),
    comment('2-comment-b', { status: 'rejected' }),
    comment('3-comment-c', { pr: { url: pullUrl(78), forge: 'github', repo: REPO_NAME, ref: '#78' } }),
    comment('4-general-d', { kind: 'general' }),
    comment('5-comment-e', { posted_body: 'see ![a](https://up/a.png)' }),
  )
  const h = s.open()
  assert.deepEqual([...h.postedOn('https://github.com/JD/gizmo/pull/77/files')].sort(), ['1-comment-a body', 'see ![a](https://up/a.png)'])
  assert.equal(h.postedOn('not a link').size, 0)
})

const oldList = (): SettledApproval[] => [
  settled({ id: '4-push' }),
  settled({ id: '3-reply', kind: 'reply', body: 'Done', commits: [], thread: { url: pullUrl(77), author: 'sam', where: 'a.ts:1', body: 'nit' } }),
  settled({ id: '2-push' }),
  settled({ id: '9-push', status: 'handed', result: { ok: true, message: 'Without one', at: NOW - 5, drop: ['aaaaaaa1'] } }),
  settled({ id: '2-push', ...failed(10), body: 'As it was first' }),
  settled({ id: '../odd id', claude_session: '', result: { ok: true, message: 'Odd', at: NOW - 2 * YEAR } }),
]

holding('the history kept apart before is moved over once: the same entries in the same order, and the old list stays as it was', s => {
  const was = oldList()
  s.files.save(stored({ id: '2-push' }))
  s.writeOld(was)
  const text = readFileSync(join(s.dir, '..', 'approval-history.json'), 'utf8')
  for (const h of [s.open(), s.open()]) assert.deepEqual(h.list(), { approvals: was, total: was.length })
  assert.deepEqual(s.names(), ['2-push.json'], 'one still there got a second record')
  assert.equal(s.names(settledIn(s.dir)).length, 4)
  assert.equal(readFileSync(join(s.dir, '..', 'approval-history.json'), 'utf8'), text)
})

holding('what an older version adds to the old list, or takes out of both, loses nothing that was here', s => {
  const was = oldList()
  s.writeOld(was)
  const past = s.open()
  past.list()
  const later = settled({ id: '8-push', result: { ok: true, message: 'By the older one', at: NOW + 5 } })
  s.writeOld([later])
  for (const h of [past, s.open()]) assert.deepEqual(h.list().approvals, [later, ...was])
})

holding('an approval that can’t be moved holds up none of the others, and is moved a minute later', s => {
  const was = oldList()
  s.writeOld(was)
  const inTheWay = join(settledIn(s.dir), '4-push.json')
  mkdirSync(inTheWay, { recursive: true })
  let now = NOW
  const past = approvalHistory({ dir: s.dir, old: s.old, log: quiet().log, now: () => now })
  assert.deepEqual(past.list().approvals, was.slice(1))
  rmSync(inTheWay, { recursive: true })
  now += 61_000
  for (const h of [past, s.open()]) assert.deepEqual(h.list().approvals, was)
})

holding('an old list that can’t be read for a while is moved once it can', s => {
  s.writeOld(oldList())
  chmodSync(s.old, 0o000)
  let now = NOW
  const past = approvalHistory({ dir: s.dir, old: s.old, log: quiet().log, now: () => now })
  assert.equal(past.list().total, 0)
  chmodSync(s.old, 0o600)
  now += 61_000
  assert.deepEqual(past.list().approvals, oldList())
}, isRoot)

holding('a settled approval that can’t be read for a while is shown again once it can, and is never written over or deleted', s => {
  s.settle(stored())
  s.files.takeOut('1-push')
  const path = join(settledIn(s.dir), '1-push.json')
  const text = readFileSync(path, 'utf8')
  let now = NOW
  const past = approvalHistory({ dir: s.dir, old: s.old, log: quiet().log, now: () => now })
  chmodSync(path, 0o000)
  assert.equal(past.list().total, 0)
  s.writeOld([settled({ id: '1-push', ...failed(10) })])
  past.list()
  assert.throws(() => fileStore(settledIn(s.dir)).takeOut('1-push'), /EACCES/)
  chmodSync(path, 0o600)
  assert.equal(readFileSync(path, 'utf8'), text)
  now += 61_000
  assert.deepEqual(past.list().approvals.map(e => e.outcome), ['done', 'failed'])
}, isRoot)

holding('without an old list, what settled before there was a history is in it', s => {
  s.files.save(stored())
  s.files.save(stored({ id: '2-push', status: 'pending' }))
  const open = () => approvalHistory({ dir: s.dir, old: join(s.dir, 'none.json'), log: quiet().log, tryOf: p => settledOf(p, 'auto', x => summary(x, [])) })
  for (const h of [open(), open()]) assert.deepEqual(h.list().approvals.map(e => [e.id, e.by]), [['1-push', 'auto']])
})

holding('a broken or tampered old list reads as what is still good in it', s => {
  s.writeOld('not json')
  assert.equal(s.open().list().total, 0)
  s.writeOld([null, { id: 'x' }, { id: 'y', outcome: 'done', settledAt: NOW, by: 'root', work: 3, commits: [1], body: {} }])
  const { approvals } = s.open().list()
  assert.deepEqual(approvals.map(e => [e.id, e.by, e.body, e.commits, e.work.mr]), [['y', 'user', '', [], null]])
})
