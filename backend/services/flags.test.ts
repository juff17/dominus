import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { gitAsync } from './diff.ts'
import { checkOf, headReader, reviewOf, saveCheck, sigsOf, takeCheck, worktreeLines } from './flags.ts'
import { sigOf } from './viewed.ts'

const dirs: string[] = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

const temp = (name: string): string => {
  const dir = mkdtempSync(join(tmpdir(), name))
  dirs.push(dir)
  return dir
}

const CAN = ['import x', '', 'export function canRefund() {', "  if (!admin && role !== 'owner') return false", '  return order.tenantId === s.tenantId', '}'].join('\n')

test('takeCheck keeps flags on files in the diff and names every entry it ignores', async () => {
  const root = temp('flags-take-')
  writeFileSync(join(root, 'can.ts'), `${CAN}\n`)
  writeFileSync(join(root, 'package-lock.json'), '{}\n')
  const taken = await takeCheck(
    {
      flags: [
        { path: 'can.ts', start: 4, end: 5, kind: 'auth', why: ' Every tenant admin can refund now ' },
        { path: 'can.ts', start: 6, kind: 'unsure', why: 'Kept the brace' },
        { path: 'elsewhere.ts', start: 1, kind: 'auth', why: 'Not in the diff' },
        { path: 'can.ts', start: 5, end: 9, kind: 'auth', why: 'Past the end' },
        { path: 'can.ts', start: 3, end: 2, kind: 'auth', why: 'Backwards' },
        { path: 'can.ts', kind: 'scary', why: 'Unknown kind' },
        { path: 'can.ts', kind: 'rule', why: '' },
        'not an object',
      ],
      apart: [{ path: 'package-lock.json', why: 'Lockfile' }, { path: 'can.ts', start: 1, end: 1, why: 'Imports only' }],
    },
    new Set(['can.ts', 'package-lock.json']),
    worktreeLines(root),
  )
  assert.deepEqual(
    taken.flags.map(f => [f.path, f.start, f.end, f.kind, f.why, f.text]),
    [
      ['can.ts', 4, 5, 'auth', 'Every tenant admin can refund now', "  if (!admin && role !== 'owner') return false\n  return order.tenantId === s.tenantId"],
      ['can.ts', 6, 6, 'unsure', 'Kept the brace', '}'],
    ],
  )
  assert.deepEqual(taken.apart, [{ path: 'package-lock.json', why: 'Lockfile' }, { path: 'can.ts', start: 1, end: 1, why: 'Imports only' }])
  assert.deepEqual(taken.ignored, [
    "flags[2]: elsewhere.ts isn't in your diff",
    'flags[3]: can.ts has only 6 lines',
    'flags[4]: start and end must be line numbers, end not before start',
    'flags[5]: kind must be one of auth, data, contract, concurrency, errors, rule, unsure, conflict, other',
    'flags[6]: why is missing',
    'flags[7]: not an object',
  ])
})

test('a malformed request keeps nothing and breaks nothing', async () => {
  const taken = await takeCheck({ flags: 'all of it', apart: { path: 'x' } }, new Set(['x']), async () => ['a'])
  assert.deepEqual(taken, { flags: [], apart: [], ignored: ['flags: not a list', 'apart: not a list'] })
})

test('a stored check reads back, and a broken file reads as no check', () => {
  const dir = temp('flags-store-')
  saveCheck(dir, 's1', { at: 5, files: { 'a.ts': 'file:1' }, flags: [{ path: 'a.ts', start: 1, end: 2, kind: 'data', why: 'w', text: 'x' }], apart: [] })
  const c = checkOf(dir, 's1')
  assert.deepEqual(c && { ...c, files: { ...c.files } }, { at: 5, files: { 'a.ts': 'file:1' }, flags: [{ path: 'a.ts', start: 1, end: 2, kind: 'data', why: 'w', text: 'x' }], apart: [] })
  writeFileSync(join(dir, 's2.json'), '{oops')
  assert.equal(checkOf(dir, 's2'), null)
  assert.equal(checkOf(dir, 'nobody'), null)
})

test('reviewOf: unchecked without a check, current while a file is the same, out of date once its flagged lines change', async () => {
  const root = temp('flags-review-')
  writeFileSync(join(root, 'can.ts'), `${CAN}\n`)
  writeFileSync(join(root, 'b.ts'), 'b\n')
  const lines = worktreeLines(root)
  const sig = (p: string) => sigOf(root, p)
  const none = await reviewOf(null, [{ path: 'can.ts' }], sig, lines)
  assert.deepEqual(none.review, { checkedAt: null })
  assert.deepEqual(none.files.get('can.ts'), { isChecked: false, flags: [], apart: [] })

  const taken = await takeCheck({ flags: [{ path: 'can.ts', start: 4, end: 5, kind: 'auth', why: 'Admins' }], apart: [{ path: 'can.ts', start: 1, why: 'Imports only' }] }, new Set(['can.ts', 'b.ts']), lines)
  const check = { at: 9, files: await sigsOf(root, ['can.ts', 'b.ts']), flags: taken.flags, apart: taken.apart }

  const now = await reviewOf(check, [{ path: 'can.ts' }, { path: 'b.ts' }, { path: 'new.ts' }], sig, lines)
  assert.deepEqual(now.review, { checkedAt: 9 })
  assert.deepEqual(now.files.get('can.ts'), { isChecked: true, flags: [{ id: now.files.get('can.ts')?.flags[0].id, start: 4, end: 5, kind: 'auth', why: 'Admins', isStale: false, isReviewed: false }], apart: [{ start: 1, end: 1, why: 'Imports only' }] })
  assert.deepEqual(now.files.get('b.ts'), { isChecked: true, flags: [], apart: [] })
  assert.equal(now.files.get('new.ts')?.isChecked, false)

  writeFileSync(join(root, 'can.ts'), `extra line\n${CAN}\n`)
  const moved = await reviewOf(check, [{ path: 'can.ts' }], sig, lines)
  assert.equal(moved.files.get('can.ts')?.isChecked, false)
  assert.equal(moved.files.get('can.ts')?.flags[0].isStale, true)
  assert.deepEqual(moved.files.get('can.ts')?.apart, [])

  writeFileSync(join(root, 'can.ts'), `${CAN}\n// a later line\n`)
  const below = await reviewOf(check, [{ path: 'can.ts' }], sig, lines)
  assert.equal(below.files.get('can.ts')?.isChecked, false)
  assert.equal(below.files.get('can.ts')?.flags[0].isStale, false)
})

test("headReader reads a file as a commit holds it, with the same fingerprint as the worktree's", async () => {
  const root = temp('flags-head-')
  const git = (...a: string[]) => {
    const r = spawnSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  git('init', '-q', '-b', 'main')
  writeFileSync(join(root, 'can.ts'), `${CAN}\n`)
  git('add', '.')
  git('commit', '-qm', 'Start')
  const head = git('rev-parse', 'HEAD')
  const was = await sigOf(root, 'can.ts')
  writeFileSync(join(root, 'can.ts'), 'changed after the commit\n')
  const r = headReader(gitAsync, root, head)
  assert.equal(await r.sig('can.ts'), was)
  assert.equal((await r.lines('can.ts'))?.[2], 'export function canRefund() {')
  assert.equal(await r.sig('missing.ts'), 'gone')
  assert.equal(await r.lines('missing.ts'), null)
})
