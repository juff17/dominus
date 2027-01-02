import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { execWith, fakeForge, git, gitRepo } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'
import { push } from './babysit.ts'
import { type Approval, engine, fileStore, realClock } from './engine.ts'
import { SAFE_GIT } from '../../core/git.ts'
import { open } from './open.ts'
import { comment } from './review.ts'
import { By, type Clock, type Exec, type Fetch } from './types.ts'
import { CLONE_URL, PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-posted-shots-'))

const PNG = Buffer.from('89504e470d0a1a0a00', 'hex')
const MP4 = Buffer.from('\0\0\0\x20ftypisom\0\0\x02\0', 'latin1')
const ASSET = 'https://github.com/user-attachments/assets/1a2b'
const GL_PROJ = 'projects/g%2Fgizmo'
const HEADED = '\n\n## Why\n\n## What changed\n\n## Blast radius\n\n## Verification\n\nUnit tests.'
const upload = (name: string) => `https://uploads.github.com/user-attachments/assets?name=${name}&content_type=image%2Fpng&repository_id=77`
const ROUTES = {
  'repos/jd/gizmo': { id: 77, default_branch: 'main', permissions: { push: true } },
  'repos/jd/gizmo/pulls?state=open&head=jd:pay': [],
  'POST repos/jd/gizmo/pulls': { html_url: pullUrl(7) },
  'repos/jd/gizmo/pulls/7': { head: { ref: 'feat', sha: 'abc1234', repo: { full_name: PROJECT } } },
  [GL_PROJ]: { default_branch: 'main' },
  [`${GL_PROJ}/merge_requests?state=opened&source_branch=pay`]: [],
  [`POST ${GL_PROJ}/merge_requests`]: { web_url: 'https://gitlab.com/g/gizmo/-/merge_requests/9' },
  [`${GL_PROJ}/merge_requests/9`]: { source_branch: 'feat', source_project_id: 1, target_project_id: 1 },
}
const NO_ACCESS = { 'repos/jd/gizmo': { id: 77, default_branch: 'main', permissions: { push: false } } }
const REFUSED = { _exit: 1, _stderr: 'gh: Not Found (HTTP 404)' }
const who = { session: 's1', pane: '', tmux: '' }
const noFetch: Fetch = async () => {
  throw new Error('nothing here fetches')
}

type Setup = { routes?: Record<string, unknown>; url?: string; onPush?: () => void; clock?: () => Clock }

function box(t: TestContext, { routes = {}, url = CLONE_URL, onPush, clock }: Setup = {}) {
  const root = mkdtempSync(join(tmpdir(), 'posted-shots-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { clone, remote, lease } = gitRepo(root, 'pay')
  git(clone, 'push', '-q', 'origin', `${lease}:refs/heads/main`)
  git(clone, 'fetch', '-q', 'origin')
  const runs = join(root, 'state', 'agent-hub', 'runs')
  mkdirSync(runs, { recursive: true })
  const shot = (name: string): string => {
    writeFileSync(join(runs, name), PNG)
    return join(runs, name)
  }
  const video = (name: string): string => {
    writeFileSync(join(runs, name), MP4)
    return join(runs, name)
  }
  const env = { HOME: root, XDG_STATE_HOME: join(root, 'state'), XDG_CACHE_HOME: join(root, 'cache') }
  const forge = fakeForge({ ...ROUTES, ...routes })
  const real = execWith(forge)
  const exec: Exec = async (args, opts) => {
    const at = SAFE_GIT.length + 3
    if (args[0] === 'git' && args[at] === 'remote' && args[at + 1] === 'get-url') return { ok: true, out: `${url}\n`, err: '', exit: 0 }
    if (args[0] === 'git' && args[at] === 'push') onPush?.()
    const input = args.indexOf('--input')
    if (input < 0) return real(args, opts)
    const r = await real(args.toSpliced(input, 2), opts)
    return !r.ok || r.out ? r : { ...r, out: JSON.stringify({ url: args.some(a => a.endsWith('/uploads')) ? '/uploads/abc/a.png' : ASSET }) }
  }
  const kinds = [open, push, comment]
  const e = engine({ store: fileStore(join(root, 'approvals')), kind: name => kinds.find(k => k.kinds.includes(name)), exec, fetch: noFetch, rules: () => rulesWith(), mayRunManual: () => false, env, now: () => 1000, clock: clock ?? (s => realClock(s)) })
  const propose = async (req: Record<string, unknown>) => (await e.propose({ worktree: clone, ...req }, who)).p
  const opening = (body: string, images: string[]) => propose({ kind: 'open', title: 'Retry payouts', body, images })
  const approve = (id: string, a?: Approval) => e.approve(id, a)
  const last = () => forge.posts().at(-1)
  const uploads = () => forge.posts().filter(c => c.path.includes('/uploads') || c.path.startsWith('https://uploads.')).length
  return { clone, remote, forge, shot, video, propose, opening, approve, last, uploads }
}

test('approving a new PR uploads its screenshots into the description, where the text places them or at its end', async t => {
  const b = box(t)
  const p = await b.opening(`Board fits.\n\n![Before](a.png)${HEADED}`, [b.shot('a.png'), b.shot('b.png')])
  assert.equal(b.uploads(), 0, 'nothing is uploaded before approval')
  assert.equal((await b.approve(p.id)).ok, true)
  assert.equal(b.last()?.fields.body, `Board fits.\n\n![Before](${ASSET})${HEADED}\n\n## Screenshots\n\n![b.png](${ASSET})`)
  const c = box(t, { url: 'https://gitlab.com/g/gizmo.git' })
  assert.equal((await c.approve((await c.opening(`Board fits.${HEADED}`, [c.shot('a.png')])).id)).ok, true)
  assert.equal(c.last()?.fields.description, `Board fits.${HEADED}\n\n## Screenshots\n\n![a.png](/uploads/abc/a.png)`)
})

test('where GitHub takes no pictures from you, the PR opens with its text only and Approvals still has them', async t => {
  const b = box(t, { routes: NO_ACCESS })
  const p = await b.opening(`Board fits.${HEADED}`, [b.shot('a.png')])
  assert.deepEqual([p.is_shown_only, (p.images as string[]).length], [true, 1])
  assert.equal((await b.approve(p.id)).ok, true)
  assert.deepEqual([b.uploads(), b.last()?.fields.body], [0, `Board fits.${HEADED}`])
  await assert.rejects(b.opening(`![Before](a.png)${HEADED}`, [b.shot('a.png')]), /takes no pictures from you/)
})

test('a picture GitHub refuses at the last moment leaves no broken link, and the PR still opens and says so', async t => {
  const b = box(t, { routes: { [`POST ${upload('b.png')}`]: REFUSED } })
  const p = await b.opening(`Board fits. ![Before](a.png)${HEADED}`, [b.shot('a.png'), b.shot('b.png')])
  const r = await b.approve(p.id)
  assert.match(r.message, /opened https:\/\/github\.com\/jd\/gizmo\/pull\/7 without its screenshots: GitHub refused [ab]\.png \(a picture needs write access to jd\/gizmo\)$/)
  assert.equal(b.last()?.fields.body, `Board fits. ${HEADED}`)
  const web = '![Design](https://x.dev/a.png)'
  const c = box(t, { routes: { [`POST ${upload('a.png')}`]: REFUSED } })
  await c.approve((await c.opening(`${web}${HEADED}`, [c.shot('a.png')])).id)
  assert.equal(c.last()?.fields.body, `${web}${HEADED}`, 'a web picture that shares a screenshot’s name stays')
})

test('any other failed upload stops before the push, and trying again sends each picture once', async t => {
  const b = box(t, { routes: { [`POST ${upload('b.png')}`]: { _exit: 1, _stderr: 'HTTP 502: Bad Gateway' } } })
  const p = await b.opening(`Board fits.${HEADED}`, [b.shot('a.png'), b.shot('b.png')])
  const r = await b.approve(p.id)
  assert.match(r.message, /nothing was pushed \(.*502.*\)\. Try again, or untick/)
  assert.throws(() => git(b.remote, 'rev-parse', '--verify', '--quiet', 'refs/heads/pay'))
  b.forge.serve({ [`POST ${upload('b.png')}`]: { url: ASSET } })
  assert.equal((await b.approve(p.id)).ok, true)
  assert.equal(b.forge.posts().filter(c => c.path === upload('a.png')).length, 1)
})

test('only a refusal sends the text alone: a rate limit or a lost login stops before the push', async t => {
  for (const [stderr, ok] of [['HTTP 403: Forbidden', true], ['HTTP 422: Unprocessable', true], ['gh: Not Found (HTTP 404)\nThis API operation needs the "repo" scope.', true], ['HTTP 403: API rate limit exceeded', false], ['HTTP 429: Too Many Requests', false], ['HTTP 401: Bad credentials', false]] as const) {
    const b = box(t, { routes: { [`POST ${upload('a.png')}`]: { _exit: 1, _stderr: stderr } } })
    const p = await b.opening(`Board fits.${HEADED}`, [b.shot('a.png')])
    assert.equal((await b.approve(p.id)).ok, ok, stderr)
    const pushed = git(b.remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/pay')
    assert.deepEqual([pushed, b.last()?.fields.body], ok ? ['pay', `Board fits.${HEADED}`] : ['', undefined], stderr)
  }
})

test('a push whose pictures GitHub won’t take still goes out, with no empty comment', async t => {
  for (const [routes, said] of [[NO_ACCESS, /now at [0-9a-f]{7}$/], [{ [`POST ${upload('a.png')}`]: REFUSED }, /without its screenshots: GitHub refused [ab]\.png \(a picture needs write access to jd\/gizmo\)$/]] as const) {
    const b = box(t, { routes })
    const p = await b.propose({ kind: 'push', prUrl: pullUrl(7), images: [b.shot('a.png')] })
    assert.match((await b.approve(p.id)).message, said)
    assert.equal(b.forge.posts().some(c => c.path.endsWith('/comments')), false)
    assert.equal(git(b.remote, 'rev-parse', 'feat'), p.head)
  }
})

test('a push you didn’t approve yourself posts no comment, because comments have a rule of their own', async t => {
  for (const by of [By.Auto, By.Agent]) {
    const b = box(t)
    const p = await b.propose({ kind: 'push', prUrl: pullUrl(7), images: [b.shot('a.png')] })
    assert.equal((await b.approve(p.id, { by })).ok, true)
    assert.deepEqual(b.forge.posts(), [], by)
  }
})

test('a push slow enough to use up its time still posts its screenshots', async t => {
  let left = 170
  const b = box(t, { onPush: () => (left = 20), clock: () => ({ left: () => left, inTime: () => assert.ok(left > 90) }) })
  const p = await b.propose({ kind: 'push', prUrl: pullUrl(7), images: [b.shot('a.png')] })
  assert.match((await b.approve(p.id)).message, /and posted its screenshots$/)
})

test('trying again takes your newest choice about the screenshots', async t => {
  const b = box(t, { routes: { 'POST repos/jd/gizmo/pulls': { _exit: 1, _stderr: 'HTTP 502' } } })
  const p = await b.opening(`Board fits.${HEADED}`, [b.shot('a.png')])
  assert.equal((await b.approve(p.id, { skipImages: true })).ok, false)
  assert.equal(b.uploads(), 0)
  b.forge.serve({ 'POST repos/jd/gizmo/pulls': { html_url: pullUrl(7) } })
  assert.equal((await b.approve(p.id, { skipImages: false })).ok, true)
  assert.equal(b.uploads(), 1)
})

test('you can leave the screenshots out, and the text loses the places that named them', async t => {
  const b = box(t)
  const p = await b.opening(`Board fits. ![Before](a.png)${HEADED}`, [b.shot('a.png')])
  assert.equal((await b.approve(p.id, { skipImages: true })).ok, true)
  assert.deepEqual([b.uploads(), b.last()?.fields.body], [0, `Board fits. ${HEADED}`])
  const c = await b.propose({ kind: 'comment', prUrl: pullUrl(7), path: 'a.ts', line: 1, body: 'x' })
  assert.match((await b.approve(c.id, { skipImages: true })).message, /Only a new PR or a push/, 'never drops the choice silently and posts them')
})

test('approving a push posts its screenshots in one comment on the PR, unless you leave them out', async t => {
  for (const [prUrl, url, path, picture] of [
    [pullUrl(7), undefined, 'repos/jd/gizmo/issues/7/comments', ASSET],
    ['https://gitlab.com/g/gizmo/-/merge_requests/9', 'https://gitlab.com/g/gizmo.git', `${GL_PROJ}/merge_requests/9/notes`, '/uploads/abc/a.png'],
  ] as const) {
    const b = box(t, { url })
    const p = await b.propose({ kind: 'push', prUrl, images: [b.shot('a.png')] })
    const head = String(p.head).slice(0, 7)
    assert.match((await b.approve(p.id)).message, /and posted its screenshots$/)
    assert.deepEqual([b.last()?.path, b.last()?.fields.body], [path, `Screenshots of ${head}:\n\n![a.png](${picture})`])
    const c = box(t, { url })
    const skipped = await c.propose({ kind: 'push', prUrl, images: [c.shot('a.png')] })
    assert.equal((await c.approve(skipped.id, { skipImages: true })).ok, true)
    assert.deepEqual(c.forge.posts(), [])
  }
})

test('a video is called a video in the heading and the result, and leaving it out takes it from the text', async t => {
  const tag = `<video src="${ASSET}"></video>`
  const b = box(t)
  assert.equal((await b.approve((await b.opening(`Board fits.${HEADED}`, [b.video('flow.mp4')])).id)).ok, true)
  assert.equal(b.last()?.fields.body, `Board fits.${HEADED}\n\n## Videos\n\n${tag}`)
  const c = box(t)
  const p = await c.propose({ kind: 'push', prUrl: pullUrl(7), images: [c.shot('a.png'), c.video('flow.mp4')] })
  assert.match((await c.approve(p.id)).message, /and posted its screenshots and videos$/)
  assert.equal(c.last()?.fields.body, `Screenshots and videos of ${String(p.head).slice(0, 7)}:\n\n![a.png](${ASSET})\n\n${tag}`)
  const d = box(t)
  const skipped = await d.opening(`Board fits. ![After](flow.mp4)${HEADED}`, [d.video('flow.mp4')])
  assert.equal((await d.approve(skipped.id, { skipImages: true })).ok, true)
  assert.deepEqual([d.uploads(), d.last()?.fields.body], [0, `Board fits. ${HEADED}`])
})

test('a push that went out stays done when its screenshots can’t be posted, and says why', async t => {
  const b = box(t, { routes: { 'POST repos/jd/gizmo/issues/7/comments': { _exit: 1, _stderr: 'HTTP 422: Unprocessable Entity' } } })
  const p = await b.propose({ kind: 'push', prUrl: pullUrl(7), images: [b.shot('a.png')] })
  const r = await b.approve(p.id)
  assert.equal(r.ok, true, 'a second try would be refused, because the branch has moved')
  assert.match(r.message, /its screenshots weren’t posted \(.*422/)
  assert.equal(git(b.remote, 'rev-parse', 'feat'), p.head)
})

test('screenshots whose post got no answer after a push may be posted already', async t => {
  const b = box(t, { routes: { 'POST repos/jd/gizmo/issues/7/comments': { _exit: 1, _stderr: 'HTTP 502: Bad Gateway' } } })
  const p = await b.propose({ kind: 'push', prUrl: pullUrl(7), images: [b.shot('a.png')] })
  const r = await b.approve(p.id)
  assert.equal(r.ok, true)
  assert.match(r.message, /no answer came back about its screenshots \(.*502.*\), so they may be posted already/)
})
