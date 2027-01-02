import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { clock, execWith, fakeForge } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'
import { engine, fileStore, realClock } from './engine.ts'
import { reply } from './babysit.ts'
import { fileOf, shotOf } from './pictures.ts'
import { comment, general } from './review.ts'
import type { Fetch, Kind, ProposeCx, Stored } from './types.ts'
import { ProposeError } from './types.ts'
import { pullUrl } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-attachments-'))

const GH = pullUrl(91)
const GL = 'https://gitlab.com/g/gizmo/-/merge_requests/5'
const GL_PR = 'projects/g%2Fgizmo/merge_requests/5'
const ASSET = 'https://github.com/user-attachments/assets/1a2b'
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([0x00, 0xff, 0x0d, 0x0a, 0x80])])
const who = { session: 's', pane: '', tmux: '' }
const noFetch: Fetch = async () => {
  throw new Error('nothing here fetches')
}
const upload = (name: string, id = 77) => `https://uploads.github.com/user-attachments/assets?name=${name}&content_type=image%2Fpng&repository_id=${id}`

const ROUTES = {
  'repos/jd/gizmo': { id: 77, permissions: { push: true } },
  'repos/jd/gizmo/pulls/91': { head: { sha: 'abc1234', ref: 'ENG-1-x' } },
  'repos/jd/gizmo/pulls/comments/8': { id: 8, body: 'Why?', user: { login: 'alice' }, path: 'a.ts', line: 3, pull_request_url: 'https://api.github.com/repos/jd/gizmo/pulls/91' },
  [GL_PR]: { diff_refs: { base_sha: 'b', start_sha: 's', head_sha: 'h' }, source_branch: 'ENG-1-x' },
  [`${GL_PR}/diffs?per_page=100&page=1`]: [],
  [`${GL_PR}/discussions`]: [{ id: 'd1', notes: [{ id: 8, body: 'Why?', author: { username: 'alice' } }] }],
  [`${GL_PR}/notes/8`]: { id: 8, body: 'Why?', author: { username: 'alice' } },
}

function box(t: TestContext, routes: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'attach-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const env = { HOME: root, XDG_STATE_HOME: join(root, 'state') }
  const runs = join(root, 'state', 'agent-hub', 'runs', 'ENG-1')
  mkdirSync(runs, { recursive: true })
  const write = (name: string, data: Uint8Array | string = PNG, dir = runs): string => {
    writeFileSync(join(dir, name), data)
    return join(dir, name)
  }
  const forge = fakeForge({ ...ROUTES, ...routes })
  const answer = execWith(forge)
  const sent: { data: Buffer; headers: string[] }[] = []
  const exec: ProposeCx['exec'] = async (args, opts) => {
    const at = args.indexOf('--input')
    const path = args[6] ?? ''
    if (at < 0 || !/\/uploads$|^https:\/\/uploads\./.test(path)) return answer(args, opts)
    const data = readFileSync(args[at + 1])
    sent.push({ data, headers: args.filter((_, i) => args[i - 1] === '-H') })
    const r = await answer(args.toSpliced(at, 2), opts)
    if (!r.ok || r.out) return r
    const name = /filename="([^"]+)"/.exec(data.toString('latin1'))?.[1]
    return { ...r, out: JSON.stringify({ url: name ? `/uploads/abc/${name}` : ASSET }) }
  }
  const cx: ProposeCx = { exec, fetch: noFetch, history: () => [], env }
  const propose = async (kind: Kind, req: Record<string, unknown>): Promise<Stored> => ({ ...(await kind.build({ kind: kind.kinds[0], ...req }, who, cx)), id: 'p', status: 'pending', at: 1, session: who.session }) as Stored
  const approve = (kind: Kind, p: Stored) => kind.run(p, { exec, fetch: noFetch, clock: clock(), env })
  return { root, env, cx, forge, sent, write, propose, approve }
}

const refused = (field: string, said: RegExp) => (e: unknown) => e instanceof ProposeError && e.field === field && said.test(e.message)

const MP4 = Buffer.from('\0\0\0\x20ftypisom\0\0\x02\0isomiso2avc1mp41', 'latin1')
const WEBM = Buffer.from('\x1aE\xdf\xa3\x9fB\x86\x81\x01B\xf7\x81\x01B\x82\x84webmB\x87', 'latin1')
const videoUpload = (name: string, type: string) => `https://uploads.github.com/user-attachments/assets?name=${name}&content_type=video%2F${type}&repository_id=77`

test('a video on GitHub is posted as a player, where the text places it or at its end, because image Markdown shows a broken picture', async t => {
  const b = box(t)
  const p = await b.propose(general, { prUrl: GH, body: 'Saving:\n\n![It saves](flow.mp4)', images: [b.write('flow.mp4', MP4), b.write('drag.webm', WEBM), b.write('a.png')] })
  await b.approve(general, p)
  const sent = b.forge.posts().map(c => c.path)
  assert.deepEqual(sent.slice(0, 3), [videoUpload('flow.mp4', 'mp4'), videoUpload('drag.webm', 'webm'), upload('a.png')])
  const tag = `<video src="${ASSET}"></video>`
  assert.equal(b.forge.posts().at(-1)?.fields.body, `Saving:\n\nIt saves ${tag}\n\n${tag}\n\n![a.png](${ASSET})`)
})

test('trying a failed comment again still posts the video as a player, and uploads it once', async t => {
  const b = box(t, { 'POST repos/jd/gizmo/issues/91/comments': { _exit: 1, _stderr: 'HTTP 422: Unprocessable' } })
  const p = await b.propose(general, { prUrl: GH, body: '![It saves](flow.mp4)', images: [b.write('flow.mp4', MP4)] })
  await assert.rejects(b.approve(general, p))
  b.forge.serve({ 'POST repos/jd/gizmo/issues/91/comments': { html_url: GH } })
  await b.approve(general, p)
  assert.equal(b.forge.posts().filter(c => c.path === videoUpload('flow.mp4', 'mp4')).length, 1)
  assert.equal(b.forge.posts().at(-1)?.fields.body, `It saves <video src="${ASSET}"></video>`)
})

test('a video GitHub refuses is called a video', async t => {
  const b = box(t, { [`POST ${videoUpload('flow.mp4', 'mp4')}`]: { _exit: 1, _stderr: 'gh: Not Found (HTTP 404)' } })
  const p = await b.propose(general, { prUrl: GH, body: 'x', images: [b.write('flow.mp4', MP4)] })
  await assert.rejects(b.approve(general, p), /GitHub refused flow\.mp4, so nothing was posted: a video needs write access to jd\/gizmo/)
})

test('a video on GitLab keeps image Markdown, which GitLab plays, and is sent as a video', async t => {
  const b = box(t)
  const p = await b.propose(general, { prUrl: GL, body: '![It saves](flow.mp4)', images: [b.write('flow.mp4', MP4)] })
  await b.approve(general, p)
  assert.ok(b.sent[0].data.includes('Content-Type: video/mp4'))
  assert.ok(b.sent[0].data.includes(MP4), 'the video is sent byte for byte')
  assert.equal(b.forge.posts().at(-1)?.fields.body, '![It saves](/uploads/abc/flow.mp4)')
})

test('a video is known by its bytes, and its name has to match them', async t => {
  const b = box(t)
  const ask = (name: string, data: Uint8Array | string) => b.propose(general, { prUrl: GH, body: 'x', images: [b.write(name, data)] })
  const brand = (name: string) => Buffer.from(`\0\0\0\x20ftyp${name}`, 'latin1')
  await assert.rejects(ask('key.mp4', 'ssh-rsa AAAA'), refused('images', /Not a picture or an MP4 or WebM video/))
  await Promise.all(['heic', 'avif', 'qt  '].map(other => assert.rejects(ask(`${other.trim()}.mp4`, brand(other)), refused('images', /Not a picture or an MP4/), other)))
  await assert.rejects(ask('a.webm', Buffer.from('\x1aE\xdf\xa3\x9fB\x82\x88matroska', 'latin1')), refused('images', /Not a picture or an MP4/))
  await assert.rejects(ask('flow.png', MP4), refused('images', /must end in \.mp4/))
  await assert.rejects(ask('still.mp4', PNG), refused('images', /A picture named as a video/))
  await assert.rejects(ask('long.mp4', Buffer.concat([MP4, Buffer.alloc(10 * 1024 * 1024)])), refused('images', /^Video over 10 MB/))
  await assert.rejects(ask('flow.mp4', WEBM), refused('images', /must end in \.webm/))
})

test('Approvals serves a kept video with its own type, so the app can play it', async t => {
  const b = box(t)
  const p = await b.propose(general, { prUrl: GH, body: 'x', images: [b.write('flow.mp4', MP4), b.write('drag.webm', WEBM)] })
  assert.deepEqual([0, 1, 2].map(n => shotOf({ images: p.images }, n, b.env)?.type), ['video/mp4', 'video/webm', undefined])
})

test('a picture on a GitHub inline comment is uploaded once you approve, and shown where the text places it', async t => {
  const b = box(t)
  const p = await b.propose(comment, { prUrl: GH, path: 'a.ts', line: 3, body: 'Overlaps:\n\n![The menu](menu.png)', images: [b.write('menu.png')] })
  assert.deepEqual(b.forge.posts(), [], 'nothing is uploaded before approval')
  await b.approve(comment, p)
  const [up, post] = b.forge.posts()
  assert.deepEqual([up.cli, up.path], ['gh', upload('menu.png')])
  assert.deepEqual(b.sent, [{ data: PNG, headers: ['Content-Type: application/octet-stream'] }], 'the raw bytes')
  assert.deepEqual([post.path, post.fields.body, post.fields.line], ['repos/jd/gizmo/pulls/91/comments', `Overlaps:\n\n![The menu](${ASSET})`, '3'])
  assert.equal(p.posted_body, post.fields.body)
})

test('a GitLab inline comment takes pictures and files: pictures show, files are links', async t => {
  const b = box(t)
  const p = await b.propose(comment, { prUrl: GL, path: 'a.ts', line: 3, body: 'Fails, see [the log](run.log) and [the docs](docs/run.log).', images: [b.write('menu.png')], files: [b.write('run.log', 'boom\n'), b.write('trace.zip', Buffer.from([0x50, 0x4b, 0]))] })
  await b.approve(comment, p)
  const post = b.forge.posts().at(-1)
  assert.equal(post?.path, `${GL_PR}/discussions`)
  assert.equal(
    (post?.json as { body: string } | undefined)?.body,
    'Fails, see [the log](/uploads/abc/run.log) and [the docs](docs/run.log).\n\n![menu.png](/uploads/abc/menu.png)\n\n[trace.zip](/uploads/abc/trace.zip)',
  )
})

test('replies take pictures on both forges', async t => {
  const b = box(t)
  const image = b.write('fixed.png')
  await b.approve(reply, await b.propose(reply, { prUrl: GH, threadId: 'rc:8', body: 'Fixed.', images: [image] }))
  assert.deepEqual([b.forge.posts().at(-1)?.path, b.forge.posts().at(-1)?.fields.body], ['repos/jd/gizmo/pulls/91/comments/8/replies', `Fixed.\n\n![fixed.png](${ASSET})`])
  await b.approve(reply, await b.propose(reply, { prUrl: GL, threadId: 'note:8', body: 'Fixed.', images: [image] }))
  assert.deepEqual([b.forge.posts().at(-1)?.path, b.forge.posts().at(-1)?.fields.body], [`${GL_PR}/discussions/d1/notes`, 'Fixed.\n\n![fixed.png](/uploads/abc/fixed.png)'])
})

test('GitHub without write access, or on Enterprise Server, posts the text and only shows you the pictures', async t => {
  const b = box(t, { 'repos/jd/gizmo': { id: 77, permissions: { push: false } } })
  const image = b.write('01.png')
  await assert.rejects(b.propose(general, { prUrl: GH, body: '![a](01.png)', images: [image] }), refused('body', /takes no pictures from you/))
  const p = await b.propose(general, { prUrl: GH, body: 'PASS 1/1', images: [image] })
  assert.deepEqual([p.is_shown_only, (p.images as string[]).length], [true, 1])
  await assert.rejects(b.approve(general, { ...p, body: '![a](01.png)' }), /takes no pictures from you/, 'an edit can’t add a dead picture')
  await b.approve(general, p)
  assert.deepEqual([b.sent.length, b.forge.posts().map(c => c.fields.body)], [0, ['PASS 1/1']])
  b.forge.reset()
  const onServer = await b.propose(general, { prUrl: 'https://github.acme.dev/jd/gizmo/pull/91', body: 'PASS 1/1', images: [image] })
  assert.deepEqual([onServer.is_shown_only, b.forge.calls], [true, []])
})

test('a refused GitHub upload posts no comment and says why, and a retry uses what already went up', async t => {
  const b = box(t, { [`POST ${upload('b.png')}`]: { _exit: 1, _stderr: 'gh: Not Found (HTTP 404)' } })
  const p = await b.propose(comment, { prUrl: GH, path: 'a.ts', line: 3, body: 'Overlaps.', images: [b.write('a.png'), b.write('b.png')] })
  await assert.rejects(b.approve(comment, p), /GitHub refused b\.png, so nothing was posted: a picture needs write access to jd\/gizmo/)
  assert.equal(b.forge.posts().some(c => c.path.endsWith('/comments')), false)
  b.forge.serve({ [`POST ${upload('b.png')}`]: { url: 'javascript:x' } })
  await assert.rejects(b.approve(comment, p), /gave no link for b\.png/)
  b.forge.serve({ [`POST ${upload('b.png')}`]: { url: `${ASSET}b` } })
  await b.approve(comment, p)
  assert.equal(b.forge.posts().filter(c => c.path === upload('a.png')).length, 1)
  assert.equal(b.forge.posts().at(-1)?.fields.body, `Overlaps.\n\n![a.png](${ASSET})\n\n![b.png](${ASSET}b)`)
})

test('what GitHub can’t take is refused when it is proposed: files, and pictures over 10 MB', async t => {
  const b = box(t)
  const at = { prUrl: GH, path: 'a.ts', line: 3, body: 'x' }
  await assert.rejects(b.propose(comment, { ...at, files: [b.write('run.log', 'boom')] }), refused('files', /takes only pictures/))
  const big = b.write('big.png', Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]))
  await assert.rejects(b.propose(comment, { ...at, images: [big] }), refused('images', /over 10 MB/))
  await b.propose(comment, { ...at, prUrl: GL, images: [big] })
})

test('files come only from a test run’s folder, and a comment with one always asks', async t => {
  const b = box(t)
  const at = { prUrl: GL, path: 'a.ts', line: 3, body: 'x' }
  await assert.rejects(b.propose(comment, { ...at, files: [b.write('id_rsa', 'key', b.root)] }), refused('files', /Not in a test run’s folder/))
  const log = b.write('run.log', 'boom')
  for (const kind of [comment, general, reply]) {
    const p = await b.propose(kind, { ...at, ...(kind === reply ? { threadId: 'note:8' } : {}), files: [log] })
    assert.equal(kind.mustAsk?.(p, b.cx), true, kind.kinds[0])
  }
  assert.equal(comment.mustAsk?.(await b.propose(comment, at), b.cx), false)
})

test('an attached file is read back from dominusd’s own copy only, as text when it is text', async t => {
  const b = box(t)
  const p: Stored & { files?: unknown } = await b.propose(general, { prUrl: GL, body: 'x', files: [b.write('run.log', 'boom\n'), b.write('t.zip', Buffer.from([0x50, 0x4b, 0])), b.write('long.log', 'a'.repeat(200_001))] })
  assert.deepEqual(fileOf(p, 0, b.env), { name: 'run.log', bytes: 5, text: 'boom\n', isCut: false })
  assert.deepEqual(fileOf(p, 1, b.env), { name: 't.zip', bytes: 3, text: null, isCut: false })
  assert.deepEqual([fileOf(p, 2, b.env)?.text?.length, fileOf(p, 2, b.env)?.isCut], [200_000, true])
  assert.equal(fileOf({ files: p.file_sources }, 0, b.env), null)
  assert.equal(fileOf(p, 3, b.env), null)
})

function pasting(b: ReturnType<typeof box>) {
  const e = engine({ store: fileStore(join(b.root, 'approvals')), kind: name => [comment, general, reply].find(k => k.kinds.includes(name)), exec: b.cx.exec, fetch: noFetch, rules: () => rulesWith(), mayRunManual: () => false, env: b.env, now: () => 1000, clock: s => realClock(s) })
  const pasted = join(b.root, 'state', 'agent-hub', 'images', 'comment')
  mkdirSync(pasted, { recursive: true })
  return { e, pasted }
}

test('pictures you paste while approving are uploaded with the comment, and only ones pasted for a comment', async t => {
  const b = box(t)
  const { e, pasted } = pasting(b)
  const shot = b.write('image-1.png', PNG, pasted)
  const { p } = await e.propose({ kind: 'comment', prUrl: GH, path: 'a.ts', line: 3, body: 'Overlaps.' }, who)
  const stray = await e.approve(p.id, { body: 'Overlaps.', images: [b.write('x.png')] })
  assert.match(stray.message, /wasn’t pasted into a comment/)
  assert.equal(b.forge.posts().length, 0)
  assert.equal((await e.approve(p.id, { body: 'Overlaps: ![](image-1.png)', images: [shot] })).ok, true)
  assert.deepEqual(b.forge.posts().map(c => c.path), [upload('image-1.png'), 'repos/jd/gizmo/pulls/91/comments'])
  assert.equal(b.forge.posts().at(-1)?.fields.body, `Overlaps: ![](${ASSET})`)
  b.forge.serve({ 'repos/jd/gizmo': { id: 77, permissions: { push: false } } })
  const shown = await e.propose({ kind: 'general', prUrl: GH, body: 'y', images: [b.write('01.png')] }, who)
  assert.match((await e.approve(shown.p.id, { images: [shot] })).message, /takes no pictures from you/)
})

test('trying a failed comment again with the same pasted picture adds it once', async t => {
  const b = box(t, { 'POST repos/jd/gizmo/pulls/91/comments': { _exit: 1, _stderr: 'HTTP 502' } })
  const { e, pasted } = pasting(b)
  const shot = b.write('image-1.png', PNG, pasted)
  const { p } = await e.propose({ kind: 'comment', prUrl: GH, path: 'a.ts', line: 3, body: 'x' }, who)
  assert.equal((await e.approve(p.id, { images: [shot] })).ok, false)
  b.forge.serve({ 'POST repos/jd/gizmo/pulls/91/comments': { id: 1 } })
  assert.equal((await e.approve(p.id, { images: [shot] })).ok, true)
  assert.equal(b.forge.posts().filter(c => c.path.startsWith('https://uploads.')).length, 1)
  assert.equal(b.forge.posts().at(-1)?.fields.body, `x\n\n![image-1.png](${ASSET})`)
})

test('a pasted picture you take out after a failed try is not posted on the next one', async t => {
  const b = box(t, { 'POST repos/jd/gizmo/pulls/91/comments': { _exit: 1, _stderr: 'HTTP 502' } })
  const { e, pasted } = pasting(b)
  const wrong = b.write('image-1.png', PNG, pasted)
  const right = b.write('image-2.png', PNG, pasted)
  const { p } = await e.propose({ kind: 'comment', prUrl: GH, path: 'a.ts', line: 3, body: 'x', images: [b.write('01.png')] }, who)
  assert.equal((await e.approve(p.id, { images: [wrong] })).ok, false)
  b.forge.serve({ 'POST repos/jd/gizmo/pulls/91/comments': { id: 1 } })
  assert.equal((await e.approve(p.id, { images: [right], dropImages: [wrong] })).ok, true)
  assert.equal(b.forge.posts().at(-1)?.fields.body, `x\n\n![01.png](${ASSET})\n\n![image-2.png](${ASSET})`)
})

test('a comment posted without the picture of a failed try is remembered as it was posted', async t => {
  const b = box(t, { 'POST repos/jd/gizmo/pulls/91/comments': { _exit: 1, _stderr: 'HTTP 502' } })
  const p = await b.propose(comment, { prUrl: GH, path: 'a.ts', line: 3, body: 'x', images: [b.write('01.png')] })
  await assert.rejects(b.approve(comment, p))
  assert.equal(p.posted_body, `x\n\n![01.png](${ASSET})`)
  b.forge.serve({ 'POST repos/jd/gizmo/pulls/91/comments': { id: 1 } })
  Object.assign(p, { images: [], image_sources: [] })
  await b.approve(comment, p)
  assert.equal(b.forge.posts().at(-1)?.fields.body, 'x')
  assert.equal('posted_body' in p, false)
})
