import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { type FakeForge, clock, execWith, fakeForge, git, gitRepo } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'
import { BABYSIT_KINDS, handBack, loadNotes, mustAsk, notesPath, pushCommand } from './babysit.ts'
import { job } from './job.ts'
import { decide } from './policy.ts'
import { parsePrUrl } from '../../core/forge.ts'
import { SAFE_GIT } from '../../core/git.ts'
import type { Exec, Fetch, HistoryEntry, Kind, ProposeCx, RunCx, Stored } from './types.ts'
import { OutdatedError, ProposeError } from './types.ts'
import { CLONE_URL, GROUP_PROJECT, mrUrl, PROJECT, pullUrl, REPO_NAME } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-babysit-'))

const GH_SHA = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0'
const GL_SHA = '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c'
const GH_URL = pullUrl(91)
const GL_URL = mrUrl(91)
const GL_PROJ = 'projects/grp%2Fsub%2Fgizmo'
const MRS = `${GL_PROJ}/merge_requests/91`
const GH_KEY = 'github.com/jd/gizmo#91'
const who = { session: 's1', pane: '%7', tmux: '' }

const noFetch: Fetch = async () => {
  throw new Error('nothing here fetches')
}

const kindOf = (name: string): Kind => {
  const k = [...BABYSIT_KINDS, job].find(x => x.kinds.includes(name))
  if (!k) throw new Error(`no kind ${name}`)
  return k
}

const PAST_CHECK = 'A remote, sha or job id that an agent wrote got past its check. Accept only plain remote names, shas and job ids in their own form, because anything else could reach git’s argv or a forge API path as an option.'

const refused = (type: string, message: RegExp | string) => (e: unknown) => {
  assert.ok(e instanceof ProposeError, `not a ProposeError: ${e}`)
  assert.equal(e.type, type, e.message)
  if (typeof message === 'string') assert.equal(e.message, message)
  else assert.match(e.message, message)
  return true
}

function box(t: TestContext, routes: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'babysit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const forge: FakeForge = fakeForge(routes)
  const exec = execWith(forge)
  const env = { HOME: root, XDG_CACHE_HOME: join(root, 'cache') }
  const history: HistoryEntry[] = []
  const cx: ProposeCx = { exec, fetch: noFetch, history: () => history, env }
  const propose = async (req: Record<string, unknown>, session = 's1'): Promise<Stored> => {
    const built = await kindOf(String(req.kind)).build(req, { ...who, session }, cx)
    return { ...built, id: 'p1', status: 'pending', at: 1, session } as Stored
  }
  const runCx = (left = 170, through: Exec = exec): RunCx => ({ exec: through, fetch: noFetch, clock: clock(left), env })
  const approve = (p: Stored, left = 170, through: Exec = exec) => kindOf(p.kind).run(p, runCx(left, through))
  const notes = (values: Record<string, string>, url = GH_URL, session = 's1') => {
    const parsed = parsePrUrl(url)!
    const path = notesPath(env, parsed.repo, parsed.number, session)
    mkdirSync(join(root, 'cache', 'pr-babysit'), { recursive: true })
    writeFileSync(path, JSON.stringify(values))
    return path
  }
  return { root, forge, exec, env, cx, history, propose, approve, notes, runCx }
}

function pushable(b: ReturnType<typeof box>, local?: string) {
  const repo = gitRepo(b.root, local)
  b.notes({ lease_sha: repo.lease, worktree: repo.clone, branch: 'feat', remote: 'origin' })
  return repo
}

const COMMENT_55 = {
  'repos/jd/gizmo/pulls/comments/55': {
    user: { login: 'alice' },
    path: 'src/auth.py',
    line: 42,
    body: 'This checks the cache first.',
    html_url: `${GH_URL}#discussion_r55`,
  },
}

test('the notes are the babysitter’s file for this PR and session, read only for its own keys', t => {
  const b = box(t)
  const path = notesPath({ XDG_CACHE_HOME: '/c' }, { host: 'gitlab.internal:8443', project: 'grp/sub gizmo' }, 91, 's1')
  assert.equal(path, '/c/pr-babysit/gitlab.internal_8443_grp_sub_gizmo_91.s1.notes.json')
  assert.equal(notesPath({ HOME: '/h' }, { host: 'github.com', project: PROJECT }, 91, 's1'), '/h/.cache/pr-babysit/github.com_jd_gizmo_91.s1.notes.json')
  const written = b.notes({ worktree: '/w', lease_sha: 'abc', other: 'x', remote: 5 } as unknown as Record<string, string>)
  assert.deepEqual(loadNotes(written), { worktree: '/w', lease_sha: 'abc' })
  assert.deepEqual(loadNotes(join(b.root, 'nope.json')), {})
  writeFileSync(written, '{half')
  assert.deepEqual(loadNotes(written), {})
})

test('a reply holds the thread it answers, as the forge has it, and posts exactly its text there', async t => {
  const b = box(t, { ...COMMENT_55, 'repos/jd/gizmo/pulls/91': { title: 'Retry failed payouts' } })
  const p = await b.propose({ kind: 'reply', prUrl: GH_URL, threadId: 'rc:55', body: 'Fixed in 3f9a1c2.' })
  assert.deepEqual(
    { kind: p.kind, title: p.title, key: p.key, where: p.where, body: p.body, thread: p.thread },
    {
      kind: 'reply',
      title: 'gizmo PR!91 · Reply: @alice on src/auth.py:42',
      key: 'reply:rc:55',
      where: 'gizmo #91',
      body: 'Fixed in 3f9a1c2.',
      thread: { id: 'rc:55', author: 'alice', where: 'src/auth.py:42', body: 'This checks the cache first.', url: `${GH_URL}#discussion_r55`, reply_to: '55' },
    },
  )
  assert.deepEqual(p.pr, { key: GH_KEY, url: GH_URL, host: 'github.com', project: PROJECT, number: 91, forge: 'github', repo: REPO_NAME, ref: '#91', title: 'Retry failed payouts' })
  assert.equal('briefing' in p, false)
  assert.equal(mustAsk(p, b.cx), false)
  assert.deepEqual(b.forge.posts(), [], 'nothing posted before approval')
  assert.deepEqual(await b.approve(p), { message: 'Posted the reply to @alice' })
  const [post] = b.forge.posts()
  assert.equal(post.path, 'repos/jd/gizmo/pulls/91/comments/55/replies')
  assert.deepEqual(post.argv.slice(-2), ['-f', 'body=Fixed in 3f9a1c2.'])
})

test('a reply to a later comment in a thread goes to the thread’s first', async t => {
  const b = box(t, {
    'repos/jd/gizmo/pulls/comments/57': { user: { login: 'bob' }, path: 'src/auth.py', line: 42, in_reply_to_id: 55, body: 'Still slow?', html_url: `${GH_URL}#discussion_r57` },
  })
  const p = await b.propose({ kind: 'reply', prUrl: GH_URL, threadId: 'rc:57', body: 'Faster now.' })
  assert.equal((p.thread as Record<string, unknown>).reply_to, '55')
  await b.approve(p)
  assert.deepEqual(
    b.forge.posts().map(c => c.path),
    ['repos/jd/gizmo/pulls/91/comments/55/replies'],
  )
})

test('a conversation comment or a review is answered with a new comment', async t => {
  const b = box(t, { 'repos/jd/gizmo/issues/comments/9': { user: { login: 'bob' }, body: 'Why?' }, 'repos/jd/gizmo/pulls/91/reviews/3': { user: { login: 'amy' }, body: 'LGTM?' } })
  const p = await b.propose({ kind: 'reply', prUrl: GH_URL, threadId: 'ic:9', body: '@bob because.' })
  assert.deepEqual([p.title, (p.thread as Record<string, unknown>).url], ['gizmo PR!91 · Reply: @bob', GH_URL])
  await b.approve(p)
  const review = await b.propose({ kind: 'reply', prUrl: GH_URL, threadId: 'rv:3', body: 'Thanks.' })
  await b.approve(review)
  assert.deepEqual(
    b.forge.posts().map(c => c.path),
    ['repos/jd/gizmo/issues/91/comments', 'repos/jd/gizmo/issues/91/comments'],
  )
})

test('a GitLab reply finds its discussion and posts there', async t => {
  const b = box(t, {
    [`${MRS}/notes/301`]: {
      id: 301,
      author: { username: 'alice' },
      body: 'This loads every row.',
      position: { new_path: 'src/api/list.py', old_path: 'src/api/list.py', new_line: 42, old_line: null },
    },
    [`${MRS}/discussions`]: [
      { id: 'd0', notes: [{ id: 300 }] },
      { id: 'd1abc', notes: [{ id: 299 }, { id: 301 }] },
    ],
  })
  const p = await b.propose({ kind: 'reply', prUrl: GL_URL, threadId: 'note:301', body: 'Done in 3f9a1c2.' })
  assert.equal(p.title, 'gizmo MR!91 · Reply: @alice on src/api/list.py:42')
  assert.deepEqual(p.thread, { id: 'note:301', author: 'alice', where: 'src/api/list.py:42', body: 'This loads every row.', url: GL_URL })
  assert.deepEqual([p.pr.ref, p.pr.forge, p.pr.repo, p.where], ['!91', 'gitlab', REPO_NAME, 'gizmo !91'])
  b.forge.reset()
  assert.deepEqual(await b.approve(p), { message: 'Posted the reply to @alice' })
  assert.deepEqual(b.forge.paths(), [
    ['glab', 'GET', `${MRS}/discussions?per_page=100&page=1`],
    ['glab', 'POST', `${MRS}/discussions/d1abc/notes`],
  ])
  assert.deepEqual(b.forge.posts()[0].argv.slice(-2), ['-f', 'body=Done in 3f9a1c2.'])
})

test('a gone GitLab thread fails and sends nothing', async t => {
  const b = box(t, {
    [`${MRS}/notes/301`]: { author: { username: 'alice' }, body: 'x' },
    [`${MRS}/discussions`]: [{ id: 'd0', notes: [{ id: 300 }] }],
  })
  const p = await b.propose({ kind: 'reply', prUrl: GL_URL, threadId: 'note:301', body: 'x' })
  await assert.rejects(b.approve(p), /^Error: The thread for note 301 is gone$/)
  assert.deepEqual(b.forge.posts(), [])
})

test('only a comment id from a [comment] event is one, and a general GitLab note has no where', async t => {
  const b = box(t, { [`${MRS}/notes/5`]: { author: { username: 'carol' }, body: 'When?', position: null } })
  for (const cid of ['rc:301', 'note:abc', '301'])
    await assert.rejects(b.propose({ kind: 'reply', prUrl: GL_URL, threadId: cid, body: 'x' }), refused('invalid', `Not a comment id from a [comment] event: ${cid}`))
  const p = await b.propose({ kind: 'reply', prUrl: GL_URL, threadId: 'note:5', body: 'Friday.' })
  assert.equal(p.title, 'gizmo MR!91 · Reply: @carol')
  await assert.rejects(b.propose({ kind: 'reply', prUrl: GH_URL, threadId: 'rc:55' }), refused('invalid', /needs threadId and body/))
  await assert.rejects(b.propose({ kind: 'reply', prUrl: 'https://example.com/x', threadId: 'rc:55', body: 'x' }), refused('invalid', /Not a PR link/))
})

test('a briefed reply carries its briefing and always asks', async t => {
  const b = box(t, COMMENT_55)
  const p = await b.propose({ kind: 'reply', prUrl: GH_URL, threadId: 'rc:55', body: 'Good question.', briefing: 'A design choice: keep the cache, or drop it?' })
  assert.equal(p.briefing, 'A design choice: keep the cache, or drop it?')
  assert.equal(mustAsk(p, b.cx), true)
})

test('a reply naming its commit needs the saved worktree and carries the commit’s facts', async t => {
  const b = box(t, COMMENT_55)
  await assert.rejects(b.propose({ kind: 'reply', prUrl: GH_URL, threadId: 'rc:55', body: 'x', commit: 'abc1234' }), refused('invalid', /needs the worktree saved/))
  const { clone } = pushable(b)
  const head = git(clone, 'rev-parse', 'HEAD')
  const p = await b.propose({ kind: 'reply', prUrl: GH_URL, threadId: 'rc:55', body: 'x', commit: head.slice(0, 7) })
  assert.deepEqual(p.commit, { sha: head, subject: 'fix 1', added: 1, removed: 1, files: 1 })
  await assert.rejects(b.propose({ kind: 'reply', prUrl: GH_URL, threadId: 'rc:55', body: 'x', commit: '--output=/tmp/x' }), refused('invalid', /needs a commit sha/))
})

test('a step that could outrun the deadline sends nothing', async t => {
  const b = box(t, COMMENT_55)
  const p = await b.propose({ kind: 'reply', prUrl: GH_URL, threadId: 'rc:55', body: 'Fixed.' })
  await assert.rejects(b.approve(p, 89), /^Error: Ran out of time before sending it; nothing was sent$/)
  assert.deepEqual(b.forge.posts(), [])
})

test('a refused login says how to log in to that host, proposing or approving', async t => {
  const url = 'https://github.example.com/jd/gizmo/pull/91'
  const b = box(t, {
    'repos/jd/gizmo/actions/jobs/77': { name: 'unit' },
    'POST repos/jd/gizmo/actions/jobs/77/rerun': { _exit: 1, _stderr: 'HTTP 401: Bad credentials' },
    'repos/jd/gizmo/actions/jobs/78': { _exit: 1, _stderr: 'gh: Bad credentials (HTTP 401)' },
  })
  const p = await b.propose({ kind: 'retry', prUrl: url, job: { id: '77', name: 'unit' } })
  await assert.rejects(b.approve(p), (e: unknown) => {
    assert.ok(e instanceof Error)
    assert.ok(e.message.startsWith('gh isn’t logged in to github.example.com, '), e.message)
    assert.ok(e.message.endsWith(' (HTTP 401: Bad credentials)'), e.message)
    return true
  })
  assert.ok(b.forge.calls.every(c => c.argv[2] === 'github.example.com'))
  await assert.rejects(b.propose({ kind: 'retry', prUrl: url, job: { id: '78', name: 'unit' } }), refused('forge-failed', /^gh isn’t logged in to github\.example\.com, .* \(gh: Bad credentials \(HTTP 401\)\)$/))
})

test('a GitLab retry takes the job’s facts and retries on approval', async t => {
  const b = box(t, { [`${GL_PROJ}/jobs/12`]: { id: 12, name: 'lint', stage: 'test', commit: { id: GL_SHA } }, [MRS]: { iid: 91, sha: GL_SHA } })
  const p = await b.propose({ kind: 'retry', prUrl: GL_URL, job: { id: '12', name: 'whatever' }, reason: 'runner lost' })
  assert.deepEqual(p.job, { id: '12', name: 'lint', reason: 'runner lost', stage: 'test', sha: GL_SHA })
  assert.deepEqual([p.title, p.key, p.where], ['gizmo MR!91 · Retry job: lint', 'retry:12', 'gizmo !91'])
  b.forge.reset()
  assert.deepEqual(await b.approve(p), { message: 'Retried lint' })
  assert.deepEqual(b.forge.paths(), [
    ['glab', 'GET', MRS],
    ['glab', 'POST', `${GL_PROJ}/jobs/12/retry`],
  ])
})

test('a job from an older head than the PR’s runs nothing', async t => {
  const b = box(t, { [`${GL_PROJ}/jobs/12`]: { name: 'lint', stage: 'test', commit: { id: GL_SHA } }, [MRS]: { sha: GL_SHA } })
  const p = await b.propose({ kind: 'retry', prUrl: GL_URL, job: { id: '12', name: 'lint' } })
  b.forge.serve({ [MRS]: { sha: '9'.repeat(40) } })
  await assert.rejects(b.approve(p), (e: unknown) => e instanceof OutdatedError && e.message === 'lint is from 0f1e2d3, but the MR is at 9999999 now; nothing was run')
  assert.deepEqual(b.forge.posts(), [])
})

test('the sha can come from the pipeline, and a job GitLab doesn’t know has none', async t => {
  const b = box(t, { [`${GL_PROJ}/jobs/13`]: { name: 'unit', pipeline: { sha: GL_SHA } }, [`${GL_PROJ}/jobs/14`]: {} })
  const unit = await b.propose({ kind: 'retry', prUrl: GL_URL, job: { id: '13', name: 'unit' } })
  assert.equal((unit.job as Record<string, unknown>).sha, GL_SHA)
  const p = await b.propose({ kind: 'retry', prUrl: GL_URL, job: { id: '14', name: 'e2e' } })
  assert.deepEqual(p.job, { id: '14', name: 'e2e', reason: '', stage: '' })
  b.forge.reset()
  assert.deepEqual(await b.approve(p), { message: 'Retried e2e' })
  assert.deepEqual(b.forge.paths(), [['glab', 'POST', `${GL_PROJ}/jobs/14/retry`]])
})

test('a merged-results pipeline’s job is held to the PR head it tests', async t => {
  const b = box(t, {
    [`${GL_PROJ}/jobs/20`]: { name: 'e2e', stage: 'test', commit: { id: 'm1' }, pipeline: { ref: 'refs/merge-requests/91/merge', sha: 'm1' } },
    [MRS]: { sha: GL_SHA },
    [`${GL_PROJ}/repository/commits/m1`]: { parent_ids: ['b0', GL_SHA] },
  })
  const p = await b.propose({ kind: 'retry', prUrl: GL_URL, job: { id: '20', name: 'e2e' } })
  assert.equal((p.job as Record<string, unknown>).sha, GL_SHA)
})

test('a GitLab manual job that deploys always asks, and plays once approved', async t => {
  const b = box(t, { [`${GL_PROJ}/jobs/15`]: { name: 'deploy:staging', stage: 'deploy', commit: { id: GL_SHA } }, [MRS]: { sha: GL_SHA } })
  const p = await b.propose({ kind: 'manual', prUrl: GL_URL, job: { id: '15', name: 'deploy:staging', stage: 'deploy' } })
  assert.deepEqual([p.kind, p.title], ['manual', 'gizmo MR!91 · Run job: deploy:staging'])
  assert.equal(mustAsk(p, b.cx), true)
  assert.deepEqual(await b.approve(p), { message: 'Started deploy:staging' })
  assert.equal(b.forge.posts()[0].path, `${GL_PROJ}/jobs/15/play`)
})

test('the job’s real name and stage decide whether it deploys, never the agent’s', async t => {
  const b = box(t, { [`${GL_PROJ}/jobs/16`]: { name: 'smoke', stage: 'production-checks' }, [`${GL_PROJ}/jobs/6`]: { name: 'lint:slow', stage: 'test' } })
  assert.equal(mustAsk(await b.propose({ kind: 'manual', prUrl: GL_URL, job: { id: '16', name: 'lint', stage: 'test' } }), b.cx), true)
  assert.equal(mustAsk(await b.propose({ kind: 'manual', prUrl: GL_URL, job: { id: '6', name: 'lint:slow', stage: 'test' } }), b.cx), false)
})

test('a GitLab deploy is a play', async t => {
  const b = box(t, { [`${GL_PROJ}/jobs/17`]: { name: 'ship', stage: 'release' } })
  const p = await b.propose({ kind: 'deploy', prUrl: GL_URL, job: { id: '17', name: 'ship' } })
  assert.equal(p.title, 'gizmo MR!91 · Deploy: ship')
  assert.deepEqual(await b.approve(p), { message: 'Started ship' })
  assert.equal(b.forge.posts()[0].path, `${GL_PROJ}/jobs/17/play`)
})

const GH_JOBS: Record<string, unknown> = {
  'repos/jd/gizmo/pulls/91': { head: { sha: GH_SHA } },
  'repos/jd/gizmo/actions/runs/5': { id: 5, status: 'completed' },
  'repos/jd/gizmo/actions/runs/900': { id: 900, head_sha: GH_SHA },
  'repos/jd/gizmo/actions/jobs/77': { name: 'unit', head_sha: GH_SHA, run_id: 5 },
}

test('a GitHub manual workflow run is a deployment, approved as a run', async t => {
  const b = box(t, GH_JOBS)
  const p = await b.propose({ kind: 'manual', prUrl: GH_URL, job: { id: 'run:900', name: 'Fork CI' } })
  assert.deepEqual([p.kind, p.title, p.key], ['deploy', 'gizmo PR!91 · Deploy: Fork CI', 'deploy:run:900'])
  assert.deepEqual(p.job, { id: 'run:900', name: 'Fork CI', reason: '', stage: '', sha: GH_SHA, run_id: '900' })
  b.forge.reset()
  assert.deepEqual(await b.approve(p), { message: 'Approved workflow run Fork CI' })
  assert.deepEqual(b.forge.paths(), [
    ['gh', 'GET', 'repos/jd/gizmo/pulls/91'],
    ['gh', 'POST', 'repos/jd/gizmo/actions/runs/900/approve'],
  ])
})

test('a GitHub retry reruns the job under its real name', async t => {
  const b = box(t, GH_JOBS)
  const p = await b.propose({ kind: 'retry', prUrl: GH_URL, job: { id: '77', name: 'x' } })
  assert.deepEqual(p.job, { id: '77', name: 'unit', reason: '', stage: '', sha: GH_SHA, run_id: 5 })
  assert.equal(p.title, 'gizmo PR!91 · Retry job: unit')
  b.forge.reset()
  assert.deepEqual(await b.approve(p), { message: 'Retried unit' })
  assert.deepEqual(b.forge.paths(), [
    ['gh', 'GET', 'repos/jd/gizmo/pulls/91'],
    ['gh', 'GET', 'repos/jd/gizmo/actions/runs/5'],
    ['gh', 'POST', 'repos/jd/gizmo/actions/jobs/77/rerun'],
  ])
  assert.deepEqual(b.forge.posts()[0].argv, ['api', '--hostname', 'github.com', '-X', 'POST', 'repos/jd/gizmo/actions/jobs/77/rerun'])
})

test('a GitHub retry approved while its run still goes is scheduled, and reruns once the run ends', async t => {
  const b = box(t, { ...GH_JOBS, 'repos/jd/gizmo/actions/runs/5': { id: 5, status: 'in_progress' } })
  const p = await b.propose({ kind: 'retry', prUrl: GH_URL, job: { id: '77', name: 'unit' } })
  b.forge.reset()
  assert.deepEqual(await b.approve(p), { message: 'Runs when run 5 ends: GitHub retries a job only once its whole run has ended', isLater: true })
  assert.deepEqual(b.forge.posts(), [])
  assert.equal(await job.isDue?.(p, b.runCx()), false)
  b.forge.serve({ 'repos/jd/gizmo/actions/runs/5': { id: 5, status: 'completed' } })
  assert.equal(await job.isDue?.(p, b.runCx()), true)
  assert.deepEqual(await b.approve(p), { message: 'Retried unit' })
  assert.deepEqual(b.forge.posts().map(c => c.path), ['repos/jd/gizmo/actions/jobs/77/rerun'])
})

test('an outside status or a workflow run is never a retry', async t => {
  const b = box(t, GH_JOBS)
  await assert.rejects(b.propose({ kind: 'retry', prUrl: GH_URL, job: { id: 'status:ci/jenkins', name: 'jenkins' } }), refused('invalid', /outside CI/))
  await assert.rejects(b.propose({ kind: 'retry', prUrl: GH_URL, job: { id: 'run:5', name: 'fork workflow' } }), refused('invalid', /run: id/))
  await assert.rejects(b.propose({ kind: 'retry', prUrl: GH_URL, job: { id: '../x', name: 'x' } }), refused('invalid', /needs a job id/), PAST_CHECK)
  await assert.rejects(b.propose({ kind: 'retry', prUrl: GH_URL, job: { id: '77' } }), refused('invalid', /needs job.id and job.name/))
  const base = { id: 'x', status: 'pending', at: 1, session: 's1', title: '', key: '', pr: { key: GH_KEY, url: GH_URL, number: 91, forge: 'github', repo: REPO_NAME, ref: '#91' } }
  await assert.rejects(b.approve({ ...base, kind: 'retry', job: { id: 'status:ci/jenkins', name: 'jenkins' } }), /outside CI status/)
  await assert.rejects(b.approve({ ...base, kind: 'retry', job: { id: 'run:900', name: 'Fork CI' } }), /only run as a deployment/)
})

test('a GitHub job’s stage is its name before the slash, never the agent’s guess', async t => {
  const pending = { 'repos/jd/gizmo/actions/runs/9/pending_deployments': [{ environment: { id: 3, name: 'Approval' }, current_user_can_approve: true }] }
  const b = box(t, { 'repos/jd/gizmo/actions/jobs/5': { name: 'extra / approval', run_id: 9 }, 'repos/jd/gizmo/actions/jobs/6': { name: 'deploy', run_id: 9 }, ...pending })
  const p = await b.propose({ kind: 'manual', prUrl: GH_URL, job: { id: '5', name: 'approval', stage: 'approval' } })
  assert.equal((p.job as Record<string, unknown>).stage, 'extra')
  const q = await b.propose({ kind: 'manual', prUrl: GH_URL, job: { id: '6', name: 'deploy', stage: 'approval' } })
  assert.equal((q.job as Record<string, unknown>).stage, '')
})

const pendingOf = (...envs: [number, string, boolean][]) => ({
  'repos/jd/gizmo/actions/runs/9/pending_deployments': envs.map(([id, name, can]) => ({ environment: { id, name }, current_user_can_approve: can })),
})

test('only environments the user can approve are proposed, and approved in order of their ids', async t => {
  const b = box(t, { 'repos/jd/gizmo/actions/jobs/5': { name: 'deploy', run_id: 9 }, ...pendingOf([3, 'qa', true], [1, 'staging', true], [2, 'production', false]) })
  const p = await b.propose({ kind: 'deploy', prUrl: GH_URL, job: { id: '5', name: 'deploy' } })
  assert.equal(p.title, 'gizmo PR!91 · Deploy: deploy (qa, staging)')
  assert.deepEqual((p.job as Record<string, unknown>).environments, [
    { id: 3, name: 'qa' },
    { id: 1, name: 'staging' },
  ])
  assert.deepEqual(await b.approve(p), { message: 'Approved the deployment for deploy' })
  const [post] = b.forge.posts()
  assert.equal(post.path, 'repos/jd/gizmo/actions/runs/9/pending_deployments')
  assert.deepEqual(post.argv, [
    'api',
    '--hostname',
    'github.com',
    '-X',
    'POST',
    post.path,
    '-f',
    'state=approved',
    '-f',
    'comment=Approved from pr-babysit',
    '-F',
    'environment_ids[]=1',
    '-F',
    'environment_ids[]=3',
  ])
})

test('a deployment nobody can approve, or with no run, is not proposed; a GitHub manual job is one', async t => {
  const b = box(t, { 'repos/jd/gizmo/actions/jobs/5': { name: 'deploy', run_id: 9 }, 'repos/jd/gizmo/actions/jobs/6': { name: 'deploy' }, ...pendingOf([2, 'production', false]) })
  await assert.rejects(b.propose({ kind: 'deploy', prUrl: GH_URL, job: { id: '5', name: 'deploy' } }), refused('invalid', 'Nothing you can approve is waiting on 5'))
  await assert.rejects(b.propose({ kind: 'deploy', prUrl: GH_URL, job: { id: '6', name: 'deploy' } }), refused('invalid', 'Nothing you can approve is waiting on 6: GitHub names no workflow run for it'))
  await assert.rejects(b.propose({ kind: 'manual', prUrl: GH_URL, job: { id: '6', name: 'e2e' } }), refused('invalid', /Nothing you can approve/))
  b.forge.serve({ 'repos/jd/gizmo/actions/jobs/5': { name: 'e2e', run_id: 9 }, ...pendingOf([3, 'qa', true]) })
  const p = await b.propose({ kind: 'manual', prUrl: GH_URL, job: { id: '5', name: 'e2e' } })
  assert.deepEqual([p.kind, p.title], ['deploy', 'gizmo PR!91 · Deploy: e2e (qa)'])
})

test('what a deployment waited on changing since it was proposed approves nothing', async t => {
  const b = box(t, { 'repos/jd/gizmo/actions/jobs/5': { name: 'deploy', run_id: 9 }, ...pendingOf([1, 'staging', true], [3, 'qa', true]) })
  const p = await b.propose({ kind: 'deploy', prUrl: GH_URL, job: { id: '5', name: 'deploy' } })
  b.forge.serve(pendingOf([1, 'staging', true], [3, 'qa', false]))
  await assert.rejects(b.approve(p), /^Error: What deploy waited on changed since it was proposed; nothing was approved$/)
  b.forge.serve(pendingOf([2, 'production', true]))
  await assert.rejects(b.approve(p), /nothing was approved/)
  assert.deepEqual(b.forge.posts(), [])
  b.forge.serve(pendingOf([1, 'staging', true], [3, 'qa', true], [2, 'production', true]))
  await b.approve(p)
  assert.ok(!b.forge.posts()[0].argv.includes('environment_ids[]=2'))
})

test('a token that may not approve deployments says what it needs', async t => {
  const b = box(t, {
    'repos/jd/gizmo/actions/jobs/5': { name: 'deploy', run_id: 9 },
    'GET repos/jd/gizmo/actions/runs/9/pending_deployments': [{ environment: { id: 1, name: 'staging' }, current_user_can_approve: true }],
    'POST repos/jd/gizmo/actions/runs/9/pending_deployments': { _exit: 1, _stderr: 'gh: Resource not accessible by personal access token (HTTP 403)' },
  })
  const p = await b.propose({ kind: 'deploy', prUrl: GH_URL, job: { id: '5', name: 'deploy' } })
  await assert.rejects(b.approve(p), (e: unknown) => {
    assert.ok(e instanceof Error)
    assert.match(e.message, /Deployments: Read and write/)
    assert.match(e.message, /Don’t propose it again/)
    return true
  })
  b.forge.serve({ 'POST repos/jd/gizmo/actions/runs/9/pending_deployments': { _exit: 1, _stderr: 'HTTP 403: API rate limit exceeded' } })
  await assert.rejects(b.approve(p), /^Error: HTTP 403: API rate limit exceeded$/)
})

test('a retry or manual job that deploys always asks, and a retry asks once it ran on its own on this PR', async t => {
  const b = box(t, { 'repos/jd/gizmo/actions/jobs/80': { name: 'deploy-prod', head_sha: '' }, 'repos/jd/gizmo/actions/jobs/77': { name: 'test:integration' }, 'repos/jd/gizmo/actions/jobs/78': { name: 'test:integration' } })
  const deploying = await b.propose({ kind: 'retry', prUrl: GH_URL, job: { id: '80', name: 'harmless' } })
  assert.equal(deploying.title, 'gizmo PR!91 · Retry job: deploy-prod')
  assert.equal(mustAsk(deploying, b.cx), true)
  const first = await b.propose({ kind: 'retry', prUrl: GH_URL, job: { id: '77', name: 'test:integration' } })
  assert.equal(mustAsk(first, b.cx), false)
  b.history.push({ pr: 'github.com/jd/gizmo#92', kind: 'retry', job: '77', name: 'test:integration', ok: true, auto: true })
  b.history.push({ pr: GH_KEY, kind: 'retry', job: '77', name: 'test:integration', ok: true, auto: false })
  assert.equal(mustAsk(first, b.cx), false)
  b.history.push({ pr: GH_KEY, kind: 'retry', job: '77', name: 'test:integration', ok: true, auto: true })
  assert.equal(mustAsk(await b.propose({ kind: 'retry', prUrl: GH_URL, job: { id: '78', name: 'test:integration' } }), b.cx), true)
})

const GL_PIPE = 'https://gitlab.com/grp/sub/gizmo/-/pipelines/700'
const GH_RUN = 'https://github.com/jd/gizmo/actions/runs/5'

test('a job on a pipeline outside a PR names the pipeline, and must be one of its jobs', async t => {
  const b = box(t, {
    [`${GL_PROJ}/jobs/12`]: { id: 12, name: 'lint', stage: 'test', commit: { id: GL_SHA }, pipeline: { id: 700, ref: 'main' } },
    [`${GL_PROJ}/jobs/13`]: { id: 13, name: 'unit', stage: 'test', pipeline: { id: 699 } },
  })
  const p = await b.propose({ kind: 'retry', pipelineUrl: GL_PIPE, job: { id: '12', name: 'lint' }, reason: 'runner lost' })
  assert.deepEqual(p.pr, { key: 'gitlab.com/grp/sub/gizmo/pipelines/700', url: GL_PIPE, host: 'gitlab.com', project: GROUP_PROJECT, number: 700, forge: 'gitlab', repo: REPO_NAME, ref: 'pipeline #700', isPipeline: true })
  assert.equal(p.where, 'gizmo pipeline #700')
  await assert.rejects(b.propose({ kind: 'retry', pipelineUrl: GL_PIPE, job: { id: '13', name: 'unit' } }), refused('invalid', /isn’t one of pipeline 700’s/))
  await assert.rejects(b.propose({ kind: 'retry', pipelineUrl: GL_PIPE, prUrl: GL_URL, job: { id: '12', name: 'lint' } }), refused('invalid', /not both/))
  await assert.rejects(b.propose({ kind: 'retry', pipelineUrl: GL_URL, job: { id: '12', name: 'lint' } }), refused('invalid', /Not a GitLab pipeline/))
  b.forge.reset()
  assert.deepEqual(await b.approve(p), { message: 'Retried lint' })
  assert.deepEqual(b.forge.paths(), [['glab', 'POST', `${GL_PROJ}/jobs/12/retry`]])
})

test('a GitHub run outside a PR retries only its own jobs', async t => {
  const b = box(t, { ...GH_JOBS, 'repos/jd/gizmo/actions/runs/5': { id: 5, event: 'push', status: 'completed', pull_requests: [] }, 'repos/jd/gizmo/actions/jobs/78': { name: 'other', run_id: 6 } })
  const p = await b.propose({ kind: 'retry', pipelineUrl: GH_RUN, job: { id: '77', name: 'unit' } })
  assert.deepEqual([p.title, p.where, p.pr.key], ['gizmo run #5 · Retry job: unit', 'gizmo run #5', 'github.com/jd/gizmo/pipelines/5'])
  await assert.rejects(b.propose({ kind: 'retry', pipelineUrl: GH_RUN, job: { id: '78', name: 'other' } }), refused('invalid', /isn’t one of run 5’s/))
  b.forge.reset()
  assert.deepEqual(await b.approve(p), { message: 'Retried unit' })
  assert.deepEqual(b.forge.paths(), [['gh', 'GET', 'repos/jd/gizmo/actions/runs/5'], ['gh', 'POST', 'repos/jd/gizmo/actions/jobs/77/rerun']])
})

test('a retry on a PR’s run is refused once the PR has a newer head, so it never cancels the newer run', async t => {
  const run = { id: 5, event: 'pull_request', status: 'completed', pull_requests: [{ number: 91 }] }
  const old = box(t, { ...GH_JOBS, 'repos/jd/gizmo/actions/runs/5': run, 'repos/jd/gizmo/pulls/91': { head: { sha: 'f'.repeat(40) } } })
  await assert.rejects(old.propose({ kind: 'retry', pipelineUrl: GH_RUN, job: { id: '77', name: 'unit' } }), refused('invalid', /^unit is from a1b2c3d, but the PR is at fffffff now\. Retry the newest head’s run instead$/))
  const b = box(t, { ...GH_JOBS, 'repos/jd/gizmo/actions/runs/5': run })
  const p = await b.propose({ kind: 'retry', pipelineUrl: GH_RUN, job: { id: '77', name: 'unit' } })
  assert.equal((p.job as Record<string, unknown>).pr_number, 91)
  b.forge.serve({ 'repos/jd/gizmo/pulls/91': { head: { sha: 'f'.repeat(40) } } })
  await assert.rejects(b.approve(p), /^Error: unit is from a1b2c3d, but the PR is at fffffff now; nothing was run$/)
  assert.deepEqual(b.forge.posts(), [])
})

test('on a pipeline, a retry runs on its own unless Approvals says otherwise, once a job; a manual job always asks', async t => {
  const b = box(t, {
    [`${GL_PROJ}/jobs/12`]: { id: 12, name: 'lint', stage: 'test', pipeline: { id: 700 } },
    [`${GL_PROJ}/jobs/15`]: { id: 15, name: 'smoke', stage: 'test', pipeline: { id: 700 } },
  })
  const retry = await b.propose({ kind: 'retry', pipelineUrl: GL_PIPE, job: { id: '12', name: 'lint' } })
  assert.equal(decide(retry, rulesWith()).policy, 'auto')
  assert.equal(decide(retry, rulesWith({ 'gitlab-flaky-pipeline-retry': { gate: 'ask' }, 'gitlab-flaky-pr-retry': { gate: 'auto' } })).policy, 'ask')
  assert.equal(mustAsk(retry, b.cx), false)
  b.history.push({ pr: 'gitlab.com/grp/sub/gizmo/pipelines/700', kind: 'retry', job: '12', name: 'lint', ok: true, auto: true })
  assert.equal(mustAsk(retry, b.cx), true)
  const onPr = { ...retry, pr: { ...retry.pr, isPipeline: false } } as Stored
  assert.equal(decide(onPr, rulesWith()).policy, 'ask')
  const manual = await b.propose({ kind: 'manual', pipelineUrl: GL_PIPE, job: { id: '15', name: 'smoke' } })
  assert.equal(mustAsk(manual, b.cx), true)
})

test('a push lists its commits and pushes with the lease, exactly the command shown', async t => {
  const b = box(t)
  const { remote, clone, lease } = pushable(b)
  const head = git(clone, 'rev-parse', 'HEAD')
  const p = await b.propose({
    kind: 'push',
    prUrl: GH_URL,
    worktree: clone,
    checks: [
      { name: 'lint', isOk: true },
      { name: 'unit tests 214', isOk: true },
      { name: 'e2e', isOk: false },
    ],
    commitNotes: [{ sha: head.slice(0, 7), note: '#9 @bob' }],
  })
  assert.deepEqual([p.title, p.key, p.where, p.head, p.lease, p.remote_head], ['feat · Push: 2 commits', 'push', 'gizmo #91', head, lease, lease])
  assert.deepEqual([p.worktree, p.remote, p.branch, p.base, p.base_remote, p.local], [clone, 'origin', 'feat', '', '', 'babysit-PR91'])
  const commits = p.commits as Record<string, unknown>[]
  assert.deepEqual(
    commits.map(c => [c.subject, c.added, c.removed, c.files, c.note]),
    [
      ['fix 0', 1, 0, 1, ''],
      ['fix 1', 1, 1, 1, '#9 @bob'],
    ],
  )
  assert.deepEqual(p.checks, [
    { name: 'lint', ok: true },
    { name: 'unit tests 214', ok: true },
    { name: 'e2e', ok: false },
  ])
  assert.deepEqual(p.removes, [])
  assert.equal(p.command, `git push --receive-pack=git-receive-pack --no-follow-tags --no-recurse-submodules --force-with-lease=feat:${lease} --end-of-options origin ${head}:refs/heads/feat`)
  assert.equal(mustAsk(p, b.cx), false)
  const did = { message: `Pushed 2 commits to feat, now at ${head.slice(0, 7)}`, extra: { head } }
  assert.deepEqual(await b.approve(p), did)
  assert.deepEqual(await b.approve(p), did, 'one cut off after it landed is finished by trying again, not blamed on someone else')
  assert.equal(git(remote, 'rev-parse', 'feat'), head)
})

test('a push may carry a short handoff', async t => {
  const b = box(t)
  const { clone } = pushable(b)
  const req = { kind: 'push', prUrl: GH_URL, worktree: clone }
  assert.equal((await b.propose({ ...req, handoff: 'Dropped the cache.' })).handoff, 'Dropped the cache.')
  assert.equal('handoff' in (await b.propose(req)), false)
  await assert.rejects(b.propose({ ...req, handoff: 'x'.repeat(1201) }), refused('invalid', /1200 at most/))
})

test('a push from a babysit resumed on an old babysit/<number> branch still goes out', async t => {
  const b = box(t)
  const { remote, clone } = pushable(b, 'babysit/91')
  const head = git(clone, 'rev-parse', 'HEAD')
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  assert.deepEqual([p.branch, p.local], ['feat', 'babysit/91'])
  assert.deepEqual(await b.approve(p), { message: `Pushed 2 commits to feat, now at ${head.slice(0, 7)}`, extra: { head } })
  assert.equal(git(remote, 'rev-parse', 'feat'), head)
})

test('a push in an LFS repo sends its large files first', async t => {
  const b = box(t)
  const { clone } = pushable(b)
  mkdirSync(join(clone, 'assets'))
  writeFileSync(join(clone, 'assets', '.gitattributes'), '*.png filter=lfs diff=lfs merge=lfs -text\n')
  git(clone, 'add', 'assets/.gitattributes')
  git(clone, 'commit', '-qm', 'track pictures')
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  const steps: string[] = []
  const at = SAFE_GIT.length + 3
  const recorded: Exec = async (args, opts) => {
    if (args[0] === 'git') steps.push(args.slice(at, at + 2).join(' '))
    if (args[0] === 'git' && args[at] === 'lfs') return { ok: true, out: '', err: '', exit: 0 }
    return b.exec(args, opts)
  }
  await b.approve(p, 170, recorded)
  assert.ok(steps.indexOf('lfs push') >= 0, steps.join(', '))
  assert.ok(steps.indexOf('lfs push') < steps.indexOf('push --receive-pack=git-receive-pack'), 'git lfs push must run before the branch push, because SAFE_GIT turns off the pre-push hook that would upload the LFS objects.')
})

test('notes naming no remote of the worktree, no sha, or another worktree are refused', async t => {
  const b = box(t)
  const { clone, lease } = pushable(b)
  const good = { lease_sha: lease, worktree: clone, branch: 'feat', remote: 'origin' }
  for (const bad of [{ remote: '--upload-pack=touch /tmp/x #' }, { remote: 'fork' }, { lease_sha: '--output=/tmp/x' }, { worktree: `${clone}/nope` }]) {
    b.notes({ ...good, ...bad })
    await assert.rejects(b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone }), refused('invalid', /save it again|needs a commit sha|isn’t the worktree this babysit saved/), `${JSON.stringify(bad)}: ${PAST_CHECK}`)
  }
})

test('a push’s worktree is a git worktree’s folder, the one the babysit saved', async t => {
  const b = box(t)
  pushable(b)
  const plain = join(b.root, 'plain')
  mkdirSync(plain)
  await assert.rejects(b.propose({ kind: 'push', prUrl: GH_URL, worktree: plain }), refused('not-a-worktree', /isn’t a git worktree’s folder/))
  await assert.rejects(b.propose({ kind: 'push', prUrl: GH_URL, worktree: 'clone' }), refused('invalid', /absolute path/))
  const second = join(b.root, 'second')
  mkdirSync(second)
  const other = gitRepo(second)
  await assert.rejects(b.propose({ kind: 'push', prUrl: GH_URL, worktree: other.clone }), refused('invalid', /isn’t the worktree this babysit saved/))
})

test('a push is refused when someone pushed since the lease, and their commit stays', async t => {
  const b = box(t)
  const { remote, clone, lease } = pushable(b)
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  const other = join(b.root, 'other')
  git(b.root, 'clone', '-q', '-b', 'feat', remote, other)
  writeFileSync(join(other, 'x'), 'x')
  git(other, 'add', '.')
  git(other, 'commit', '-qm', 'theirs')
  git(other, 'push', '-q', 'origin', 'feat')
  const theirs = git(other, 'rev-parse', 'HEAD')
  await assert.rejects(b.approve(p), new RegExp(`Someone pushed to feat since ${lease.slice(0, 7)} \\(now ${theirs.slice(0, 7)}\\); nothing was pushed`))
  assert.equal(git(remote, 'rev-parse', 'feat'), theirs)
})

test('a push is refused when the branch moved after the proposal', async t => {
  const b = box(t)
  const { remote, clone, lease } = pushable(b)
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  writeFileSync(join(clone, 'late.py'), 'x')
  git(clone, 'add', '.')
  git(clone, 'commit', '-qm', 'late')
  await assert.rejects(b.approve(p), /babysit-PR91 moved since the proposal/)
  assert.equal(git(remote, 'rev-parse', 'feat'), lease)
})

test('a push whose command was changed in its file is not run', async t => {
  const b = box(t)
  const { remote, clone, lease } = pushable(b)
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  await assert.rejects(b.approve({ ...p, remote: 'elsewhere' }), /isn’t the one shown/)
  assert.equal(git(remote, 'rev-parse', 'feat'), lease)
})

test('dropping a commit hands the push back to the session', async t => {
  const b = box(t)
  const { clone } = pushable(b)
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  const drop = (p.commits as { sha: string }[])[0].sha
  assert.deepEqual(handBack(p, [drop.slice(0, 7)]), {
    message: 'Approved without 1 commit(s): the session drops them, checks and asks again',
    extra: { drop: [drop] },
  })
  assert.equal(handBack(p, []), null, 'nothing dropped: it runs')
  assert.equal(handBack(p, ['ffffff0']), null, 'a sha it doesn’t hold drops nothing')
})

test('a push needs the saved facts and something to push', async t => {
  const b = box(t)
  const { clone, lease } = pushable(b)
  await assert.rejects(b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone }, 'nobody'), refused('invalid', /^The worktree’s origin isn’t jd\/gizmo, and no babysit saved this PR’s facts/))
  git(clone, 'reset', '-q', '--hard', lease)
  await assert.rejects(b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone }), refused('invalid', /^Nothing to push: babysit-PR91 has no commits past/))
  writeFileSync(join(clone, 'cache.py'), 'changed\n')
  git(clone, 'commit', '-qam', 'one')
  writeFileSync(join(clone, 'cache.py'), 'dirty\n')
  await assert.rejects(b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone }), refused('invalid', /uncommitted changes/))
})

test('with no babysit, a push to a PR from its own repo reads the branch and the lease from the forge and git', async t => {
  const b = box(t, { 'repos/jd/gizmo/pulls/91': { head: { ref: 'feat', repo: { full_name: PROJECT } } } })
  const { remote, clone, lease } = gitRepo(b.root)
  const at = SAFE_GIT.length + 3
  const asGithub: Exec = (args, opts) =>
    args[0] === 'git' && args[at] === 'remote' && args[at + 1] === 'get-url' ? Promise.resolve({ ok: true, out: 'git@github.com:jd/gizmo.git\n', err: '', exit: 0 }) : b.exec(args, opts)
  const cx = { ...b.cx, exec: asGithub }
  const built = await kindOf('push').build({ kind: 'push', prUrl: GH_URL, worktree: clone }, { ...who, session: 'ticket' }, cx)
  const p = { ...built, id: 'p1', status: 'pending', at: 1, session: 'ticket' } as Stored
  assert.deepEqual([p.branch, p.remote, p.lease, p.worktree, p.title], ['feat', 'origin', lease, clone, 'feat · Push: 2 commits'])
  await b.approve(p, 170, asGithub)
  assert.equal(git(remote, 'rev-parse', 'feat'), git(clone, 'rev-parse', 'HEAD'))
  b.forge.serve({ 'repos/jd/gizmo/pulls/91': { head: { ref: 'feat', repo: { full_name: 'them/gizmo' } } } })
  await assert.rejects(kindOf('push').build({ kind: 'push', prUrl: GH_URL, worktree: clone }, { ...who, session: 'ticket' }, cx), refused('invalid', /is from a fork/))
})

test('a push that takes commits off the branch shows them and always asks', async t => {
  const b = box(t)
  const { clone } = pushable(b)
  git(clone, 'reset', '-q', '--hard', 'HEAD~2')
  writeFileSync(join(clone, 'other.py'), 'x')
  git(clone, 'add', '.')
  git(clone, 'commit', '-q', '--amend', '-m', 'base, redone')
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  assert.deepEqual(
    (p.removes as { subject: string }[]).map(c => c.subject),
    ['base'],
  )
  assert.equal(p.title, 'feat · Push: 1 commit')
  assert.equal(mustAsk(p, b.cx), true)
})

test('the push command quotes as the shell reads it', () => {
  assert.equal(
    pushCommand({ branch: "it's", lease: 'abc', remote: 'origin', head: 'def' }),
    `git push --receive-pack=git-receive-pack --no-follow-tags --no-recurse-submodules '--force-with-lease=it'"'"'s:abc' --end-of-options origin 'def:refs/heads/it'"'"'s'`,
  )
})

test('moving commits is always the session’s job', async t => {
  const b = box(t)
  const { clone, lease } = pushable(b)
  const p = await b.propose({ kind: 'move', prUrl: GH_URL, onto: 'abc1234' })
  assert.deepEqual([p.title, p.key, p.onto, p.lease, p.worktree, p.local], ['feat · Move: 2 local commits onto abc1234', 'move', 'abc1234', lease, clone, 'babysit-PR91'])
  assert.deepEqual(handBack(p, []), { message: 'Approved: the session moves its commits onto abc1234' })
  await assert.rejects(b.propose({ kind: 'move', prUrl: GH_URL }), refused('invalid', /needs onto/))
  await assert.rejects(b.propose({ kind: 'move', prUrl: GH_URL, onto: 'HEAD~1' }), refused('invalid', /needs a commit sha/))
})

test('a push says why in its title: a rebase from git, the rest from its reason; the subject is the ticket in its branch', async t => {
  const b = box(t)
  const { clone, lease } = pushable(b)
  b.notes({ lease_sha: lease, worktree: clone, branch: 'AB-39-read-only', remote: 'origin', base: 'main', base_remote: 'origin' })
  git(clone, 'push', '-q', 'origin', `${lease}:refs/heads/main`)
  git(clone, 'fetch', '-q', 'origin')
  const push = (reason?: string) => b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone, ...(reason ? { reason } : {}) })
  assert.equal((await push()).title, 'AB-39 · Push: 2 commits')
  assert.equal((await push('ci')).title, 'AB-39 · Fix CI: 2 commits')
  const review = await push('review')
  assert.deepEqual([review.title, review.subject, review.action, review.detail, review.reason], ['AB-39 · Address review: 2 commits', 'AB-39', 'Address review', '2 commits', 'review'])
  await assert.rejects(push('rebase'), refused('invalid', /reason is one of ci, review, work/))

  git(clone, 'push', '-q', 'origin', 'HEAD:feat')
  b.notes({ lease_sha: git(clone, 'rev-parse', 'HEAD'), worktree: clone, branch: 'AB-39-read-only', remote: 'origin', base: 'main', base_remote: 'origin' })
  const other = join(b.root, 'other')
  git(b.root, 'clone', '-q', '-b', 'main', join(b.root, 'remote.git'), other)
  for (const i of [1, 2, 3]) {
    writeFileSync(join(other, `main${i}.txt`), `${i}\n`)
    git(other, 'add', '.')
    git(other, 'commit', '-qm', `main ${i}`)
  }
  git(other, 'push', '-q', 'origin', 'main')
  git(clone, 'fetch', '-q', 'origin')
  git(clone, 'rebase', '-q', 'origin/main')
  assert.equal((await push('review')).title, 'AB-39 · Rebase: onto main (+3), 2 commits', 'a rebase alone is a rebase, whatever the reason')
  writeFileSync(join(clone, 'new.py'), 'x = 1\n')
  git(clone, 'add', '.')
  git(clone, 'commit', '-qm', 'address review')
  assert.equal((await push('review')).title, 'AB-39 · Rebase + address review: 1 new commit, onto main (+3)')
  assert.equal((await push()).title, 'AB-39 · Rebase + push: 1 new commit, onto main (+3)')
})

function behind(b: ReturnType<typeof box>, mainFiles: Record<string, string>) {
  const { clone, lease } = pushable(b)
  git(clone, 'push', '-q', 'origin', `${lease}:refs/heads/main`, 'HEAD:feat')
  const head = git(clone, 'rev-parse', 'HEAD')
  b.notes({ lease_sha: head, worktree: clone, branch: 'feat', remote: 'origin', base: 'main', base_remote: 'origin' })
  const other = join(b.root, 'other')
  git(b.root, 'clone', '-q', '-b', 'main', join(b.root, 'remote.git'), other)
  for (const [name, text] of Object.entries(mainFiles)) {
    writeFileSync(join(other, name), text)
    git(other, 'add', '.')
    git(other, 'commit', '-qm', `main ${name}`)
  }
  git(other, 'push', '-q', 'origin', 'main')
  git(clone, 'fetch', '-q', 'origin')
  return { clone, head }
}

const CLEAN_AUTO = { 'github-behind-clean-rebase': { gate: 'auto' as const } }
const policyOf = (p: Stored, changes: Parameters<typeof rulesWith>[0] = {}): string => decide({ ...p, pushes_to: 'github.com/jd/gizmo' }, rulesWith({ ...CLEAN_AUTO, ...changes })).policy

test('a rebase with no conflict is a clean rebase: it replaces the old commits, takes none off, and follows the rebase setting', async t => {
  const b = box(t)
  const { clone } = behind(b, { 'main1.txt': '1\n', 'main2.txt': '2\n' })
  git(clone, 'rebase', '-q', 'origin/main')
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  assert.deepEqual([p.rebase, p.fresh, p.removes, p.title], ['clean', 0, [], 'feat · Rebase: onto main (+2), 2 commits'])
  assert.equal(mustAsk(p, b.cx), false)
  assert.equal(policyOf(p), 'auto')
  assert.equal(decide(p, rulesWith()).policy, 'ask')
  assert.match((await b.approve(p)).message, /^Pushed 2 commits to feat/)
})

test('a clean rebase with a new commit on top needs both the rebase and the push setting', async t => {
  const b = box(t)
  const { clone } = behind(b, { 'main1.txt': '1\n' })
  git(clone, 'rebase', '-q', 'origin/main')
  writeFileSync(join(clone, 'new.py'), 'x = 1\n')
  git(clone, 'add', '.')
  git(clone, 'commit', '-qm', 'address review')
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone, reason: 'review' })
  assert.deepEqual([p.rebase, p.fresh, p.title], ['clean', 1, 'feat · Rebase + address review: 1 new commit, onto main (+1)'])
  assert.equal(p.isWatched, true)
  assert.equal(policyOf(p), 'ask')
  assert.equal(policyOf(p, { 'github-comment-rest-fix': { gate: 'agent' } }), 'agent')
})

test('a rebase that had to resolve a conflict follows the conflict setting and says so in its title', async t => {
  const b = box(t)
  const { clone } = behind(b, { 'cache.py': 'ttl = 600\n' })
  const r = execWith(b.forge)
  await r(['git', '-C', clone, 'rebase', 'origin/main'], {})
  writeFileSync(join(clone, 'cache.py'), 'ttl = 600\nvalid = True\n')
  git(clone, 'add', 'cache.py')
  await r(['git', '-C', clone, '-c', 'core.editor=true', 'rebase', '--continue'], {})
  writeFileSync(join(clone, 'cache.py'), 'cache_ttl_seconds = 600\nvalid = True\n')
  git(clone, 'add', 'cache.py')
  git(clone, '-c', 'core.editor=true', 'rebase', '--continue')
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  assert.deepEqual([p.rebase, p.fresh, p.removes, p.title], ['conflict', 0, [], 'feat · Rebase: onto main (+1), conflicts resolved, 2 commits'])
  assert.equal(policyOf(p), 'ask')
  assert.equal(policyOf(p, { 'github-behind-conflict-rebase': { gate: 'auto' } }), 'auto')
})

test('a rebase whose commits were changed on the way is no clean rebase', async t => {
  const b = box(t)
  const { clone } = behind(b, { 'main1.txt': '1\n' })
  git(clone, 'rebase', '-q', 'origin/main')
  writeFileSync(join(clone, 'cache.py'), 'cache_ttl_seconds = 1\nvalid = True\n')
  git(clone, 'commit', '-q', '-a', '--amend', '--no-edit')
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  assert.deepEqual([p.rebase, p.fresh], ['conflict', 0])
  assert.equal(policyOf(p), 'ask')
})

test('a push says which repo its remote really pushes to, and stops if that changes', async t => {
  const b = box(t)
  const { clone } = pushable(b)
  const ask = () => b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  assert.equal((await ask()).pushes_to, '', 'a folder is no repo')
  const bare = git(clone, 'remote', 'get-url', 'origin')
  git(clone, 'config', `url.${bare}.insteadOf`, 'https://example.invalid/none')
  git(clone, 'remote', 'set-url', '--push', 'origin', 'git@github.com:JD/Gizmo.git')
  const p = await ask()
  assert.equal(p.pushes_to, 'github.com/jd/gizmo')
  git(clone, 'remote', 'set-url', '--push', 'origin', 'git@github.com:jd/other.git')
  assert.equal((await ask()).pushes_to, 'github.com/jd/other')
  await assert.rejects(b.approve(p), /points at another repo than when this was proposed; nothing was pushed/)
  git(clone, 'remote', 'set-url', '--push', '--add', 'origin', CLONE_URL)
  assert.equal((await ask()).pushes_to, '', 'two repos at once is neither')
})

test('a review push keeps who wrote the comments it names, read from the PR', async t => {
  const b = box(t, COMMENT_55)
  const { clone } = pushable(b)
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone, reason: 'review', comments: ['rc:55', 'rc:55'] })
  assert.deepEqual([p.authors, p.isWatched], [['alice'], true])
  const none = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone, reason: 'ci', comments: ['rc:55'] })
  assert.equal('authors' in none, false)
  await assert.rejects(b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone, reason: 'review', comments: 'rc:55' }), refused('invalid', /comments is a list/))
  await assert.rejects(b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone, reason: 'review', comments: ['nope'] }), refused('invalid', /Not a comment id/))
})

test('a push with no rebase follows the rule for what began it', async t => {
  const b = box(t)
  const { clone } = pushable(b)
  const p = await b.propose({ kind: 'push', prUrl: GH_URL, worktree: clone })
  assert.equal(p.rebase, undefined)
  assert.equal(policyOf(p), 'ask')
  assert.equal(policyOf(p, { 'github-byhand-rest-push': { gate: 'auto' } }), 'auto')
})
