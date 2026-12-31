import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { execWith, fakeForge } from '../../tests/fixtures/proposals/fake-forge.ts'
import { ApiError, AuthError, type Exec, api, cliCall, commitParents, forHost, pages, parsePipelineUrl, parsePrUrl, parseRemote, quote, splitUrl, testsHead } from './forge.ts'
import { logger } from './log.ts'
import type { RunResult } from './proc.ts'
import { CLONE_URL, GROUP_PROJECT, mrUrl, PROJECT, pullUrl } from '../../tests/fixtures/names.ts'
import { cpuMs } from '../../tests/cpu.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'core-forge-'))
const log = logger('test')

const GH = { kind: 'github', cli: 'gh', host: 'github.com', project: PROJECT } as const
const GL = { kind: 'gitlab', cli: 'glab', host: 'gitlab.com', project: GROUP_PROJECT } as const

const answering = (r: Partial<RunResult>): Exec => async () => ({ ok: false, out: '', err: '', exit: 1, ...r })

test('splitUrl keeps a port the URL names and drops the scheme’s own', () => {
  assert.deepEqual(splitUrl('https://gitlab.internal:8443/x/y/-/pipelines/3'), ['gitlab.internal:8443', 'x/y/-/pipelines/3'])
  assert.deepEqual(splitUrl('https://gitlab.internal:443/x/y/'), ['gitlab.internal', 'x/y'])
  assert.deepEqual(splitUrl('http://ci.local:80/a/b'), ['ci.local', 'a/b'])
  assert.equal(splitUrl('not a url'), null)
  assert.equal(splitUrl('https://gitlab.internal:99999/x/y'), null)
})

test('a PR link names its forge by its path, whatever the host is called', () => {
  assert.deepEqual(parsePrUrl(pullUrl(91)), { repo: GH, number: 91 })
  assert.deepEqual(parsePrUrl('https://github.com/jd/gizmo/pull/91/files'), { repo: GH, number: 91 })
  assert.deepEqual(parsePrUrl(mrUrl(91)), { repo: GL, number: 91 })
  assert.deepEqual(parsePrUrl('https://code.acme.com:8443/a/b/-/merge_requests/7')?.repo, { kind: 'gitlab', cli: 'glab', host: 'code.acme.com:8443', project: 'a/b' })
  assert.equal(parsePrUrl('https://github.com/jd/gizmo/issues/91'), null)
  assert.equal(parsePrUrl('nonsense'), null)
})

test('a pipeline or Actions run link names its repo and id', () => {
  assert.deepEqual(parsePipelineUrl('https://github.com/jd/gizmo/actions/runs/123'), { repo: GH, id: 123 })
  assert.deepEqual(parsePipelineUrl('https://github.com/jd/gizmo/actions/runs/123/job/9'), { repo: GH, id: 123 })
  assert.deepEqual(parsePipelineUrl('https://gitlab.com/grp/sub/gizmo/-/pipelines/55'), { repo: GL, id: 55 })
  assert.equal(parsePipelineUrl(pullUrl(91)), null)
  assert.equal(parsePipelineUrl('nonsense'), null)
})

test('forHost goes by the name and says null when it cannot tell', () => {
  assert.equal(forHost('github.com'), 'github')
  assert.equal(forHost('github.acme.com'), 'github')
  assert.equal(forHost('gitlab.com'), 'gitlab')
  assert.equal(forHost('gitlab.internal:8443'), 'gitlab')
  assert.equal(forHost('ci.example.com'), null)
  assert.equal(forHost('code.github-mirror.example.com'), null)
})

test('a refused or missing login is an AuthError, anything else an ApiError with stderr’s last line', async () => {
  for (const err of ['HTTP 401: Bad credentials', 'glab auth login first', 'populate the GH_TOKEN environment variable with a token']) {
    await assert.rejects(cliCall(answering({ err, exit: 4 }), log, () => 1000)(['gh', 'api', 'x']), AuthError, err)
  }
  await assert.rejects(cliCall(answering({ err: 'some detail\nHTTP 502', exit: 1 }), log, () => 1000)(['gh', 'api', 'x']), (e: unknown) => e instanceof ApiError && e.message === 'HTTP 502')
  await assert.rejects(cliCall(answering({ err: '', exit: 3 }), log, () => 1000)(['gh']), (e: unknown) => e instanceof ApiError && e.message === 'exit 3')
  assert.equal(await cliCall(answering({ ok: true, out: 'ok\n', exit: 0 }), log, () => 1000)(['gh']), 'ok\n')
})

test('pages until a short page; a full last page costs one more call', async () => {
  const forge = fakeForge({ 'items?per_page=100&page=1': Array.from({ length: 100 }, (_, i) => i), 'items?per_page=100&page=2': [1, 2, 3] })
  const cx = cliCall(execWith(forge), log, () => 1000)
  assert.equal((await pages(cx, GH, 'items')).length, 103)
  assert.deepEqual(forge.calls.map(c => c.path), ['items?per_page=100&page=1', 'items?per_page=100&page=2'])
  forge.reset()
  forge.routes['items?per_page=100&page=2'] = []
  assert.equal((await pages(cx, GH, 'items')).length, 100)
  assert.equal(forge.calls.length, 2)
  forge.serve({ 'runs?x=1&per_page=100&page=1': { check_runs: [1, 2] } })
  assert.deepEqual(await pages(cx, GH, 'runs?x=1', 'check_runs'), [1, 2])
})

test('an empty answer is null, and a GET is the path alone', async () => {
  const forge = fakeForge({ empty: { _raw: '' }, blank: { _raw: '  \n' } })
  const cx = cliCall(execWith(forge), log, () => 1000)
  assert.equal(await api(cx, GL, 'empty'), null)
  assert.equal(await api(cx, GL, 'blank'), null)
  assert.deepEqual(forge.calls[0].argv, ['api', '--hostname', 'gitlab.com', 'empty'])
})

test('GitLab takes the project path as one escaped segment', () => {
  assert.equal(quote(GROUP_PROJECT), 'grp%2Fsub%2Fgizmo')
  assert.equal(quote("a b(c)!'*~"), "a%20b%28c%29%21%27%2A~")
})


test('a run stopped at its timeout says so, and a missing CLI is an ApiError that says missing', async () => {
  await assert.rejects(cliCall(answering({ exit: null, code: 'ETIMEDOUT' }), log, () => 90_000)(['gh']), (e: unknown) => e instanceof ApiError && e.message === 'no answer in 90 s')
  await assert.rejects(cliCall(answering({ err: 'spawn glab ENOENT', exit: null }), log, () => 1000)(['glab']), (e: unknown) => e instanceof ApiError && e.why === 'missing')
})

test('a merged-results pipeline tests the head when its merge commit has the head for a parent', async () => {
  const forge = fakeForge({ 'projects/grp%2Fsub%2Fgizmo/repository/commits/m1': { parent_ids: ['base', 'h1'] } })
  const call = cliCall(execWith(forge), log, () => 1000)
  const parents = (sha: string) => commitParents(call, GL, sha)
  assert.equal(await testsHead(parents, 91, '', 'h1', 'h1'), true)
  assert.equal(await testsHead(parents, 91, 'refs/merge-requests/91/merge', 'm1', 'h1'), true)
  assert.equal(await testsHead(parents, 91, 'refs/merge-requests/91/train', 'm1', 'h2'), false)
  assert.equal(await testsHead(parents, 92, 'refs/merge-requests/91/merge', 'm1', 'h1'), false, 'another PR’s pipeline')
  assert.equal(await testsHead(parents, 91, 'main', 'm1', 'h1'), false)
})

test('a git remote names its host and project, without a port', () => {
  assert.deepEqual(parseRemote(CLONE_URL), ['github.com', PROJECT])
  assert.deepEqual(parseRemote('https://gitlab.internal:8443/grp/sub/gizmo.git'), ['gitlab.internal', GROUP_PROJECT])
  assert.deepEqual(parseRemote('ssh://git@host:2222/a/b'), ['host', 'a/b'])
  assert.deepEqual(parseRemote('nonsense'), ['', ''])
})

test('a link whose project leads elsewhere in the forge’s API is no PR or pipeline', () => {
  for (const project of ['a/b%2F..%2F..%2Fuser', 'a/b%3Fx=1', 'a/b%23x', 'a//b', 'a/b%20c', 'a/b%2525']) {
    assert.equal(parsePrUrl(`https://github.com/${project}/pull/1`), null, project)
    assert.equal(parsePrUrl(`https://gitlab.com/${project}/-/merge_requests/1`), null, project)
    assert.equal(parsePipelineUrl(`https://gitlab.com/${project}/-/pipelines/1`), null, project)
  }
  assert.equal(parsePrUrl('https://gitlab.com/a/b.c/d_e-f/-/merge_requests/1')?.repo.project, 'a/b.c/d_e-f')
})

test('a very long link is no link, and is read at once', () => {
  assert.ok(cpuMs(() => assert.equal(parsePrUrl(`https://github.com/${'/ '.repeat(40_000)}a/b/pull/1`), null)) < 500)
  assert.equal(quote('a\ud800'), 'a%EF%BF%BD')
})

test('a link whose number is too big to hold exactly is no PR or pipeline', () => {
  for (const n of ['9007199254740993', '9'.repeat(400)]) {
    for (const url of [`https://github.com/jd/gizmo/pull/${n}`, `https://gitlab.example.com/platform/api/-/merge_requests/${n}`]) assert.equal(parsePrUrl(url), null, url)
    for (const url of [`https://github.com/jd/gizmo/actions/runs/${n}`, `https://gitlab.example.com/platform/api/-/pipelines/${n}`]) assert.equal(parsePipelineUrl(url), null, url)
  }
})
