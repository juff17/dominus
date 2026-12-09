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
import { comment, commentLink, excerpt, general, keptLine } from './review.ts'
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
  const b = box({ 'repos/u/gad/pulls/91': { head: { sha: 'abc1234def', ref: 'TB-39-fix-auth' } } })
  const body = '[nit] Use `Car.Ferrari`.'
  const p = await b.propose({ prUrl: URL, path: 'src/auth.py', line: 42, body })
  // Its subject is the ticket in the PR's branch, read from the forge.
  assert.deepEqual([p.kind, p.title, p.subject, p.action, p.detail, p.where, p.body], ['comment', 'TB-39 · Comment: src/auth.py:42', 'TB-39', 'Comment', 'src/auth.py:42', 'gad #91', body])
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
  // One JSON body with position an object: glab's -f 'position[x]=v' would
  // send flat keys GitLab ignores, posting a plain comment off the diff.
  const [post] = b.forge.posts()
  assert.deepEqual(post.fields, {})
  assert.deepEqual(post.json, {
    body: 'Off by one?',
    position: { position_type: 'text', base_sha: 'b1', start_sha: 's1', head_sha: 'h1', new_path: 'a.py', old_path: 'a.py', new_line: 7 },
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
  const position = (b.forge.posts()[0].json as { position: Record<string, unknown> }).position
  assert.deepEqual(
    ['old_path', 'new_path', 'old_line', 'new_line'].map(k => position[k]),
    ['old.py', 'a.py', 12, 15],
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

test('commentLink: the line in the PR diff on GitHub, the file or kept line in the MR diff on GitLab', () => {
  const sha256 = createHash('sha256').update('src/a.py').digest('hex')
  const sha1 = createHash('sha1').update('src/a.py').digest('hex')
  assert.equal(commentLink({ pr: { url: `${URL}/files` }, comment: { path: 'src/a.py', line: 4, side: 'RIGHT' } }), `${URL}/files#diff-${sha256}R4`)
  assert.equal(commentLink({ pr: { url: URL }, comment: { path: 'src/a.py', line: 4, side: 'LEFT' } }), `${URL}/files#diff-${sha256}L4`)
  assert.equal(commentLink({ pr: { url: GL_URL }, comment: { path: 'src/a.py', line: 4, side: 'RIGHT' } }), `${GL_URL}/diffs#${sha1}`)
  assert.equal(commentLink({ pr: { url: GL_URL }, comment: { path: 'old.py', new_path: 'src/a.py', line: 4, side: 'RIGHT', lines: [2, 4] } }), `${GL_URL}/diffs#${sha1}_2_4`)
  assert.equal(commentLink({ pr: null, comment: { path: 'a', line: 1 } }), null)
})

test('excerpt: the comment’s line and three either side, within its hunk', () => {
  const diff = '@@ -10,4 +12,5 @@ def f():\n ctx = 1\n-old = 2\n+new = 2\n+more = 3\n keep = 4\n@@ -40,2 +43,2 @@\n far = 1\n away = 2\n'
  assert.deepEqual(excerpt(diff, 14, 'RIGHT'), [
    { old: 10, new: 12, kind: '', text: 'ctx = 1' },
    { old: 11, new: null, kind: 'del', text: 'old = 2' },
    { old: null, new: 13, kind: 'add', text: 'new = 2' },
    { old: null, new: 14, kind: 'add', text: 'more = 3', at: true },
    { old: 12, new: 15, kind: '', text: 'keep = 4' },
  ])
  assert.deepEqual(excerpt(diff, 11, 'LEFT', 1)?.map(l => [l.text, l.at ?? false]), [['ctx = 1', false], ['old = 2', true], ['new = 2', false]])
  assert.deepEqual(excerpt(diff, 44, 'RIGHT')?.map(l => l.text), ['far = 1', 'away = 2'])
  assert.equal(excerpt(diff, 30, 'RIGHT'), null)
})

test('a comment keeps the lines around it, from the PR’s patch or the MR’s diff', async () => {
  const patch = '@@ -1,2 +1,3 @@\n a\n+b\n c\n'
  const gh = box({ 'repos/u/gad/pulls/91': { head: { sha: 'abc' } }, 'repos/u/gad/pulls/91/files?per_page=100&page=1': [{ filename: 'x.py', patch }] })
  const p = await gh.propose({ prUrl: URL, path: 'x.py', line: 2, body: 'Why b?' })
  assert.deepEqual((p.comment as { around: unknown[] }).around.map(l => (l as { text: string }).text), ['a', 'b', 'c'])
  const read = { base_sha: 'b1', start_sha: 's1', head_sha: 'h1' }
  const gl = box({ [MR]: { sha: 'h1', diff_refs: read }, [`${MR}/diffs?per_page=100&page=1`]: [{ old_path: 'x.py', new_path: 'x.py', diff: patch }] })
  const q = await gl.propose({ prUrl: GL_URL, path: 'x.py', line: 2, body: 'Why b?' })
  assert.deepEqual((q.comment as { around: { at?: true }[] }).around.map(l => l.at ?? false), [false, true, false])
})

// ------------------------------------------------------------ general

function generalBox(routes: Record<string, unknown> = {}) {
  const forge = fakeForge(routes)
  const exec = execWith(forge)
  const cx: ProposeCx = { exec, fetch: noFetch, settings: {}, history: () => [], env: {} }
  const propose = async (req: Record<string, unknown>): Promise<Stored> => ({ ...(await general.build({ kind: 'general', ...req }, who, cx)), id: 'p2', status: 'pending', at: 1, session: who.session }) as Stored
  const approve = (p: Stored) => general.run(p, { exec, fetch: noFetch, clock: clock(), env: {} })
  return { forge, propose, approve }
}

test('a general comment waits, then posts on the PR’s conversation as edited, asking nothing of the forge before', async () => {
  const b = generalBox()
  const body = 'No test covers the retry path this adds.'
  const p = await b.propose({ prUrl: URL, body, context: 'src/sync.ts:40-60 has no test.' })
  assert.deepEqual([p.kind, p.title, p.where, p.body, p.context, p.key], ['general', 'Comment on the PR', 'gad #91', body, 'src/sync.ts:40-60 has no test.', `general:${digest(body)}`])
  assert.equal(general.isEditable, true)
  assert.deepEqual(b.forge.posts(), [], 'nothing posted before approval')
  assert.deepEqual(await b.approve({ ...p, body: 'Add a test for the retry path.' }), { message: 'Posted the comment on u/gad#91' })
  const [post] = b.forge.posts()
  assert.equal(post.path, 'repos/u/gad/issues/91/comments')
  assert.equal(post.fields.body, 'Add a test for the retry path.')
})

test('a general comment on an MR posts as a note on it', async () => {
  const b = generalBox()
  const p = await b.propose({ prUrl: GL_URL, body: 'Should archived projects show here?' })
  assert.equal(p.title, 'Comment on the MR')
  await b.approve(p)
  const [post] = b.forge.posts()
  assert.deepEqual([post.cli, post.path, post.fields.body], ['glab', `${MR}/notes`, 'Should archived projects show here?'])
})

test('a general comment needs a PR link and a body', async () => {
  const b = generalBox()
  await assert.rejects(b.propose({ prUrl: URL, body: '  ' }), (e: unknown) => e instanceof ProposeError && e.field === 'body')
  await assert.rejects(b.propose({ body: 'x' }), ProposeError)
  await assert.rejects(b.propose({ prUrl: URL, body: 'x', context: 3 }), (e: unknown) => e instanceof ProposeError && e.field === 'context')
})
