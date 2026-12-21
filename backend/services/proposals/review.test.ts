import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { clock, execWith, fakeForge } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { engine, fileStore, realClock } from './engine.ts'
import { jira } from './jira.ts'
import { comment, commentLink, excerpt, general, keptLine } from './review.ts'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'
import type { Fetch, ProposeCx, Stored } from './types.ts'
import { ProposeError } from './types.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-review-'))

const URL = 'https://github.com/u/gad/pull/91'
const GL_URL = 'https://gitlab.com/g/gad/-/merge_requests/5'
const GL_PR = 'projects/g%2Fgad/merge_requests/5'
const who = { session: 'review-91', pane: '', tmux: '' }

const noFetch: Fetch = async () => {
  throw new Error('nothing here fetches')
}

function box(routes: Record<string, unknown>) {
  const forge = fakeForge(routes)
  const exec = execWith(forge)
  const cx: ProposeCx = { exec, fetch: noFetch, history: () => [], env: {} }
  const propose = async (req: Record<string, unknown>): Promise<Stored> => ({ ...(await comment.build({ kind: 'comment', ...req }, who, cx)), id: 'p1', status: 'pending', at: 1, session: who.session }) as Stored
  const approve = (p: Stored) => comment.run(p, { exec, fetch: noFetch, clock: clock(), env: {} })
  return { forge, propose, approve }
}

const digest = (body: string): string => createHash('sha256').update(body).digest('hex').slice(0, 12)

test('a comment waits, then posts on its line at the head it was read on, as edited', async () => {
  const b = box({ 'repos/u/gad/pulls/91': { head: { sha: 'abc1234def', ref: 'TB-39-fix-auth' } } })
  const body = '[nit] Use `Car.Ferrari`.'
  const p = await b.propose({ prUrl: URL, path: 'src/auth.py', line: 42, body })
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
  const b = box({ [GL_PR]: { sha: 'h1', diff_refs: read } })
  const p = await b.propose({ prUrl: GL_URL, path: 'a.py', line: 7, body: 'Off by one?' })
  assert.deepEqual(p.comment, { path: 'a.py', line: 7, side: 'RIGHT', sha: 'h1', refs: read })
  b.forge.serve({ [GL_PR]: { sha: 'h2', diff_refs: { base_sha: 'b1', start_sha: 's1', head_sha: 'h2' } } })
  b.forge.reset()
  await b.approve(p)
  assert.deepEqual(b.forge.paths(), [['glab', 'POST', `${GL_PR}/discussions`]])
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
  const b = box({ [GL_PR]: { sha: 'h1', diff_refs: read }, [`${GL_PR}/diffs?per_page=100&page=1`]: [{ old_path: 'old.py', new_path: 'a.py', diff }] })
  const p = await b.propose({ prUrl: GL_URL, path: 'a.py', line: 15, body: 'Why keep this?' })
  const c = p.comment as Record<string, unknown>
  assert.deepEqual([c.lines, c.old_path, c.new_path], [[12, 15], 'old.py', 'a.py'], 'keep = 4: old line 12, new line 15')
  await b.approve(p)
  const position = (b.forge.posts()[0].json as { position: Record<string, unknown> }).position
  assert.deepEqual(
    ['old_path', 'new_path', 'old_line', 'new_line'].map(k => position[k]),
    ['old.py', 'a.py', 12, 15],
  )
  b.forge.serve({ [`${GL_PR}/diffs?per_page=100&page=1`]: { _exit: 1, _stderr: 'HTTP 404: Not Found' } })
  const q = await b.propose({ prUrl: GL_URL, path: 'a.py', line: 15, body: 'Still fine?' })
  assert.equal('lines' in (q.comment as Record<string, unknown>), false)
  b.forge.serve({ [`${GL_PR}/diffs?per_page=100&page=1`]: [{ old_path: 'b.py', new_path: 'b.py', diff }] })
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

test('a GitLab PR with no diff refs yet is not proposed', async () => {
  const b = box({ [GL_PR]: { sha: 'h1', diff_refs: { base_sha: 'b1', start_sha: null, head_sha: 'h1' } } })
  await assert.rejects(b.propose({ prUrl: GL_URL, path: 'a.py', line: 1, body: 'x' }), (e: unknown) => e instanceof ProposeError && e.type === 'forge-failed' && /no diff refs/.test(e.message))
})

test('a proposal that names no version of the diff is not posted', async () => {
  const b = box({})
  const p = { id: 'p1', kind: 'comment', status: 'pending', at: 1, session: 's', title: '', key: '', body: 'x', comment: { path: 'a.py', line: 1, side: 'RIGHT' }, pr: { key: 'gitlab.com/g/gad#5', url: GL_URL, number: 5, forge: 'gitlab', repo: 'gad', ref: '!5' } }
  await assert.rejects(b.approve(p), /names no version of the MR’s diff/)
  assert.deepEqual(b.forge.posts(), [])
})

test('commentLink: the line in the PR diff on GitHub, the file or kept line on GitLab', () => {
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

test('a comment keeps the lines around it, from a GitHub PR’s patch or a GitLab PR’s diff', async () => {
  const patch = '@@ -1,2 +1,3 @@\n a\n+b\n c\n'
  const gh = box({ 'repos/u/gad/pulls/91': { head: { sha: 'abc' } }, 'repos/u/gad/pulls/91/files?per_page=100&page=1': [{ filename: 'x.py', patch }] })
  const p = await gh.propose({ prUrl: URL, path: 'x.py', line: 2, body: 'Why b?' })
  assert.deepEqual((p.comment as { around: unknown[] }).around.map(l => (l as { text: string }).text), ['a', 'b', 'c'])
  const read = { base_sha: 'b1', start_sha: 's1', head_sha: 'h1' }
  const gl = box({ [GL_PR]: { sha: 'h1', diff_refs: read }, [`${GL_PR}/diffs?per_page=100&page=1`]: [{ old_path: 'x.py', new_path: 'x.py', diff: patch }] })
  const q = await gl.propose({ prUrl: GL_URL, path: 'x.py', line: 2, body: 'Why b?' })
  assert.deepEqual((q.comment as { around: { at?: true }[] }).around.map(l => l.at ?? false), [false, true, false])
})

function generalBox(routes: Record<string, unknown> = {}) {
  const forge = fakeForge(routes)
  const exec = execWith(forge)
  const cx: ProposeCx = { exec, fetch: noFetch, history: () => [], env: {} }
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

test('a general comment on a GitLab MR posts as a note on it', async () => {
  const b = generalBox()
  const p = await b.propose({ prUrl: GL_URL, body: 'Should archived projects show here?' })
  assert.equal(p.title, 'Comment on the MR')
  await b.approve(p)
  const [post] = b.forge.posts()
  assert.deepEqual([post.cli, post.path, post.fields.body], ['glab', `${GL_PR}/notes`, 'Should archived projects show here?'])
})

test('a general comment needs a PR link and a body', async () => {
  const b = generalBox()
  await assert.rejects(b.propose({ prUrl: URL, body: '  ' }), (e: unknown) => e instanceof ProposeError && e.field === 'body')
  await assert.rejects(b.propose({ body: 'x' }), ProposeError)
  await assert.rejects(b.propose({ prUrl: URL, body: 'x', context: 3 }), (e: unknown) => e instanceof ProposeError && e.field === 'context')
})

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([0x00, 0xff, 0x0d, 0x0a, 0x80])])
const UPLOADS = 'POST projects/g%2Fgad/uploads'

function proofBox(t: TestContext, routes: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'proof-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const env = { HOME: root, XDG_STATE_HOME: join(root, 'state') }
  const runs = join(root, 'state', 'agent-hub', 'runs', 'ENG-412', 'test-1')
  mkdirSync(runs, { recursive: true })
  const shot = (name: string, dir = runs): string => {
    writeFileSync(join(dir, name), PNG)
    return join(dir, name)
  }
  const forge = fakeForge(routes)
  const sent: Buffer[] = []
  const answer = execWith(forge)
  const exec: ProposeCx['exec'] = async (args, opts) => {
    const at = args.indexOf('--input')
    if (at < 0 || !args.some(a => a.startsWith('Content-Type: multipart/form-data; boundary='))) return answer(args, opts)
    const form = readFileSync(args[at + 1])
    sent.push(form)
    const name = /filename="([^"]+)"/.exec(form.toString('latin1'))?.[1] ?? ''
    if (!Object.hasOwn(forge.routes, UPLOADS)) return { ok: (await answer(args.toSpliced(at, 2), opts)).ok, out: JSON.stringify({ url: `/uploads/abc/${name}` }), err: '', exit: 0 }
    return answer(args.toSpliced(at, 2), opts)
  }
  const cx: ProposeCx = { exec, fetch: noFetch, history: () => [], env }
  const propose = async (req: Record<string, unknown>): Promise<Stored> => ({ ...(await general.build({ kind: 'general', ...req }, who, cx)), id: 'p3', status: 'pending', at: 1, session: who.session }) as Stored
  const approve = (p: Stored, left?: number) => general.run(p, { exec, fetch: noFetch, clock: clock(left), env })
  return { root, env, exec, forge, sent, shot, propose, approve }
}

test('approving a GitLab proof uploads its screenshots and shows each where the text names it, the rest at the end', async t => {
  const b = proofBox(t)
  const [first, second] = [b.shot('01-upload.png'), b.shot('02-saved.png')]
  const p = await b.propose({ prUrl: GL_URL, body: 'Draft', images: [second, first] })
  assert.deepEqual(b.forge.calls, [], 'nothing is uploaded before approval')
  unlinkSync(first)
  const body = 'PASS 2/2 on 3f9a1c2.\n\n![The upload page](01-upload.png)\n\n`![kept](01-upload.png)` ![web](https://x.dev/01-upload.png)'
  assert.deepEqual(await b.approve({ ...p, body }), { message: 'Posted the comment on g/gad!5' })
  assert.deepEqual(b.forge.paths(), [
    ['glab', 'POST', 'projects/g%2Fgad/uploads'],
    ['glab', 'POST', 'projects/g%2Fgad/uploads'],
    ['glab', 'POST', `${GL_PR}/notes`],
  ])
  assert.ok(b.sent[0].includes(PNG), 'the picture is sent byte for byte')
  assert.ok(b.sent[0].includes('name="file"; filename="02-saved.png"'))
  assert.ok(b.sent[1].includes('filename="01-upload.png"'))
  assert.equal(
    b.forge.posts()[2].fields.body,
    'PASS 2/2 on 3f9a1c2.\n\n![The upload page](/uploads/abc/01-upload.png)\n\n`![kept](01-upload.png)` ![web](https://x.dev/01-upload.png)\n\n![02-saved.png](/uploads/abc/02-saved.png)',
  )
})

test('a GitLab proof whose upload fails or runs late posts no comment', async t => {
  const b = proofBox(t, { [UPLOADS]: { _exit: 1, _stderr: 'HTTP 413: too large' } })
  const p = await b.propose({ prUrl: GL_URL, body: 'PASS 1/1', images: [b.shot('01.png')] })
  await assert.rejects(b.approve(p), /413/)
  b.forge.serve({ [UPLOADS]: {} })
  await assert.rejects(b.approve(p), /GitLab gave no link for 01\.png, so nothing was posted/)
  await assert.rejects(b.approve(p, 10), /Ran out of time before uploading the screenshots/)
  assert.equal(b.forge.posts().some(c => c.path.endsWith('/notes')), false)
})

test('a GitLab proof takes pictures only from a test run’s folder, as Jira does', async t => {
  const b = proofBox(t)
  const outside = b.shot('secret.png', b.root)
  await assert.rejects(b.propose({ prUrl: GL_URL, body: 'PASS 1/1', images: [outside] }), (e: unknown) => e instanceof ProposeError && e.field === 'images' && /Not in a test run’s folder/.test(e.message))
})

test('a GitHub proof posts text only: its pictures are kept for Approvals, and a body that shows one is refused', async t => {
  const b = proofBox(t)
  const shot = b.shot('01.png')
  const refused = (field: string) => (e: unknown) => e instanceof ProposeError && e.field === field
  await assert.rejects(b.propose({ prUrl: URL, body: 'PASS 1/1 ![shot](01.png)', images: [shot] }), refused('body'))
  await assert.rejects(b.propose({ prUrl: URL, body: 'PASS 1/1', images: [b.shot('secret.png', b.root)] }), refused('images'))
  await assert.rejects(b.propose({ prUrl: URL, body: 'PASS 1/1 ![shot](01.png)' }), refused('body'))
  await assert.rejects(b.propose({ prUrl: URL, body: '![shot](01 a.png "Saved")' }), refused('body'))
  await assert.rejects(b.approve({ ...(await b.propose({ prUrl: URL, body: 'PASS 1/1' })), body: '![shot](01.png)' }), /GitHub can’t show 01\.png/)
  const p = await b.propose({ prUrl: URL, body: 'PASS 1/1 `![shot](01.png)` ![web](https://x.dev/a.png)', images: [] })
  assert.equal('images' in p, false)
  await b.approve(p)
  assert.deepEqual(b.forge.paths(), [['gh', 'POST', 'repos/u/gad/issues/91/comments']])
  const seen = await b.propose({ prUrl: URL, body: 'PASS 1/1 on 3f9a1c2', images: [shot] })
  assert.deepEqual([(seen.images as string[]).length, seen.image_sources], [1, [realpathSync(shot)]], 'kept to show beside the comment')
  await assert.rejects(b.approve({ ...seen, body: '![shot](01.png)' }), /GitHub can’t show 01\.png/, 'an edit can’t add a dead picture')
  await b.approve(seen)
  assert.equal(b.sent.length, 0, 'nothing is uploaded')
  assert.deepEqual([b.forge.posts().length, b.forge.posts().at(-1)?.fields.body], [2, 'PASS 1/1 on 3f9a1c2'])
})

test('proof for both places is two proposals: one is rejected while the other posts', async t => {
  const b = proofBox(t, { [UPLOADS]: { url: '/uploads/abc/01.png' } })
  const envFile = join(b.root, '.env')
  writeFileSync(envFile, 'JIRA_SITE=https://acme.atlassian.net\nJIRA_EMAIL=me@example.com\nJIRA_API_TOKEN=not-a-real-token\nJIRA_TOKEN_KIND=classic\n')
  const e = engine({
    store: fileStore(join(b.root, 'approvals')),
    kind: name => [jira, general].find(k => k.kinds.includes(name)),
    exec: b.exec,
    fetch: noFetch,
    rules: () => rulesWith(),
    mayRunManual: () => false,
    env: { ...b.env, DOMINUS_ENV_FILE: envFile },
    now: () => 1000,
    clock: s => realClock(s),
  })
  const images = [b.shot('01.png')]
  const onTicket = await e.propose({ kind: 'jira', ticket: 'ENG-412', body: 'PASS 1/1', images }, who)
  const onPr = await e.propose({ kind: 'general', prUrl: GL_URL, body: 'PASS 1/1', images }, who)
  assert.deepEqual([onPr.replaced, onTicket.policy, onPr.policy], [null, 'ask', 'ask'])
  assert.equal((await e.reject(onTicket.p.id)).status, 'rejected')
  assert.deepEqual(await e.approve(onPr.p.id), { ok: true, message: 'Posted the comment on g/gad!5', id: onPr.p.id, status: 'done' })
})

test('trying a GitLab proof again after the note failed uses the screenshots already uploaded', async t => {
  const b = proofBox(t, { [`${GL_PR}/notes`]: { _exit: 1, _stderr: 'HTTP 502: Bad Gateway' } })
  const p = await b.propose({ prUrl: GL_URL, body: '![a](01.png)', images: [b.shot('01.png'), b.shot('02.png')] })
  await assert.rejects(b.approve(p), /502/)
  assert.equal(b.sent.length, 2)
  b.forge.serve({ [`${GL_PR}/notes`]: { id: 1 } })
  await b.approve(p)
  assert.equal(b.sent.length, 2, 'nothing is uploaded twice')
  assert.equal(b.forge.posts().at(-1)?.fields.body, '![a](/uploads/abc/01.png)\n\n![02.png](/uploads/abc/02.png)')
})

test('a GitLab proof that would show a dead picture is refused, and not posted when an edit adds one', async t => {
  const b = proofBox(t)
  const shot = b.shot('01.png')
  const other = join(b.root, 'state', 'agent-hub', 'runs', 'other')
  mkdirSync(other)
  const twin = b.shot('01.png', other)
  const refused = (e: unknown) => e instanceof ProposeError && e.field === 'body'
  await assert.rejects(b.propose({ prUrl: GL_URL, body: '![a](01.png)' }), refused, 'no images given')
  await assert.rejects(b.propose({ prUrl: GL_URL, body: '![a](1.png)', images: [shot] }), refused, 'a name no screenshot has')
  await assert.rejects(b.propose({ prUrl: GL_URL, body: '![a](01.png)', images: [shot, twin] }), refused, 'a name two share')
  const p = await b.propose({ prUrl: GL_URL, body: `![a](${twin})`, images: [shot, twin] })
  const spaced = await b.propose({ prUrl: GL_URL, body: '![a](my shot.png "A title")', images: [b.shot('my shot.png')] })
  assert.equal(spaced.status, 'pending', 'a name with a space, and a title')
  await assert.rejects(b.approve({ ...p, body: '![a](gone.png)' }), /gone\.png isn’t one of/)
  assert.deepEqual(b.forge.calls, [], 'refused before anything is uploaded')
  await b.approve(p)
  assert.match(b.forge.posts().at(-1)?.fields.body ?? '', /^!\[a\]\(\/uploads\/abc\/01-2\.png\)/)
})
