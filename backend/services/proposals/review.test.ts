// review's comment kind: a reviewer's comment posts on its line, at the
// version of the diff it was read on, only once approved. gh and glab are a
// fake (tests/fixtures/proposals/fake-forge.ts). Ported from the review
// cases of the dominus plugin's test_skill_approvals.py.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { clock, execWith, fakeForge } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { comment, keptLine } from './review.ts'
import type { Fetch, ProposeCx, Stored } from './types.ts'
import { ProposeError } from './types.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-review-'))

const URL = 'https://github.com/u/gad/pull/91'
const GL_URL = 'https://gitlab.com/g/gad/-/merge_requests/5'
const MR = 'projects/g%2Fgad/merge_requests/5'
const who = { session: 'review-91', pane: '', tmux: '' }

const noFetch: Fetch = async () => {
  throw new Error('nothing here fetches')
}

function box(routes: Record<string, unknown>) {
  const forge = fakeForge(routes)
  const exec = execWith(forge)
  const cx: ProposeCx = { exec, fetch: noFetch, settings: {}, history: () => [], env: {} }
  const propose = async (req: Record<string, unknown>): Promise<Stored> => ({ ...(await comment.build({ kind: 'comment', ...req }, who, cx)), id: 'p1', status: 'pending', at: 1, session: who.session }) as Stored
  const approve = (p: Stored) => comment.run(p, { exec, fetch: noFetch, clock: clock(), env: {} })
  return { forge, propose, approve }
}

const digest = (body: string): string => createHash('sha256').update(body).digest('hex').slice(0, 12)

test('a comment waits, then posts on its line at the head it was read on, as edited', async () => {
  const b = box({ 'repos/u/gad/pulls/91': { head: { sha: 'abc1234def' } } })
  const body = '[nit] Use `Car.Ferrari`.'
  const p = await b.propose({ prUrl: URL, path: 'src/auth.py', line: 42, body })
  assert.deepEqual([p.kind, p.title, p.where, p.body], ['comment', 'Comment on src/auth.py:42', 'gad #91', body])
  assert.deepEqual(p.comment, { path: 'src/auth.py', line: 42, side: 'RIGHT', sha: 'abc1234def' })
  assert.equal(p.key, `comment:RIGHT:src/auth.py:42:${digest(body)}`)
  assert.equal(comment.isEditable, true)
  assert.deepEqual(b.forge.posts(), [], 'nothing posted before approval')
  const edited = "[nit] `Car.Ferrari`, not `'ferrari'`."
  assert.deepEqual(await b.approve({ ...p, body: edited }), { message: 'Posted the comment on src/auth.py:42' })
  const [post] = b.forge.posts()
  assert.equal(post.path, 'repos/u/gad/pulls/91/comments')
  assert.deepEqual(post.argv.slice(6), ['-f', `body=${edited}`, '-f', 'commit_id=abc1234def', '-f', 'path=src/auth.py', '-f', 'side=RIGHT', '-F', 'line=42'])
})

test('side old is the old file’s line', async () => {
  const b = box({ 'repos/u/gad/pulls/91': { head: { sha: 'abc' } } })
  const p = await b.propose({ prUrl: URL, path: 'a.py', line: 3, side: 'old', body: 'Why gone?' })
  assert.equal((p.comment as Record<string, unknown>).side, 'LEFT')
  assert.match(p.key, /^comment:LEFT:a\.py:3:/)
})

test('a GitLab comment posts on the diff it was read on, not the newest', async () => {
  const read = { base_sha: 'b1', start_sha: 's1', head_sha: 'h1' }
  const b = box({ [MR]: { sha: 'h1', diff_refs: read } })
  const p = await b.propose({ prUrl: GL_URL, path: 'a.py', line: 7, body: 'Off by one?' })
  assert.deepEqual(p.comment, { path: 'a.py', line: 7, side: 'RIGHT', sha: 'h1', refs: read })
  // The author pushes before the user approves.
  b.forge.serve({ [MR]: { sha: 'h2', diff_refs: { base_sha: 'b1', start_sha: 's1', head_sha: 'h2' } } })
  b.forge.reset()
  await b.approve(p)
  assert.deepEqual(b.forge.paths(), [['glab', 'POST', `${MR}/discussions`]])
  assert.deepEqual(b.forge.posts()[0].fields, {
    body: 'Off by one?',
    'position[position_type]': 'text',
    'position[base_sha]': 'b1',
    'position[start_sha]': 's1',
    'position[head_sha]': 'h1',
    'position[new_path]': 'a.py',
    'position[old_path]': 'a.py',
    'position[new_line]': '7',
  })
})

test('a GitLab comment on a kept line names both its lines and a renamed file’s old path', async () => {
  const read = { base_sha: 'b1', start_sha: 's1', head_sha: 'h1' }
  const diff = '@@ -10,4 +12,5 @@ def f():\n ctx = 1\n-old = 2\n+new = 2\n+more = 3\n keep = 4\n'
  const b = box({ [MR]: { sha: 'h1', diff_refs: read }, [`${MR}/diffs?per_page=100&page=1`]: [{ old_path: 'old.py', new_path: 'a.py', diff }] })
  const p = await b.propose({ prUrl: GL_URL, path: 'a.py', line: 15, body: 'Why keep this?' })
  const c = p.comment as Record<string, unknown>
  assert.deepEqual([c.lines, c.old_path, c.new_path], [[12, 15], 'old.py', 'a.py'], 'keep = 4: old line 12, new line 15')
  await b.approve(p)
  const fields = b.forge.posts()[0].fields
  assert.deepEqual(
    ['position[old_path]', 'position[new_path]', 'position[old_line]', 'position[new_line]'].map(k => fields[k]),
    ['old.py', 'a.py', '12', '15'],
  )
  // No /diffs (a GitLab before 15.7): proposed as before, on the line alone.
  b.forge.serve({ [`${MR}/diffs?per_page=100&page=1`]: { _exit: 1, _stderr: 'HTTP 404: Not Found' } })
  const q = await b.propose({ prUrl: GL_URL, path: 'a.py', line: 15, body: 'Still fine?' })
  assert.equal('lines' in (q.comment as Record<string, unknown>), false)
  // A file the diff doesn't hold: nothing more than the line.
  b.forge.serve({ [`${MR}/diffs?per_page=100&page=1`]: [{ old_path: 'b.py', new_path: 'b.py', diff }] })
  assert.deepEqual(Object.keys((await b.propose({ prUrl: GL_URL, path: 'a.py', line: 15, body: 'x' })).comment as object).sort(), ['line', 'path', 'refs', 'sha', 'side'])
})

test('keptLine: an added line is on the new side alone, a kept one has both', () => {
  const diff = '@@ -10,4 +12,5 @@ def f():\n ctx = 1\n-old = 2\n+new = 2\n+more = 3\n keep = 4\n'
  assert.equal(keptLine(diff, 13, 'RIGHT'), null)
  assert.deepEqual(keptLine(diff, 10, 'LEFT'), [10, 12])
  assert.deepEqual(keptLine(diff, 15, 'RIGHT'), [12, 15])
  assert.equal(keptLine(diff, 99, 'RIGHT'), null)
  assert.equal(keptLine(' no hunk yet\n', 1, 'RIGHT'), null)
})

test('a comment carries its context for the user, never posted, and new context still replaces it', async () => {
  const b = box({ 'repos/u/gad/pulls/91': { head: { sha: 'abc' } } })
  const context = 'src/api.ts:12 calls this without the lock; see https://x.dev/locks.'
  const p = await b.propose({ prUrl: URL, path: 'a.py', line: 3, body: 'Lock this?', context })
  assert.equal(p.context, context)
  const plain = await b.propose({ prUrl: URL, path: 'a.py', line: 3, body: 'Lock this?' })
  assert.equal('context' in plain, false)
  assert.equal(p.key, plain.key, 'the context is not part of what replaces a comment')
  await b.approve(p)
  assert.deepEqual(b.forge.posts()[0].argv.slice(6, 8), ['-f', 'body=Lock this?'])
  assert.equal(JSON.stringify(b.forge.posts()).includes('x.dev/locks'), false, 'the context is not posted')
  await assert.rejects(b.propose({ prUrl: URL, path: 'a.py', line: 3, body: 'x', context: 7 }), (e: unknown) => e instanceof ProposeError && e.field === 'context')
})

test('two comments on one line are two proposals; the same one again replaces the first', async () => {
  const b = box({ 'repos/u/gad/pulls/91': { head: { sha: 'abc' } } })
  const key = async (body: string) => (await b.propose({ prUrl: URL, path: 'a.py', line: 3, body })).key
  const [first, second, again] = [await key('Name this.'), await key('And test it.'), await key('Name this.')]
  assert.notEqual(first, second)
  assert.equal(first, again)
})

test('a comment needs its place', async () => {
  const b = box({ 'repos/u/gad/pulls/91': { head: { sha: 'abc' } } })
  const refused = (field: string) => (e: unknown) => e instanceof ProposeError && e.status === 422 && e.type === 'invalid' && e.field === field
  await assert.rejects(b.propose({ prUrl: URL, path: 'src/auth.py', body: 'x' }), refused('line'))
  await assert.rejects(b.propose({ prUrl: URL, path: 'a.py', line: 0, body: 'x' }), refused('line'))
  await assert.rejects(b.propose({ prUrl: URL, path: 'a.py', line: 2.5, body: 'x' }), refused('line'))
  await assert.rejects(b.propose({ prUrl: URL, path: 'a.py', line: 3, side: 'UP', body: 'x' }), refused('side'))
  await assert.rejects(b.propose({ prUrl: URL, path: 'a.py', line: 3 }), refused('body'))
  await assert.rejects(b.propose({ prUrl: URL, line: 3, body: 'x' }), refused('path'))
  await assert.rejects(b.propose({ path: 'a.py', line: 3, body: 'x' }), refused('prUrl'))
  assert.deepEqual(b.forge.calls, [], 'nothing asked of the forge for a bad request')
})

test('a GitLab MR with no diff refs yet is not proposed', async () => {
  const b = box({ [MR]: { sha: 'h1', diff_refs: { base_sha: 'b1', start_sha: null, head_sha: 'h1' } } })
  await assert.rejects(b.propose({ prUrl: GL_URL, path: 'a.py', line: 1, body: 'x' }), (e: unknown) => e instanceof ProposeError && e.type === 'forge-failed' && /no diff refs/.test(e.message))
})

test('a proposal that names no version of the diff is not posted', async () => {
  const b = box({})
  const p = { id: 'p1', kind: 'comment', status: 'pending', at: 1, session: 's', title: '', key: '', body: 'x', comment: { path: 'a.py', line: 1, side: 'RIGHT' }, pr: { key: 'gitlab.com/g/gad#5', url: GL_URL, number: 5, forge: 'gitlab', repo: 'gad', ref: '!5' } }
  await assert.rejects(b.approve(p), /names no version of the MR's diff/)
  assert.deepEqual(b.forge.posts(), [])
})
