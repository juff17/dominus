import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { git } from '../../../tests/fixtures/proposals/fake-forge.ts'
import type { Agent } from '../../agents/classify.ts'
import type { Proposal } from '../../agents/proposals.ts'
import type { Context } from '../../server/context.ts'

const TMP = mkdtempSync(join(tmpdir(), 'proposal-diff-'))
const SETTINGS = join(TMP, 'settings.json')
process.env.XDG_RUNTIME_DIR = TMP
process.env.XDG_STATE_HOME = TMP
process.env.AGENT_HUB_SETTINGS = SETTINGS
after(() => rmSync(TMP, { recursive: true, force: true }))

const diff = await import('./proposal-diff.ts')
const { FLAGS } = await import('../../core/paths.ts')
const { saveCheck } = await import('./diffs/flags.ts')
const { sigOf } = await import('./diffs/viewed.ts')
const { Problem } = await import('../../server/http.ts')

const write = (dir: string, file: string, lines: string[]) => writeFileSync(join(dir, file), `${lines.join('\n')}\n`)
const LONG = Array.from({ length: 40 }, (_, i) => `line ${i}`)

function repo() {
  const dir = mkdtempSync(join(TMP, 'repo-'))
  git(dir, 'init', '-q', '-b', 'main')
  write(dir, 'a.ts', LONG)
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'Start')
  const first = git(dir, 'rev-parse', 'HEAD')
  write(dir, 'base.ts', ['base'])
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'Base')
  const base = git(dir, 'rev-parse', 'HEAD')
  git(dir, 'update-ref', 'refs/remotes/origin/main', base)
  git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  git(dir, 'switch', '-qc', 'work')
  write(dir, 'a.ts', ['changed', ...LONG.slice(1)])
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'Work')
  return { dir, first, base, head: git(dir, 'rev-parse', 'HEAD') }
}

const proposal = (more: Partial<Proposal>): Proposal => ({ id: 'p1', kind: 'push', status: 'pending', ...more })
const problem = (type: string) => (e: unknown) => e instanceof Problem && e.status === 422 && e.type === type
const pathsOf = (d: unknown): string[] => (d as { files: { path: string }[] }).files.map(f => f.path)
const textOf = (d: unknown): string => JSON.stringify(d)

test('a new PR’s diff is read again only while it still waits', () => {
  const live = (kind: string, status: string) => diff.isLive(proposal({ kind, status: status as Proposal['status'] }))
  assert.deepEqual([live('open', 'pending'), live('open', 'failed'), live('open', 'handed'), live('push', 'pending'), live('push', 'failed')], [true, true, false, false, false])
})

test('a push’s diff runs from its lease to its head, one file of it around the change or whole', async () => {
  const r = repo()
  const p = proposal({ worktree: r.dir, lease: r.first, head: r.head, from: r.base })
  assert.deepEqual(pathsOf(await diff.wholeDiff(p)), ['a.ts', 'base.ts'])
  const part = textOf(await diff.wholeDiff(p, 'a.ts'))
  assert.ok(part.includes('+changed') && !part.includes('line 30'), part)
  assert.ok(textOf(await diff.wholeDiff(p, 'a.ts', true)).includes('line 30'))
  assert.ok(!textOf(await diff.pushDiff(p, r.first, r.head, 'a.ts')).includes('line 30'))
})

test('a diff that names no folder or commit is refused, and so is one git can’t read', async () => {
  const r = repo()
  const p = proposal({ worktree: r.dir })
  await assert.rejects(diff.pushDiff(proposal({}), r.base, r.head), problem('no-diff'))
  await assert.rejects(diff.pushDiff(p, '', r.head), problem('no-diff'))
  await assert.rejects(diff.pushDiff(p, r.base, ''), problem('no-diff'))
  await assert.rejects(diff.wholeDiff(p), problem('no-diff'))
  await assert.rejects(diff.pushDiff(p, '0'.repeat(40), r.head), problem('git-failed'))
})

test('a new PR that waits is compared with where its base is now, and a settled one with where it was', async () => {
  const r = repo()
  const p = { id: 'open-1', kind: 'open', worktree: r.dir, remote: 'origin', base: 'main', from: r.first, head: r.head, lease: r.head }
  assert.deepEqual(pathsOf(await diff.wholeDiff(proposal(p))), ['a.ts'])
  assert.deepEqual(pathsOf(await diff.wholeDiff(proposal({ ...p, status: 'handed' }))), ['a.ts', 'base.ts'])
  assert.deepEqual(pathsOf(await diff.wholeDiff(proposal({ ...p, base: 'gone' }))), ['a.ts', 'base.ts'], 'a base that can’t be read leaves the one it was proposed on')
})

test('two reads at once ask git for the base once, a later one asks again, and another head is its own', async t => {
  const r = repo()
  const { exec } = diff.git
  let asked = 0
  t.mock.method(diff.git, 'exec', (...a: Parameters<typeof exec>) => {
    if (a[0].includes('merge-base')) asked++
    return exec(...a)
  })
  const p = proposal({ id: 'open-2', kind: 'open', worktree: r.dir, remote: 'origin', base: 'main', from: r.first, head: r.head })
  await Promise.all([diff.wholeDiff(p), diff.wholeDiff(p)])
  assert.equal(asked, 1)
  await diff.wholeDiff(p)
  assert.equal(asked, 2)
  const [now, before] = await Promise.all([diff.wholeDiff(p), diff.wholeDiff({ ...p, head: r.base })])
  assert.equal(asked, 4)
  assert.deepEqual([pathsOf(now), pathsOf(before)], [['a.ts'], []])
})

test('an approval’s Viewed marks and flags are those of its agent, also once that was cleared, or of the session that is gone', () => {
  const marker = (p: Partial<Proposal>, ...agents: Partial<Agent>[]) => {
    const { id, formerIds } = diff.markerOf({ id: 'p', kind: 'push', status: 'pending', ...p } as Proposal, { agents: () => agents as Agent[] })
    return [id, ...(formerIds ?? [])]
  }
  const tab = { pane: '%4' } as Agent['pane']
  assert.deepEqual(marker({ claude_session: 's-1' }, { id: 's-1' }), ['s-1'])
  assert.deepEqual(marker({ claude_session: 's-1' }, { id: 's-2', formerIds: ['s-1'] }), ['s-2', 's-1'])
  assert.deepEqual(marker({ claude_session: 's-1' }), ['s-1'])
  assert.deepEqual(marker({ pane: '%4' }, { id: 's-3', pane: tab }), ['s-3'])
  assert.deepEqual(marker({}), [''])
})

test('the flags an agent left are shown on a push, and a file the base brought needs no look', async () => {
  const r = repo()
  const files = [{ path: 'a.ts' }, { path: 'base.ts' }]
  const flag = { path: 'a.ts', start: 1, end: 1, kind: 'auth', why: 'Check who may' }
  saveCheck(FLAGS, 's-1', { at: 5, files: { 'a.ts': await sigOf(r.dir, 'a.ts') }, flags: [flag] } as Parameters<typeof saveCheck>[2])
  const p = proposal({ worktree: r.dir, head: r.head })
  const review = (id: string, more: Partial<Proposal> = {}, same: ReadonlyMap<string, string> = new Map()) => diff.pushReview({ ...p, ...more }, id, files, same)

  writeFileSync(SETTINGS, JSON.stringify({ 'approvals.flags': false }))
  assert.deepEqual(await review('s-1'), { review: null, files })
  writeFileSync(SETTINGS, JSON.stringify({ 'approvals.flags': true }))
  assert.deepEqual(await review(''), { review: null, files })
  assert.deepEqual(await review('s-1', { worktree: join(TMP, 'none') }), { review: null, files })

  const seen = async (...a: Parameters<typeof review>) => {
    const got = await review(...a)
    return [got.review?.checkedAt, ...got.files.map(f => ('review' in f && f.review ? [f.review.isChecked, f.review.flags.length] : null))]
  }
  assert.deepEqual(await seen('s-1'), [5, [true, 1], [true, 0]])
  assert.deepEqual(await seen('s-1', { kind: 'open' }), [5, [true, 1], [false, 0]], 'a new PR has no file from its base')

  write(r.dir, 'a.ts', ['moved on'])
  assert.deepEqual(await seen('s-1'), [5, [true, 1], [true, 0]], 'what is pushed is read from its commit')
  assert.deepEqual((await seen('s-1', {}, new Map([['a.ts', 'x']])))[1], [false, 1], 'what is the same in the folder is read there')
})
