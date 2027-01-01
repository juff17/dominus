import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { type RunResult, type Runner, run } from '../../core/proc.ts'
import { onPath, whyFailed } from '../../core/forge.ts'
import { githubPipeline, gitlabPipeline } from './checks.ts'
import { type Pr, forgeClient, parseGithub } from './prs.ts'
import { Role, rolePrs } from '../../services/monitors/rows.ts'
import { noTally } from './tally.ts'
import { othersThan, watchedSearches } from './watching.ts'
import { APP_PROJECT, GITLAB_HOST, LOGIN, mrUrl, PROJECT, pullUrl, TEAM_PROJECT } from '../../../tests/fixtures/names.ts'

const FIXTURES = join(import.meta.dirname, '../../../tests/fixtures/forge')
const FAKE = join(FIXTURES, 'fake-forge.mjs')
const quiet = { debug: () => {}, info: () => {}, warn: () => {} }

const fake =
  (down = ''): Runner =>
  ([cli, ...args], opts) =>
    run([process.execPath, FAKE, cli, ...args], { ...opts, env: { ...process.env, FAKE_FORGE_DOWN: down } })

const byRef = (prs: Pr[]) => new Map(prs.map(p => [`${p.repo}${p.forge === 'gh' ? '#' : '!'}${p.number}`, p]))

const untallied = ({ tally: _, ...p }: Pr['pipeline']) => p
const standing = (p: Pr) => { const { job: _, ...t } = p.pipeline.tally!; return Object.entries(t).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(', ') }

test('GitHub: one GraphQL answer gives every PR, flagged mine or review, with its checks, reviews and branch', () => {
  const json = JSON.parse(readFileSync(join(FIXTURES, 'gh-graphql.json'), 'utf8'))
  const parsed = parseGithub(json, 'github.com')
  assert.ok(parsed)
  assert.equal(parsed.me, LOGIN)
  const prs = byRef(parsed.prs)
  assert.deepEqual([...prs.keys()], ['jd/dot-demo#44', 'jd/gizmo#77', 'jd/jigsaw#9', 'jd/notes#3', 'amy/site#12'])
  const dot = prs.get('jd/dot-demo#44')!
  assert.deepEqual([dot.mine, dot.review, dot.head, dot.base, dot.url], [true, false, 'jd/tidy-install', 'main', 'https://github.com/jd/dot-demo/pull/44'])
  assert.deepEqual(untallied(dot.pipeline), { state: 'passed', job: '', done: 2, total: 2 })
  assert.deepEqual(dot.reviews, { approvedBy: [], required: 0, changes: true, waiting: false, threads: 3, reviewers: ['amy'] })
  assert.deepEqual(dot.branch, { state: 'behind', behind: null })
  assert.deepEqual(untallied(prs.get('jd/gizmo#77')!.pipeline), { state: 'manual', job: 'deploy:staging', done: 2, total: 3 })
  assert.deepEqual(prs.get('jd/gizmo#77')!.reviews.approvedBy, ['amy'])
  assert.deepEqual(untallied(prs.get('jd/jigsaw#9')!.pipeline), { state: 'running', job: '', done: 3, total: 9 })
  assert.equal(prs.get('jd/jigsaw#9')!.reviews.waiting, true)
  assert.deepEqual(untallied(prs.get('jd/notes#3')!.pipeline), { state: 'failed', job: 'lint', done: 2, total: 2 })
  assert.deepEqual(['jd/gizmo#77', 'jd/jigsaw#9', 'jd/notes#3'].map(r => standing(prs.get(r)!)), ['2 passed, 1 manual', '3 passed, 6 running', '1 passed, 1 failed'])
  assert.deepEqual([prs.get('amy/site#12')!.mine, prs.get('amy/site#12')!.review, prs.get('amy/site#12')!.author], [false, true, 'amy'])
  assert.equal(parseGithub({ errors: [{ message: 'no' }] }, 'github.com'), null)
})

test('GitHub: asked only while your review is requested; a PR you reviewed already is review but not asked', () => {
  const json = JSON.parse(readFileSync(join(FIXTURES, 'gh-graphql.json'), 'utf8'))
  const asked = byRef(parseGithub(json, 'github.com')!.prs)
  assert.deepEqual([asked.get('amy/site#12')!.asked, asked.get('jd/gizmo#77')!.asked], [true, false])
  const { review, reviewed: _, ...rest } = json.data
  const moved = { ...json, data: { ...rest, review: { nodes: [] }, reviewed: review } }
  const site = byRef(parseGithub(moved, 'github.com')!.prs).get('amy/site#12')!
  assert.deepEqual([site.review, site.asked], [true, false])
})

test('GitHub checks: none, all canceled, and a status still pending', () => {
  assert.equal(githubPipeline(null).state, 'none')
  const cancelled = { contexts: { nodes: [{ name: 'a', status: 'COMPLETED', conclusion: 'CANCELLED' }] } }
  assert.equal(githubPipeline(cancelled).state, 'canceled')
  const status = { contexts: { nodes: [{ __typename: 'StatusContext', context: 'ci/x', state: 'PENDING' }] } }
  assert.deepEqual(githubPipeline(status), { state: 'running', job: '', done: 0, total: 1, tally: { ...noTally(), waiting: 1, job: 'ci/x' } })
})

test('GitHub checks: a run canceled part way is canceled, unless the workflow ran again for the commit', () => {
  const check = (databaseId: number, name: string, conclusion: string, status = 'COMPLETED') => ({ __typename: 'CheckRun', databaseId, name, status, conclusion })
  const read = (...nodes: object[]) => {
    const { state, done, total, tally } = githubPipeline({ contexts: { nodes } })
    return [state, done, total, tally?.canceled]
  }
  const canceled = [check(1, 'lint', 'SUCCESS'), check(2, 'unit', 'CANCELLED'), check(3, 'e2e', 'CANCELLED')]
  assert.deepEqual(read(...canceled), ['canceled', 3, 3, 2])
  assert.deepEqual(read(...canceled, check(4, 'lint', 'SUCCESS'), check(5, 'unit', 'SUCCESS'), check(6, 'e2e', 'SUCCESS')), ['passed', 4, 4, 0])
  assert.deepEqual(read(...canceled, check(5, 'unit', 'SUCCESS'), check(6, 'e2e', '', 'IN_PROGRESS')), ['running', 2, 3, 0])
  assert.deepEqual(read(check(1, 'unit', 'SUCCESS'), check(2, 'unit', 'CANCELLED')), ['canceled', 2, 2, 1])
  assert.deepEqual(read(check(1, 'unit', 'FAILURE'), check(2, 'e2e', 'CANCELLED')), ['failed', 2, 2, 1])
})

test('GitLab: the lists, then each PR’s detail, approvals, threads and jobs', async () => {
  const r = await forgeClient({ run: fake(), log: quiet }).fetch('gl', GITLAB_HOST)
  assert.equal(r.ok, true)
  assert.equal(r.me, LOGIN)
  const prs = byRef(r.prs)
  assert.deepEqual([...prs.keys()].sort(), ['jd/ci-demo!128', 'platform/api!512', 'platform/api!520', 'platform/web!88'])
  const api = prs.get('platform/api!512')!
  assert.deepEqual([api.mine, api.review, api.asked, api.title, api.url], [true, false, false, 'Rate-limit the export endpoint', mrUrl(512, TEAM_PROJECT, GITLAB_HOST)])
  assert.deepEqual([api.head, api.base, api.author, api.number], ['jd/rate-limit', 'main', LOGIN, 512])
  assert.deepEqual(api.branch, { state: 'conflict', behind: null })
  assert.deepEqual(api.pipeline.state, 'passed')
  assert.deepEqual(api.reviews, { approvedBy: [], required: 2, changes: false, waiting: true, threads: 0, reviewers: ['raj', 'mei'] })
  const ci = prs.get('jd/ci-demo!128')!
  assert.deepEqual(untallied(ci.pipeline), { state: 'failed', job: 'test:unit', done: 3, total: 3 })
  assert.deepEqual(ci.branch, { state: 'behind', behind: 4 })
  assert.deepEqual([ci.reviews.approvedBy, ci.reviews.threads], [['mei'], 3])
  const web = prs.get('platform/web!88')!
  assert.deepEqual([web.draft, web.pipeline.state, web.branch.behind], [true, 'none', 11])
  const bump = prs.get('platform/api!520')!
  assert.deepEqual([bump.mine, bump.review, bump.asked], [false, true, true], 'GitLab lists the PRs you review, so each is asked')
  assert.deepEqual(untallied(bump.pipeline), { state: 'running', job: '', done: 1, total: 3 })
})

test('GitHub: each PR carries a mark that moves with what was read, as a new comment', () => {
  const json = JSON.parse(readFileSync(join(FIXTURES, 'gh-graphql.json'), 'utf8'))
  const marks = () => new Map([...byRef(parseGithub(json, 'github.com')!.prs)].map(([ref, p]) => [ref, p.mark]))
  const before = marks()
  assert.ok([...before.values()].every(m => /^[0-9a-f]{16}$/.test(m ?? '')))
  assert.deepEqual(marks(), before)
  json.data.mine.nodes.find((n: { number: number }) => n.number === 44).comments = { totalCount: 1 }
  const after = marks()
  assert.notEqual(after.get('jd/dot-demo#44'), before.get('jd/dot-demo#44'))
  assert.equal(after.get('jd/gizmo#77'), before.get('jd/gizmo#77'))
})

test('GitLab: a refresh reuses an unchanged PR’s approvals, threads and finished jobs, until they’re too old', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-calls-'))
  try {
    const file = join(dir, 'calls')
    const counted: Runner = ([cli, ...args], opts) =>
      run([process.execPath, FAKE, cli, ...args], { ...opts, env: { ...process.env, FAKE_FORGE_CALLS: file } })
    const paths = (): string[] => {
      const all = readFileSync(file, 'utf8').trim().split('\n').map(l => String(JSON.parse(l).at(-1)).split('?')[0])
      writeFileSync(file, '')
      return all
    }
    let now = 1_000_000
    const client = forgeClient({ run: counted, log: quiet, now: () => now })
    const first = await client.fetch('gl', GITLAB_HOST)
    assert.equal(paths().filter(p => p.endsWith('/approvals') || p.endsWith('/discussions')).length, 8)
    now += 15_000
    const second = await client.fetch('gl', GITLAB_HOST, first)
    assert.deepEqual(paths().filter(p => !/^merge_requests$|^user$|merge_requests\/\d+$/.test(p)), ['projects/11/pipelines/903/jobs'])
    const shown = (prs: Pr[]) => [...byRef(prs)].map(([ref, p]) => [ref, p.reviews, p.pipeline]).sort()
    assert.deepEqual(shown(second.prs), shown(first.prs))
    const marks = (prs: Pr[]) => [...byRef(prs)].map(([ref, p]) => [ref, p.mark]).sort()
    assert.ok(first.prs.every(p => p.mark))
    assert.deepEqual(marks(second.prs), marks(first.prs))
    now += 6 * 60_000
    await client.fetch('gl', GITLAB_HOST, second)
    assert.equal(paths().filter(p => p.endsWith('/approvals') || p.endsWith('/discussions')).length, 8, 'Read approvals again even when updated_at is unchanged: a GitLab approval may not touch it')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('GitLab pipelines: a manual job waiting, and a pipeline still pending', () => {
  const jobs = [
    { name: 'build', status: 'success' },
    { name: 'deploy:staging', status: 'manual' },
  ]
  assert.deepEqual(gitlabPipeline({ id: 1, status: 'manual' }, jobs), { state: 'manual', job: 'deploy:staging', done: 1, total: 1, tally: { ...noTally(), passed: 1, manual: 1, job: 'deploy:staging' } })
  assert.equal(gitlabPipeline({ id: 1, status: 'pending' }, null).state, 'pending')
  assert.equal(gitlabPipeline(null, null).state, 'none')
})

test('why a host failed: not installed, not logged in, or anything else', () => {
  const r = (err: string): Pick<RunResult, 'err' | 'exit'> => ({ err, exit: 1 })
  assert.equal(whyFailed(r('spawn glab ENOENT')), 'missing')
  assert.equal(whyFailed(r('To get started with GitHub CLI, please run:  gh auth login')), 'auth')
  assert.equal(whyFailed(r('glab: 401 Unauthorized')), 'auth')
  assert.equal(whyFailed(r('Post "https://api.github.com/graphql": dial tcp: i/o timeout')), 'failed')
  assert.equal(whyFailed(r("GraphQL: API rate limit exceeded for user ID 1. If you reach out to GitHub Support, Authenticated requests get a higher rate limit")), 'limited')
  assert.equal(whyFailed(r('glab: 429 Too Many Requests')), 'limited')
})

test('a rate-limited host keeps its last PRs, and waits until GitHub says the limit resets', async () => {
  const before = await forgeClient({ run: fake(), log: quiet }).fetch('gh', 'github.com')
  const t = 1_000_000
  const reset = Math.floor(t / 1000) + 600
  const limited: Runner = async cmd =>
    cmd.includes('rate_limit')
      ? { ok: true, err: '', exit: 0, out: JSON.stringify({ resources: { core: { remaining: 4000, reset: reset - 300 }, graphql: { remaining: 0, reset } } }) }
      : { ok: false, out: '', err: 'GraphQL: API rate limit exceeded for user ID 1.', exit: 1 }
  const r = await forgeClient({ run: limited, log: quiet, now: () => t }).fetch('gh', 'github.com', before)
  assert.deepEqual([r.ok, !r.ok && r.why, r.prs.length, r.at], [false, 'limited', 5, before.at])
  assert.equal(!r.ok && r.until, reset * 1000 + 5_000)
  const blind: Runner = async () => ({ ok: false, out: '', err: 'glab: 429 Too Many Requests', exit: 1 })
  const gl = await forgeClient({ run: blind, log: quiet, now: () => t }).fetch('gl', 'gitlab.com')
  assert.equal(!gl.ok && gl.until, t + 5 * 60_000)
})

test('a GraphQL answer with errors beside its data still gives the PRs, and the errors are logged', async () => {
  const logs: unknown[][] = []
  const log = { ...quiet, warn: (...a: unknown[]) => logs.push(a) }
  const real = fake()
  let first = true
  const partly: Runner = async (cmd, opts) => {
    const r = await real(cmd, opts)
    if (!first || !cmd.includes('graphql') || !r.ok) return r
    first = false
    const errors = [{ type: 'FORBIDDEN', message: 'Resource protected by organization SAML enforcement' }]
    return { ok: false, exit: 1, err: 'GraphQL: Resource protected by organization SAML enforcement', out: JSON.stringify({ ...JSON.parse(r.out), errors }) }
  }
  const r = await forgeClient({ run: partly, log }).fetch('gh', 'github.com')
  assert.deepEqual([r.ok, r.prs.length], [true, 5])
  assert.ok(logs.some(l => l[0] === 'graphql answered in part'))
  assert.equal(r.isPartial, true)
})

test('GraphQL errors count as missing PRs only when they lose a PR, not a field inside one', async () => {
  const pr = { number: 1, url: pullUrl(1), commits: { nodes: [null] } }
  const partialAfter = async (assigned: unknown, path?: unknown[]) => {
    const data = { viewer: { login: LOGIN }, mine: { nodes: [] }, review: { nodes: [] }, reviewed: { nodes: [] }, assigned }
    const runner: Runner = async () => ({ ok: false, exit: 1, err: 'GraphQL: no', out: JSON.stringify({ data, errors: [{ path, message: 'no' }] }) })
    return (await forgeClient({ run: runner, log: quiet }).fetch('gh', 'github.com')).isPartial ?? false
  }
  assert.equal(await partialAfter({ nodes: [null] }, ['assigned', 'nodes', 0]), true)
  assert.equal(await partialAfter({ nodes: [pr, null] }, ['assigned', 'nodes', 1, 'mergeable']), true, 'an error on a field that can’t be null takes its whole PR')
  assert.equal(await partialAfter(null, ['assigned']), true)
  assert.equal(await partialAfter({ nodes: [pr] }), true, 'an error with no path could be about anything')
  assert.equal(await partialAfter({ nodes: [pr] }, ['assigned', 'nodes', 0, 'commits', 'nodes', 0]), false)
})

test('a host that can’t be read shows no rows; one that failed this time keeps the last ones', async () => {
  const logs: unknown[][] = []
  const log = { ...quiet, warn: (...a: unknown[]) => logs.push(a) }
  const down = await forgeClient({ run: fake('gh'), log }).fetch('gh', 'github.com')
  assert.deepEqual([down.ok, !down.ok && down.why, down.prs.length], [false, 'auth', 0])
  assert.equal(logs[0][0], 'prs not fetched')
  const before = await forgeClient({ run: fake(), log: quiet }).fetch('gh', 'github.com')
  assert.equal(before.prs.length, 5)
  const timeout: Runner = async () => ({ ok: false, out: '', err: 'Command failed: gh api graphql', exit: null })
  const stale = await forgeClient({ run: timeout, log: quiet }).fetch('gh', 'github.com', before)
  assert.deepEqual([stale.ok, !stale.ok && stale.why, stale.prs.length, stale.at], [false, 'failed', 5, before.at])
  const missing: Runner = async () => ({ ok: false, out: '', err: 'spawn gh ENOENT', exit: null })
  const gone = await forgeClient({ run: missing, log: quiet }).fetch('gh', 'github.com', before)
  assert.deepEqual([!gone.ok && gone.why, gone.prs.length], ['missing', 0])
})

test('watched searches: one per name, a bot by its app, cut into pieces GitHub takes, and none with no repo', () => {
  assert.deepEqual(watchedSearches(['renovate[bot]', 'sam'], [PROJECT, 'jd/api']), [
    'is:pr is:open archived:false author:app/renovate repo:jd/gizmo repo:jd/api',
    'is:pr is:open archived:false author:sam repo:jd/gizmo repo:jd/api',
  ])
  const repos = Array.from({ length: 20 }, (_, i) => `group/project-${i}`)
  const qs = watchedSearches(['sam'], repos)
  assert.ok(qs.length > 1)
  assert.ok(qs.every(q => q.length <= 256 && q.startsWith('is:pr is:open archived:false author:sam repo:')))
  assert.deepEqual(qs.flatMap(q => q.split(' repo:').slice(1)), repos)
  assert.deepEqual(watchedSearches(['sam'], []), [])
  assert.deepEqual(othersThan(['JD', 'renovate[bot]', 'sam'], LOGIN), ['renovate[bot]', 'sam'])
  assert.deepEqual(othersThan(['renovate[bot]'], 'renovate'), [])
})

const answer = (out: unknown) => ({ ok: true, out: JSON.stringify(out), err: '', exit: 0 })

test('GitHub: PRs opened by a watched name come from a search in your repos, flagged watched, and yours stay mine', async () => {
  const asked: string[] = []
  const node = (n: number, who: string) => ({ number: n, url: `https://github.com/jd/gizmo/pull/${n}`, title: 'Bump', author: { login: who }, repository: { nameWithOwner: PROJECT }, createdAt: '2026-11-11T00:00:00Z' })
  const runner: Runner = async args => {
    const q = args.find(a => a.startsWith('q='))
    if (!q) return answer({ data: { viewer: { login: LOGIN }, mine: { nodes: [node(1, LOGIN)] }, review: { nodes: [] }, reviewed: { nodes: [] } } })
    asked.push(q.slice(2))
    return answer({ data: { search: { nodes: [node(1, LOGIN), node(2, 'renovate')] } } })
  }
  const r = await forgeClient({ run: runner, log: quiet }).fetch('gh', 'github.com', undefined, { authors: [LOGIN, 'renovate[bot]'], repos: [PROJECT] })
  assert.deepEqual(asked, ['is:pr is:open archived:false author:app/renovate repo:jd/gizmo'])
  assert.deepEqual(r.prs.map(p => [p.number, p.mine, p.watched ?? false]), [[1, true, false], [2, false, true]])
  const plain = await forgeClient({ run: runner, log: quiet }).fetch('gh', 'github.com', undefined, { authors: [LOGIN], repos: [PROJECT] })
  assert.equal(plain.prs.length, 1)
  assert.equal(asked.length, 1, 'only your own name searches nothing more')
})

test('GitHub: a PR a bot or teammate assigned to you is one you review, but not one that asks you, so no reviewer starts', async () => {
  const node = (n: number, author: object) => ({ number: n, url: `https://github.com/jd/gizmo/pull/${n}`, title: 'Bump', author, repository: { nameWithOwner: PROJECT }, createdAt: '2026-11-11T00:00:00Z' })
  const dependabot = { __typename: 'Bot', login: 'dependabot' }
  let sent: string[] = []
  const runner: Runner = async args => {
    sent = args
    return answer({ data: { viewer: { login: LOGIN }, mine: { nodes: [] }, review: { nodes: [node(3, dependabot)] }, reviewed: { nodes: [] }, assigned: { nodes: [node(1, dependabot), node(2, { __typename: 'User', login: 'amy' }), node(3, dependabot)] } } })
  }
  const r = await forgeClient({ run: runner, log: quiet }).fetch('gh', 'github.com')
  assert.ok(sent.includes('assigned=is:pr is:open archived:false assignee:@me -author:@me'))
  const rows = r.prs.map(p => [p.number, p.author, p.mine, p.review, p.asked]).sort()
  assert.deepEqual(rows, [[1, 'dependabot', false, true, false], [2, 'amy', false, true, false], [3, 'dependabot', false, true, true]])
  assert.deepEqual(rolePrs([r], Role.Reviewer, false).length, 3)
})

test('GitLab: a PR someone else assigned to you is one you review, and your own that you assigned yourself is not', async () => {
  const mr = (iid: number, username: string) => ({ iid, project_id: 4, web_url: `https://gitlab.example.com/a/b/-/merge_requests/${iid}`, author: { username }, references: { full: `a/b!${iid}` } })
  const runner: Runner = async args => {
    const path = args.at(-1) ?? ''
    if (path === 'user') return answer({ username: LOGIN })
    if (path.includes('scope=assigned_to_me')) return answer([mr(1, 'renovate-bot'), mr(2, LOGIN)])
    if (path.includes('scope=created_by_me')) return answer([mr(2, LOGIN)])
    return answer(path.startsWith('merge_requests') ? [] : {})
  }
  const r = await forgeClient({ run: runner, log: quiet }).fetch('gl', GITLAB_HOST)
  assert.deepEqual(r.prs.map(p => [p.number, p.mine, p.review, p.asked]).sort(), [[1, false, true, false], [2, true, false, false]])
})

test('GitLab: PRs opened by a watched name are read per project, and a project that fails is skipped', async () => {
  const paths: string[] = []
  const mr = { iid: 9, project_id: 4, web_url: mrUrl(9, TEAM_PROJECT, GITLAB_HOST), author: { username: 'renovate-bot' }, references: { full: 'platform/api!9' } }
  const runner: Runner = async args => {
    const path = args.at(-1) ?? ''
    paths.push(path)
    if (path === 'user') return answer({ username: LOGIN })
    if (path.startsWith('projects/platform%2Fapi/merge_requests?')) return answer([mr])
    if (path.startsWith('projects/broken')) return { ok: false, out: '', err: 'glab: 404 Not Found', exit: 1 }
    return answer(path.startsWith('merge_requests') ? [] : {})
  }
  const warned: unknown[][] = []
  const r = await forgeClient({ run: runner, log: { ...quiet, warn: (...a: unknown[]) => warned.push(a) } }).fetch('gl', GITLAB_HOST, undefined, { authors: [LOGIN, 'renovate-bot'], repos: ['broken/one', TEAM_PROJECT] })
  assert.equal(r.ok, true)
  assert.deepEqual(r.prs.map(p => [p.repo, p.number, p.mine, p.watched ?? false]), [[TEAM_PROJECT, 9, false, true]])
  assert.ok(paths.some(p => p.startsWith('projects/platform%2Fapi/merge_requests?state=opened&author_username=renovate-bot')))
  assert.ok(!paths.some(p => p.includes('author_username=jd')))
  assert.equal(warned[0]?.[0], 'pages not fetched')
})

test('GitHub: a watched search that fails keeps the PRs it found last, and says the read is partial', async () => {
  const node = (n: number) => ({ number: n, url: pullUrl(n), title: 'Bump', author: { login: 'renovate' }, repository: { nameWithOwner: PROJECT }, createdAt: '2026-11-11T00:00:00Z', headRefOid: 'abc' })
  let isDown = false
  const runner: Runner = async args => {
    if (!args.some(a => a.startsWith('q='))) return answer({ data: { viewer: { login: LOGIN }, mine: { nodes: [] }, review: { nodes: [] }, reviewed: { nodes: [] }, assigned: { nodes: [] } } })
    return isDown ? { ok: false, out: '', err: 'gh: HTTP 502', exit: 1 } : answer({ data: { search: { nodes: [node(2)] } } })
  }
  const client = forgeClient({ run: runner, log: quiet })
  const watching = { authors: ['renovate[bot]'], repos: [PROJECT] }
  const before = await client.fetch('gh', 'github.com', undefined, watching)
  assert.deepEqual([before.prs.map(p => [p.number, p.sha]), before.isPartial], [[[2, 'abc']], undefined])
  isDown = true
  const after = await client.fetch('gh', 'github.com', before, watching)
  assert.deepEqual([after.ok, after.prs.map(p => [p.number, p.watched, p.mark, p.sha]), after.isPartial], [true, [[2, true, '', '']], true])
})

test('GitLab: a watched project that can’t be read keeps the PRs it had, one that is gone doesn’t', async () => {
  const mr = { iid: 9, project_id: 4, web_url: mrUrl(9, TEAM_PROJECT, GITLAB_HOST), author: { username: 'renovate-bot' }, references: { full: `${TEAM_PROJECT}!9` } }
  let err = ''
  const runner: Runner = async args => {
    const path = args.at(-1) ?? ''
    if (path === 'user') return answer({ username: LOGIN })
    if (path.startsWith('projects/platform%2Fapi/merge_requests?')) return err ? { ok: false, out: '', err, exit: 1 } : answer([mr])
    return answer(path.startsWith('merge_requests') ? [] : {})
  }
  const client = forgeClient({ run: runner, log: quiet })
  const watching = { authors: ['renovate-bot'], repos: [TEAM_PROJECT] }
  const before = await client.fetch('gl', GITLAB_HOST, undefined, watching)
  err = 'glab: 502 Bad Gateway'
  const down = await client.fetch('gl', GITLAB_HOST, before, watching)
  assert.deepEqual([down.prs.map(p => p.number), down.isPartial], [[9], true])
  err = 'glab: 404 Not Found'
  const gone = await client.fetch('gl', GITLAB_HOST, before, watching)
  assert.deepEqual([gone.prs.map(p => p.number), gone.isPartial], [[], undefined])
})

test('GitHub: a failed watched search keeps only PRs it covers, so one that merged, or whose name or repo is no longer watched, goes', async () => {
  const node = (n: number, who: string, project = PROJECT) => ({ number: n, url: pullUrl(n, project), title: 'Bump', author: { login: who }, repository: { nameWithOwner: project }, createdAt: '2026-11-11T00:00:00Z' })
  let isDown = false
  const runner: Runner = async args => {
    const q = args.find(a => a.startsWith('q='))
    if (!q) return answer({ data: { viewer: { login: LOGIN }, mine: { nodes: [] }, review: { nodes: [] }, reviewed: { nodes: [] }, assigned: { nodes: [] } } })
    const isBot = q.includes('author:app/renovate')
    if (isDown) return isBot ? { ok: false, out: '', err: 'gh: HTTP 502', exit: 1 } : answer({ data: { search: { nodes: [] } } })
    return answer({ data: { search: { nodes: isBot ? [node(2, 'renovate'), node(3, 'renovate', APP_PROJECT)] : [node(4, 'sam')] } } })
  }
  const client = forgeClient({ run: runner, log: quiet })
  const before = await client.fetch('gh', 'github.com', undefined, { authors: ['renovate[bot]', 'sam'], repos: [PROJECT, APP_PROJECT] })
  assert.deepEqual(before.prs.map(p => p.number), [2, 3, 4])
  isDown = true
  const kept = async (authors: string[], repos: string[]) => (await client.fetch('gh', 'github.com', before, { authors, repos })).prs.map(p => p.number)
  assert.deepEqual(await kept(['renovate[bot]', 'sam'], [PROJECT, APP_PROJECT]), [2, 3], 'sam’s search answered without #4, so #4 is over')
  assert.deepEqual(await kept(['renovate[bot]'], [PROJECT]), [2])
  assert.deepEqual(await kept(['sam'], [PROJECT]), [])
})

test('GitLab: a watched project that can’t be read for one name keeps only that name’s PRs', async () => {
  const mr = (iid: number, username: string) => ({ iid, project_id: 4, web_url: mrUrl(iid, TEAM_PROJECT, GITLAB_HOST), author: { username }, references: { full: `${TEAM_PROJECT}!${iid}` } })
  let isDown = false
  const runner: Runner = async args => {
    const path = args.at(-1) ?? ''
    if (path === 'user') return answer({ username: LOGIN })
    if (!path.startsWith('projects/platform%2Fapi/merge_requests?')) return answer(path.startsWith('merge_requests') ? [] : {})
    const isBot = path.includes('author_username=renovate-bot')
    if (isDown) return isBot ? { ok: false, out: '', err: 'glab: 502 Bad Gateway', exit: 1 } : answer([])
    return answer([isBot ? mr(9, 'renovate-bot') : mr(10, 'sam')])
  }
  const client = forgeClient({ run: runner, log: quiet })
  const watching = { authors: ['renovate-bot', 'sam'], repos: [TEAM_PROJECT] }
  const before = await client.fetch('gl', GITLAB_HOST, undefined, watching)
  assert.deepEqual(before.prs.map(p => p.number), [9, 10])
  isDown = true
  assert.deepEqual((await client.fetch('gl', GITLAB_HOST, before, watching)).prs.map(p => p.number), [9])
})

test('onPath: finds an executable in a PATH folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-path-'))
  try {
    mkdirSync(join(dir, 'bin'))
    writeFileSync(join(dir, 'bin', 'glab'), '#!/bin/sh\n')
    chmodSync(join(dir, 'bin', 'glab'), 0o755)
    const PATH = join(dir, 'bin')
    assert.equal(onPath('glab', PATH), true)
    assert.equal(onPath('gh', PATH), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('GitLab: a PR carries its head commit and the pipeline that tests it, and none from an older commit', async () => {
  const sha = 'b'.repeat(40)
  const ref = 'refs/merge-requests/9/merge'
  let detail: object | null = {}
  const mr = { iid: 9, project_id: 4, web_url: mrUrl(9, TEAM_PROJECT, GITLAB_HOST), author: { username: LOGIN }, references: { full: `${TEAM_PROJECT}!9` }, sha }
  const runner: Runner = async args => {
    const path = args.at(-1) ?? ''
    if (path === 'user') return answer({ username: LOGIN })
    if (path.includes('scope=created_by_me')) return answer([mr])
    if (path.includes('include_diverged_commits_count')) return detail ? answer({ ...mr, ...detail }) : { ok: false, out: '', err: 'glab: 502', exit: 1 }
    return answer([])
  }
  const client = forgeClient({ run: runner, log: quiet })
  const read = async (next: object | null, before?: Awaited<ReturnType<typeof client.fetch>>) => {
    detail = next
    return client.fetch('gl', GITLAB_HOST, before)
  }
  const head = (r: Awaited<ReturnType<typeof read>>) => [r.prs[0].sha, r.prs[0].headPipeline]
  const tested = await read({ head_pipeline: { id: 7, ref: 'feat', sha, status: 'success' } })
  assert.deepEqual(head(tested), [sha, 7])
  assert.deepEqual(head(await read({ head_pipeline: { id: 8, ref, sha: 'c'.repeat(40), status: 'success' } })), [sha, 8])
  assert.deepEqual(head(await read({ head_pipeline: { id: 6, ref: 'feat', sha: 'a'.repeat(40), status: 'failed' } })), [sha, undefined])
  assert.deepEqual(head(await read(null, tested)), [sha, 7])
  assert.deepEqual(head(await read(null, { ...tested, prs: [{ ...tested.prs[0], sha: 'a'.repeat(40) }] })), [sha, undefined])
})
