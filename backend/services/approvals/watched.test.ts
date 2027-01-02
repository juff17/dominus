import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { LockHeld } from '../../core/lock.ts'
import { type Store, fileStore } from './engine.ts'
import { type Withdrawal, babysits, watched } from './watched.ts'

test('a sweep skips a file not named for its id, so it never removes another proposal’s file', t => {
  const why = 'A sweep removed a proposal file other than the one it read. Skip any file whose name isn’t <id>.json, so a dismiss or sweep can’t remove another file.'
  const dir = mkdtempSync(join(tmpdir(), 'watched-sweep-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const theirs = { id: 'b', kind: 'reply', status: 'pending', pr: { key: 'h/o/r#2' } }
  writeFileSync(join(dir, 'a.json'), JSON.stringify({ ...theirs, pr: { key: 'h/o/r#1' } }))
  writeFileSync(join(dir, 'b.json'), JSON.stringify(theirs))
  writeFileSync(join(dir, 'copy.json'), JSON.stringify({ ...theirs, title: 'Reply', session: 's', status: 'done' }))
  assert.deepEqual(watched(fileStore(dir)).outcomes('h/o/r#2', 's'), [], 'an outcome of a copy was told')
  assert.deepEqual(watched(fileStore(dir)).withdraw({ what: 'everything', pr: 'h/o/r#1' }), [], why)
  assert.equal(existsSync(join(dir, 'b.json')), true, why)
})

test('an approved move and a push handed back are told to run the checks the change reaches', t => {
  const dir = mkdtempSync(join(tmpdir(), 'watched-full-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const base = { title: 'T', session: 's', pr: { key: 'h/o/r#3' }, status: 'handed', local: 'babysit-PR3' }
  writeFileSync(join(dir, 'a.json'), JSON.stringify({ ...base, id: 'a', kind: 'move', onto: 'abc', lease: 'def', result: { message: 'ok' } }))
  writeFileSync(join(dir, 'b.json'), JSON.stringify({ ...base, id: 'b', kind: 'push', result: { message: 'ok', drop: ['1234567890'] } }))
  const texts = watched(fileStore(dir)).outcomes('h/o/r#3', 's').map(o => o.text)
  assert.equal(texts.length, 2)
  for (const text of texts) assert.match(text, /run the checks the change reaches/)
})

const PR = 'github.com/jd/gizmo#7'
const RUNS = 'github.com/jd/gizmo/pipelines/90'
const RUNNING = { at: 1, pid: process.pid }
type Saved = Record<string, unknown> & { id: string }

function standing(t: TestContext, ...proposals: Saved[]) {
  const dir = mkdtempSync(join(tmpdir(), 'watched-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const put = (p: Saved) => writeFileSync(join(dir, `${p.id}.json`), JSON.stringify({ kind: 'retry', title: 'Retry lint', session: 's', at: 5, status: 'pending', pr: { key: PR }, ...p }))
  proposals.forEach(put)
  const store = fileStore(dir)
  const left = () => readdirSync(dir).filter(n => n.endsWith('.json')).map(n => n.slice(0, -5)).sort()
  const read = (id: string) => JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8'))
  return { store, w: watched(store), put, left, read }
}

const saidOf = (t: TestContext, p: Record<string, unknown>) => {
  const [o, ...more] = standing(t, { id: 'a', ...p }).w.outcomes(PR, 's')
  assert.deepEqual(more, [])
  if (!o) return null
  const { seen, ...rest } = o
  assert.match(seen, /^[0-9a-f]{16}$/)
  return rest
}

test('each way a proposal ends is told in its own words, and only an approval that ran says so', t => {
  const result = { message: 'Retried lint' }
  const what = 'retry a (Retry lint)'
  assert.equal(saidOf(t, { status: 'pending' }), null)
  assert.equal(saidOf(t, { status: 'odd', result }), null)
  assert.deepEqual(saidOf(t, { status: 'done', result }), { id: 'a', text: `${what} approved: Retried lint`, ran: true })
  assert.deepEqual(saidOf(t, { status: 'done' }), { id: 'a', text: `${what} approved: `, ran: true })
  assert.deepEqual(saidOf(t, { status: 'done', result, edited: true }), { id: 'a', text: `${what} approved with the retry as the user edited it: Retried lint`, ran: true })
  assert.deepEqual(saidOf(t, { status: 'rejected', result }), { id: 'a', text: `${what} rejected by the user; keep it for the briefing`, ran: false })
  assert.deepEqual(saidOf(t, { status: 'scheduled', result }), { id: 'a', text: `${what} scheduled: Retried lint. Dominus runs it then; don't propose it again`, ran: false })
  const failed = (more: object) => saidOf(t, { status: 'failed', result: { message: 'No', ...more } })
  assert.deepEqual(failed({}), { id: 'a', text: `${what} failed: No. Work out why, fix what you can, and propose it again`, ran: false })
  assert.match(failed({ isFinal: true })?.text ?? '', /^retry a \(Retry lint\) failed: No\. It can't be tried again/)
  assert.match(failed({ isForUser: true })?.text ?? '', /failed: No\. Don't propose it again: the user checks/)
})

test('a follow that is approved goes on and one that is rejected ends, and no other kind follows', t => {
  const follow = { kind: 'follow', title: 'Follow main' }
  assert.deepEqual(saidOf(t, { ...follow, status: 'done' }), { id: 'a', text: 'follow a (Follow main) approved: this watch goes on, and its next events are about that pipeline', ran: true, follows: true })
  assert.deepEqual(saidOf(t, { ...follow, status: 'rejected' }), { id: 'a', text: 'follow a (Follow main) rejected by the user: the watch ends', ran: false, follows: false })
  assert.match(saidOf(t, { ...follow, status: 'failed' })?.text ?? '', /failed/)
})

test('a move and a push handed back have not run, and name what the session does next', t => {
  const move = saidOf(t, { kind: 'move', status: 'handed', local: 'fix', onto: 'abc', lease: 'def' })
  assert.deepEqual([move?.ran, move?.text.includes('rebase fix onto abc (git rebase --onto abc def)')], [false, true])
  const push = saidOf(t, { kind: 'push', status: 'handed', local: 'fix', result: { drop: ['1234567890', 'abcdefabcdef'] } })
  assert.deepEqual([push?.ran, push?.text.includes('approved without 1234567 abcdefa: drop those commits from fix')], [false, true])
})

test('a proposal that can’t be read says how to withdraw it, and the others are still told', t => {
  const { w } = standing(t, { id: 'a', kind: 'push', status: 'handed', result: { drop: [1] } }, { id: 'b', status: 'done' })
  const [bad, good] = w.outcomes(PR, 's')
  assert.deepEqual([bad.id, bad.ran, bad.isUnreadable], ['a', false, true])
  assert.match(bad.text, /^proposal a can't be read \(expected text for a dropped commit.*withdraw_proposal tool \(id a\)$/)
  assert.deepEqual([good.id, good.isUnreadable], ['b', undefined])
})

test('only what this session proposed on this PR is told, and nothing that runs right now', t => {
  const { w, left } = standing(t, { id: 'mine', status: 'done' }, { id: 'pr', status: 'done', pr: { key: RUNS } }, { id: 'session', status: 'done', session: 'other' }, { id: 'running', status: 'done', running: RUNNING }, { id: 'none', status: 'done', pr: null })
  assert.deepEqual(w.outcomes(PR, 's').map(o => o.id), ['mine'])
  assert.equal(left().length, 5)
})

test('what was told is removed at the next look, but not while it can still run', t => {
  const told = { reported: true, result: { message: 'x' } }
  const { w, left } = standing(t, { id: 'done', ...told, status: 'done' }, { id: 'failed', ...told, status: 'failed' }, { id: 'final', ...told, status: 'failed', result: { isFinal: true } }, { id: 'later', ...told, status: 'scheduled' })
  assert.deepEqual(w.outcomes(PR, 's'), [])
  assert.deepEqual(left(), ['failed', 'later'])
})

test('an outcome is settled once, and only as it was seen', t => {
  const s = standing(t, { id: 'done', status: 'done', result: { message: 'one' } }, { id: 'failed', status: 'failed' }, { id: 'final', status: 'failed', result: { isFinal: true } }, { id: 'later', status: 'scheduled' })
  const seen = Object.fromEntries(s.w.outcomes(PR, 's').map(o => [o.id, o.seen]))
  s.put({ id: 'done', status: 'done', result: { message: 'two' } })
  assert.equal(s.w.told('done', seen.done), false, 'its result changed since')
  const now = s.w.outcomes(PR, 's').find(o => o.id === 'done')
  assert.ok(now)
  assert.equal(s.w.told('done', now.seen), true)
  for (const id of ['failed', 'final', 'later']) assert.equal(s.w.told(id, seen[id]), true, id)
  assert.deepEqual(s.left(), ['failed', 'later'])
  assert.deepEqual([s.read('failed').reported, s.read('later').reported], [true, true])
  for (const id of ['failed', 'later', 'gone']) assert.equal(s.w.told(id, seen[id] ?? ''), false, `${id} was told before`)
  s.put({ id: 'busy', status: 'done' })
  const busy = s.w.outcomes(PR, 's').find(o => o.id === 'busy')
  assert.ok(busy)
  s.put({ id: 'busy', status: 'done', running: RUNNING })
  assert.equal(s.w.told('busy', busy.seen), false)
  assert.ok(s.left().includes('busy'))
})

test('a proposal another process holds is left alone, and any other error is not hidden', t => {
  const { store } = standing(t, { id: 'a' }, { id: 'told', status: 'done', reported: true })
  const throwing = (err: Error): Store => ({ ...store, locked: () => { throw err } })
  const held = watched(throwing(new LockHeld('a.json')))
  assert.equal(held.told('a', ''), false)
  assert.deepEqual(held.withdraw({ what: 'everything', pr: PR }), [])
  assert.deepEqual(held.outcomes(PR, 's'), [])
  const broken = watched(throwing(new Error('disk full')))
  assert.throws(() => broken.told('a', ''), /disk full/)
  assert.throws(() => broken.withdraw({ what: 'everything', pr: PR }), /disk full/)
})

const withdrawn = (t: TestContext, w: Withdrawal, proposals: Saved[], before?: number) => {
  const s = standing(t, ...proposals)
  const gone = s.w.withdraw(w, before).sort()
  assert.deepEqual(s.left(), proposals.map(p => p.id).filter(id => !gone.includes(id)).sort(), 'what it names is what it removed')
  return gone
}

test('ending a watch withdraws what still waits on its PR, and nothing else', t => {
  const all = [...['pending', 'failed', 'handed', 'scheduled', 'done', 'rejected'].map(status => ({ id: status, status })), { id: 'other', pr: { key: RUNS } }, { id: 'none', pr: null }, { id: 'open', kind: 'open' }, { id: 'running', running: RUNNING }]
  assert.deepEqual(withdrawn(t, { what: 'everything', pr: PR }, all), ['failed', 'handed', 'pending', 'scheduled'])
})

test('a withdrawal left earlier takes nothing proposed after it', t => {
  const all = [4, 5, 6].map(at => ({ id: `at-${at}`, at }))
  assert.deepEqual(withdrawn(t, { what: 'everything', pr: PR }, all, 5), ['at-4', 'at-5'])
})

test('a follow is withdrawn only while it waits', t => {
  const all = [{ id: 'follow', kind: 'follow' }, { id: 'done', kind: 'follow', status: 'done' }, { id: 'retry' }, { id: 'other', kind: 'follow', pr: { key: RUNS } }]
  assert.deepEqual(withdrawn(t, { what: 'follow', pr: PR }, all), ['follow'])
})

test('a question is withdrawn by its id until the user answers it', t => {
  const ask = (status: string) => withdrawn(t, { what: 'question', proposalId: 'a' }, [{ id: 'a', status, pr: null }, { id: 'b' }])
  assert.deepEqual(['pending', 'failed', 'done', 'rejected'].map(ask), [['a'], ['a'], [], []])
})

test('a newer commit withdraws the jobs of the older one, also those of the PR’s own pipelines', t => {
  const old = { sha: 'old', pr_number: 7 }
  const all: Saved[] = [
    { id: 'retry', job: old },
    { id: 'manual', kind: 'manual', job: old },
    { id: 'deploy', kind: 'deploy', job: old, status: 'failed' },
    { id: 'run', pr: { key: RUNS }, job: old },
    { id: 'run-other-pr', pr: { key: RUNS }, job: { ...old, pr_number: 8 } },
    { id: 'run-no-pr', pr: { key: RUNS }, job: { sha: 'old' } },
    { id: 'other-repo', pr: { key: 'github.com/jd/app/pipelines/90' }, job: old },
    { id: 'other-pr', pr: { key: 'github.com/jd/gizmo#8' }, job: old },
    { id: 'current', job: { sha: 'new' } },
    { id: 'no-sha', job: { sha: '' } },
    { id: 'odd-sha', job: { sha: 1 } },
    { id: 'no-job' },
    { id: 'handed', job: old, status: 'handed' },
    { id: 'done', job: old, status: 'done' },
    { id: 'push', kind: 'push', job: old },
  ]
  assert.deepEqual(withdrawn(t, { what: 'older', pr: PR, head: 'new' }, all), ['deploy', 'manual', 'retry', 'run'])
  assert.deepEqual(withdrawn(t, { what: 'older', pr: '#7', head: 'new' }, [{ id: 'run', pr: { key: '/pipelines/90' }, job: old }]), [], 'a PR with no repo owns no pipeline')
})

test('a watcher’s own proposals are told by their script, or by their kind when they name none', () => {
  assert.equal(babysits({ script: '/x/pr-babysit/scripts/watch.ts', kind: 'open' }), true)
  assert.equal(babysits({ script: '/x/review/scripts/post.ts', kind: 'push' }), false)
  assert.deepEqual(['reply', 'push', 'retry', 'manual', 'deploy', 'move', 'follow', 'open', 'jira', 1].map(kind => babysits({ kind })), [true, true, true, true, true, true, true, false, false, false])
})

test('a watcher is told what became of a proposal its agent made before a /clear, and not another agent’s', t => {
  const dir = mkdtempSync(join(tmpdir(), 'watched-cleared-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const session of ['s-1', 's-2', 's-9']) writeFileSync(join(dir, `${session}.json`), JSON.stringify({ id: session, kind: 'reply', title: 'T', session, pr: { key: 'h/o/r#4' }, status: 'rejected' }))
  assert.deepEqual(watched(fileStore(dir)).outcomes('h/o/r#4', ['s-1', 's-2']).map(o => o.id).sort(), ['s-1', 's-2'])
})
