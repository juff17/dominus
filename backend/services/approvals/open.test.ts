import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { type FakeForge, clock, execWith, fakeForge, git } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { open, openReview } from './open.ts'
import { SAFE_GIT } from '../../core/git.ts'
import type { Exec, Fetch, ProposeCx, RunCx, Stored } from './types.ts'
import { OnlyUserError, ProposeError } from './types.ts'
import { CLONE_URL, mrUrl, pullUrl, REPO_NAME } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-open-'))

const BRANCH = 'ENG-412-retry-payouts'
const GH_LIST = `repos/jd/gizmo/pulls?state=open&head=jd:${BRANCH}`
const GH_ROUTES = { 'repos/jd/gizmo': { default_branch: 'main' }, [GH_LIST]: [], 'POST repos/jd/gizmo/pulls': { html_url: pullUrl(7) } }
const GL_PROJ = 'projects/grp%2Fsub%2Fgizmo'
const GL_ROUTES = {
  [GL_PROJ]: { default_branch: 'main' },
  [`${GL_PROJ}/merge_requests?state=opened&source_branch=${BRANCH}`]: [],
  [`POST ${GL_PROJ}/merge_requests`]: { web_url: mrUrl(9) },
}
const HEADED = ['## Why', 'They failed.', '## What changed', 'Retries.', '## Blast radius', 'Nothing.', '## Verification', 'Unit tests.'].join('\n\n')
const BODY = `Retries payouts.\n\n${HEADED}`
const who = { session: 's1', pane: '', tmux: '' }

const noFetch: Fetch = async () => {
  throw new Error('nothing here fetches')
}

const refused = (message: RegExp) => (e: unknown) => {
  assert.ok(e instanceof ProposeError, `not a ProposeError: ${e}`)
  assert.match(e.message, message)
  return true
}

function box(t: TestContext, routes: Record<string, unknown> = GH_ROUTES, url = CLONE_URL) {
  const root = mkdtempSync(join(tmpdir(), 'open-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const remote = join(root, 'remote.git')
  const wt = join(root, 'wt')
  git(root, 'init', '-q', '--bare', '-b', 'main', remote)
  git(root, 'clone', '-q', remote, wt)
  writeFileSync(join(wt, 'pay.py'), 'retries = 0\n')
  git(wt, 'add', '.')
  git(wt, 'commit', '-qm', 'base')
  git(wt, 'push', '-q', 'origin', 'HEAD:main')
  git(wt, 'fetch', '-q', 'origin')
  git(wt, 'checkout', '-qb', BRANCH)
  for (const [i, text] of ['retries = 3\n', 'retries = 3\nbackoff = 2\n'].entries()) {
    writeFileSync(join(wt, 'pay.py'), text)
    git(wt, 'commit', '-qam', `step ${i}`)
  }
  const forge: FakeForge = fakeForge({ ...routes })
  const real = execWith(forge)
  const exec: Exec = (args, opts) => {
    const at = SAFE_GIT.length + 3
    if (args[0] === 'git' && args[at] === 'remote' && args[at + 1] === 'get-url') return Promise.resolve({ ok: true, out: `${url}\n`, err: '', exit: 0 })
    return real(args, opts)
  }
  const cx: ProposeCx = { exec, fetch: noFetch, history: () => [], env: {} }
  const propose = async (req: Record<string, unknown>): Promise<Stored> => {
    const built = await open.build({ kind: 'open', worktree: wt, title: 'ENG-412: Retry failed payouts', body: BODY, ...req }, who, cx)
    return { ...built, id: 'p1', status: 'pending', at: 1, session: 's1' } as Stored
  }
  const runCx: RunCx = { exec, fetch: noFetch, clock: clock(), env: {} }
  const approve = (p: Stored) => open.run(p, runCx)
  return { root, remote, wt, forge, propose, approve, exec }
}

test('its review is read against the base as it is now: commits the base has since leave it', async t => {
  const b = box(t)
  const p = await b.propose({})
  const [first, head] = (p.commits as { sha: string }[]).map(c => c.sha)
  const now = () => openReview({ exec: b.exec }, p)
  assert.deepEqual((await now()).commits.map(c => c.sha), [first, head])
  git(b.wt, 'push', '-q', 'origin', `${first}:refs/heads/main`)
  const after = await now()
  assert.deepEqual([after.from, after.commits.map(c => c.sha)], [first, [head]])
  git(b.wt, 'push', '-q', 'origin', `${head}:refs/heads/elsewhere`)
  git(b.remote, 'update-ref', 'refs/heads/main', head)
  assert.deepEqual((await now()).commits.map(c => c.sha), [head])
  git(b.wt, 'fetch', '-q', 'origin')
  assert.deepEqual(await now(), { from: head, commits: [] })
})

test('it lists the branch’s commits, then pushes them and opens the PR with the title and body shown', async t => {
  const b = box(t)
  const head = git(b.wt, 'rev-parse', 'HEAD')
  const p = await b.propose({ checks: [{ name: 'unit', isOk: true }] })
  assert.deepEqual([p.title, p.key, p.branch, p.base, p.remote, p.lease, p.head, p.pr_title, p.body], [
    'ENG-412 · Open PR: ENG-412: Retry failed payouts',
    'open',
    BRANCH,
    'main',
    'origin',
    '',
    head,
    'ENG-412: Retry failed payouts',
    BODY,
  ])
  assert.deepEqual((p.commits as { subject: string }[]).map(c => c.subject), ['step 0', 'step 1'])
  assert.equal(p.from, git(b.wt, 'rev-parse', 'origin/main'))
  assert.deepEqual(p.checks, [{ name: 'unit', ok: true }])
  assert.deepEqual([p.pr.key, p.pr.url, p.pr.forge, p.pr.repo, p.pr.ref], [`github.com/jd/gizmo@${BRANCH}`, '', 'github', REPO_NAME, BRANCH])
  assert.equal(p.command, `git push --receive-pack=git-receive-pack --no-follow-tags --no-recurse-submodules --force-with-lease=${BRANCH}: --end-of-options origin ${head}:refs/heads/${BRANCH}`)
  const ran = await b.approve({ ...p, body: 'Edited before approving.' })
  assert.deepEqual(ran, { message: `Pushed 2 commits to ${BRANCH} and opened https://github.com/jd/gizmo/pull/7`, extra: { url: pullUrl(7), head } })
  assert.equal(git(b.remote, 'rev-parse', BRANCH), head)
  assert.deepEqual(
    b.forge.posts().map(c => [c.path, c.fields]),
    [['repos/jd/gizmo/pulls', { title: 'ENG-412: Retry failed payouts', head: BRANCH, base: 'main', body: 'Edited before approving.' }]],
  )
})

test('on GitLab it opens an MR against the default branch', async t => {
  const b = box(t, GL_ROUTES, 'https://gitlab.com/grp/sub/gizmo.git')
  const p = await b.propose({})
  assert.equal(p.title, 'ENG-412 · Open MR: ENG-412: Retry failed payouts')
  assert.match((await b.approve(p)).message, /opened https:\/\/gitlab\.com\/grp\/sub\/gizmo\/-\/merge_requests\/9$/)
  assert.deepEqual(
    b.forge.posts().map(c => [c.cli, c.path, c.fields]),
    [['glab', `${GL_PROJ}/merge_requests`, { title: 'ENG-412: Retry failed payouts', source_branch: BRANCH, target_branch: 'main', description: BODY }]],
  )
})

test('a branch with an open PR is refused, pointing at propose_push, and so is opening once one appeared', async t => {
  const b = box(t, { ...GH_ROUTES, [GH_LIST]: [{ html_url: pullUrl(3) }] })
  await assert.rejects(b.propose({}), refused(/pull\/3 is already open for .*propose_push/))
  const c = box(t)
  const p = await c.propose({})
  c.forge.serve({ [GH_LIST]: [{ html_url: pullUrl(4) }] })
  await assert.rejects(c.approve(p), /pull\/4 is already open .*nothing was pushed/)
  assert.throws(() => git(c.remote, 'rev-parse', '--verify', '--quiet', BRANCH))
  assert.deepEqual(c.forge.posts(), [])
})

test('what it refuses to propose: bad fields, uncommitted work, the default branch, nothing new, a host it can’t name', async t => {
  const b = box(t)
  await assert.rejects(b.propose({ title: 'two\nlines' }), refused(/title must be one line/))
  await assert.rejects(b.propose({ body: ' ' }), refused(/body must be text/))
  await assert.rejects(b.propose({ worktree: 'wt' }), refused(/absolute path/))
  await assert.rejects(b.propose({ remote: '--upload-pack=x' }), refused(/isn’t one of the worktree’s remotes/))
  writeFileSync(join(b.wt, 'pay.py'), 'dirty\n')
  await assert.rejects(b.propose({}), refused(/uncommitted changes/))
  git(b.wt, 'checkout', '-q', '--', 'pay.py')
  git(b.wt, 'checkout', '-q', 'main')
  await assert.rejects(b.propose({}), refused(/main is the default branch/))
  git(b.wt, 'checkout', '-qb', 'ENG-412-empty')
  b.forge.serve({ 'repos/jd/gizmo/pulls?state=open&head=jd:ENG-412-empty': [] })
  await assert.rejects(b.propose({}), refused(/Nothing to open: ENG-412-empty has no commits past origin\/main/))
  const c = box(t, GH_ROUTES, 'git@git.acme.dev:jd/gizmo.git')
  await assert.rejects(c.propose({}), refused(/Can’t tell whether git\.acme\.dev is GitHub or GitLab: pass forge/))
  assert.equal((await c.propose({ forge: 'github' })).pr.host, 'git.acme.dev')
})

test('a remote branch it only moves forward is the lease; one with commits the worktree lacks is refused', async t => {
  const b = box(t)
  git(b.wt, 'push', '-q', 'origin', `HEAD~1:refs/heads/${BRANCH}`)
  const p = await b.propose({})
  assert.equal(p.lease, git(b.wt, 'rev-parse', 'HEAD~1'))
  await b.approve(p)
  assert.equal(git(b.remote, 'rev-parse', BRANCH), git(b.wt, 'rev-parse', 'HEAD'))
  const c = box(t)
  git(c.wt, 'push', '-q', 'origin', `origin/main:refs/heads/${BRANCH}`)
  git(c.wt, 'commit', '-q', '--allow-empty', '-m', 'local only')
  const other = join(c.root, 'other')
  git(c.root, 'clone', '-q', '-b', BRANCH, c.remote, other)
  git(other, 'commit', '-q', '--allow-empty', '-m', 'theirs')
  git(other, 'push', '-q', 'origin', BRANCH)
  git(c.wt, 'fetch', '-q', 'origin')
  await assert.rejects(c.propose({}), refused(/has commits .* doesn’t: pull or rebase them in first/))
})

test('a push the remote rejects fails the proposal with its reason and opens nothing', async t => {
  const b = box(t)
  const p = await b.propose({})
  const hook = join(b.remote, 'hooks', 'pre-receive')
  writeFileSync(hook, '#!/bin/sh\necho "protected by policy" >&2\nexit 1\n')
  chmodSync(hook, 0o755)
  await assert.rejects(b.approve(p), /protected by policy/)
  assert.deepEqual(b.forge.posts(), [])
})

test('someone pushing to the branch after the proposal stops it before anything is sent', async t => {
  const b = box(t)
  const p = await b.propose({})
  git(b.wt, 'push', '-q', 'origin', `origin/main:refs/heads/${BRANCH}`)
  await assert.rejects(b.approve(p), /Someone pushed to .* nothing was pushed/)
  assert.deepEqual(b.forge.posts(), [])
})

test('when the push went out but opening failed, trying again only opens it', async t => {
  const b = box(t, { ...GH_ROUTES, 'POST repos/jd/gizmo/pulls': { _exit: 1, _stderr: 'HTTP 422: Validation Failed' } })
  const p = await b.propose({})
  await assert.rejects(b.approve(p), /Pushed .* but the PR wasn’t opened \(.*422.*\)\. Try again opens it/)
  assert.equal(git(b.remote, 'rev-parse', BRANCH), p.head)
  b.forge.serve({ 'POST repos/jd/gizmo/pulls': { html_url: pullUrl(8) } })
  assert.match((await b.approve(p)).message, /opened https:\/\/github\.com\/jd\/gizmo\/pull\/8$/)
  assert.equal(b.forge.posts().length, 2)
})

test('opening a PR that got no answer looks for it, and says it may be open when it can’t tell', async t => {
  const b = box(t, { ...GH_ROUTES, 'POST repos/jd/gizmo/pulls': { _exit: 1, _stderr: 'HTTP 502: Bad Gateway' } })
  const p = await b.propose({})
  const isUnknown = (e: unknown) => e instanceof OnlyUserError && /^Pushed .*502.*may be open already/.test(e.message)
  await assert.rejects(b.approve(p), isUnknown)
  b.forge.serve({ [GH_LIST]: { message: 'not a list' } })
  await assert.rejects(b.approve(p), /no list in the answer/)
  assert.equal(b.forge.posts().length, 1)
  b.forge.serve({ [GH_LIST]: [{ html_url: pullUrl(7) }] })
  const ran = await b.approve({ ...p, result: { isForUser: true } })
  assert.deepEqual(ran, { message: `The earlier try opened ${pullUrl(7)}`, extra: { url: pullUrl(7), head: p.head } })
  await assert.rejects(b.approve(p), /already open/, 'a PR this proposal did not open is not claimed as its own')
  assert.equal(b.forge.posts().length, 1)
})

test('a branch that moved since the proposal, or a command changed in the file, is refused', async t => {
  const b = box(t)
  const p = await b.propose({})
  await assert.rejects(b.approve({ ...p, command: 'git push --mirror' }), /isn’t the one shown/)
  git(b.wt, 'commit', '-q', '--allow-empty', '-m', 'later')
  await assert.rejects(b.approve(p), /moved since the proposal/)
  assert.deepEqual(b.forge.posts(), [])
})

test('its handoff is kept apart from the body it posts, and may be left out', async t => {
  const b = box(t)
  const p = await b.propose({ handoff: '  Retries stay at 7.\n' })
  assert.deepEqual([p.handoff, p.body], ['Retries stay at 7.', BODY])
  await b.approve(p)
  const sent = JSON.stringify(b.forge.calls)
  assert.match(sent, /Retries payouts/)
  assert.doesNotMatch(sent, /stay at 7/)
  const c = box(t)
  assert.equal('handoff' in (await c.propose({})), false)
  await assert.rejects(c.propose({ handoff: 'x'.repeat(4001) }), refused(/4001 characters, 4000 at most/))
  await assert.rejects(c.propose({ handoff: 4 }), refused(/handoff must be text/))
})

const refusedHeadings = refused(/lacks ## Blast radius, ## Verification\. Add them/)
const PARTIAL = 'Retries payouts.\n\n## Why\n\n### What changed:\n\n```\n## Blast radius\n```\n<!-- ## Verification -->'

test('a description without a required heading is refused, naming each one, and Tradeoffs is never asked for', async t => {
  const b = box(t)
  await assert.rejects(b.propose({ body: PARTIAL }), refusedHeadings, 'a heading in a code block or a comment isn’t one')
  await assert.rejects(b.propose({ body: HEADED.replace('## Why', 'Why') }), refused(/lacks ## Why\. Add it/))
  assert.equal((await b.propose({ body: HEADED })).body, HEADED)
  const odd = HEADED.replace('They failed.', 'A `<!--` and a ``` in a sentence hid the rest.')
  assert.equal((await b.propose({ body: odd })).body, odd)
})

test('a repo with its own PR template is not held to Dominus’s headings, but a template the branch adds changes nothing', async t => {
  for (const path of ['.github/PULL_REQUEST_TEMPLATE.md', 'pull_request_template.md', 'docs/pull_request_template.txt', '.github/PULL_REQUEST_TEMPLATE/fix.md', '.gitlab/merge_request_templates/Default.md']) {
    const b = box(t)
    git(b.wt, 'checkout', '-q', 'main')
    mkdirSync(dirname(join(b.wt, path)), { recursive: true })
    writeFileSync(join(b.wt, path), '## Summary\n')
    git(b.wt, 'add', '.')
    git(b.wt, 'commit', '-qm', 'template')
    git(b.wt, 'push', '-q', 'origin', 'HEAD:main')
    git(b.wt, 'fetch', '-q', 'origin')
    git(b.wt, 'checkout', '-q', BRANCH)
    git(b.wt, 'rebase', '-q', 'origin/main')
    assert.equal((await b.propose({ body: PARTIAL })).body, PARTIAL, path)
  }
  const c = box(t)
  writeFileSync(join(c.wt, 'pull_request_template.md'), 'x')
  git(c.wt, 'add', '.')
  git(c.wt, 'commit', '-qm', 'template')
  await assert.rejects(c.propose({ body: PARTIAL }), refusedHeadings)
  const url = 'https://gitlab.com/grp/sub/gizmo.git'
  await assert.rejects(box(t, GL_ROUTES, url).propose({ body: PARTIAL }), refusedHeadings)
  const d = box(t, { ...GL_ROUTES, [GL_PROJ]: { default_branch: 'main', merge_requests_template: '## Summary' } }, url)
  assert.equal((await d.propose({ body: PARTIAL })).body, PARTIAL, 'the template in a GitLab project’s settings counts')
})
