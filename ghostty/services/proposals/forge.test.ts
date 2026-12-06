// The forge and git calls the proposal kinds share, against a fake gh and
// glab (tests/fixtures/proposals/fake-forge.ts) and a fake runner: never a
// real host. Ported from hub-plugin's test_agent_hub_forge.py and the parts
// of test_pr_babysit_forge.py that aren't the watcher's.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { RunResult } from '../../core/proc.ts'
import { clock, execWith, fakeForge } from '../../../tests/fixtures/proposals/fake-forge.ts'
import {
  ApiError,
  AuthError,
  GitError,
  SAFE_GIT,
  api,
  forHost,
  git,
  headNow,
  loginHint,
  pages,
  parsePrUrl,
  prInfo,
  proposing,
  pyOr,
  quote,
  run,
  running,
  send,
  splitLines,
  splitUrl,
  testsHead,
  timeoutMs,
  tokenHint,
} from './forge.ts'
import type { Exec, Stored } from './types.ts'
import { ProposeError } from './types.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-forge-'))

const GH = { kind: 'github', cli: 'gh', host: 'github.com', project: 'u/gad' } as const
const GL = { kind: 'gitlab', cli: 'glab', host: 'gitlab.com', project: 'grp/sub/gad' } as const

// A stored proposal with only its PR's forge and host, all a hint reads.
const withPr = (pr: { forge: string; host: string }): Stored => ({ pr }) as unknown as Stored

// A runner that answers every call with `r`, recording what it was asked.
function answering(r: Partial<RunResult>) {
  const seen: { args: string[]; opts?: { cwd?: string; timeoutMs?: number } }[] = []
  const exec: Exec = async (args, opts) => {
    seen.push({ args, opts })
    return { ok: false, out: '', err: '', exit: 1, ...r }
  }
  return { exec, seen }
}

test('splitUrl keeps a port the URL names and drops the scheme’s own', () => {
  assert.deepEqual(splitUrl('https://gitlab.internal:8443/x/y/-/pipelines/3'), ['gitlab.internal:8443', 'x/y/-/pipelines/3'])
  assert.deepEqual(splitUrl('https://gitlab.internal:443/x/y/'), ['gitlab.internal', 'x/y'])
  assert.deepEqual(splitUrl('http://ci.local:80/a/b'), ['ci.local', 'a/b'])
  assert.equal(splitUrl('not a url'), null)
  assert.equal(splitUrl('https://gitlab.internal:99999/x/y'), null)
})

test('a PR or MR link names its forge by its path, whatever the host is called', () => {
  assert.deepEqual(parsePrUrl('https://github.com/u/gad/pull/91'), { forge: GH, number: 91 })
  assert.deepEqual(parsePrUrl('https://github.com/u/gad/pull/91/files'), { forge: GH, number: 91 })
  assert.deepEqual(parsePrUrl('https://gitlab.com/grp/sub/gad/-/merge_requests/91'), { forge: GL, number: 91 })
  assert.deepEqual(parsePrUrl('https://code.acme.com:8443/a/b/-/merge_requests/7')?.forge, { kind: 'gitlab', cli: 'glab', host: 'code.acme.com:8443', project: 'a/b' })
  assert.equal(parsePrUrl('https://github.com/u/gad/issues/91'), null)
  assert.equal(parsePrUrl('nonsense'), null)
})

test('forHost goes by the name and says null when it cannot tell', () => {
  assert.equal(forHost('github.com'), 'github')
  assert.equal(forHost('github.acme.com'), 'github')
  assert.equal(forHost('gitlab.com'), 'gitlab')
  assert.equal(forHost('gitlab.internal:8443'), 'gitlab')
  assert.equal(forHost('ci.example.com'), null)
  // Only the first label counts.
  assert.equal(forHost('code.github-mirror.example.com'), null)
})

test('the PR as proposals name it', () => {
  assert.deepEqual(prInfo('https://github.com/u/gad/pull/91'), {
    key: 'github.com/u/gad#91',
    url: 'https://github.com/u/gad/pull/91',
    host: 'github.com',
    project: 'u/gad',
    number: 91,
    forge: 'github',
    repo: 'gad',
    ref: '#91',
  })
  const gl = prInfo('https://gitlab.com/grp/sub/gad/-/merge_requests/91')
  assert.deepEqual([gl.key, gl.forge, gl.repo, gl.ref], ['gitlab.com/grp/sub/gad#91', 'gitlab', 'gad', '!91'])
  assert.throws(() => prInfo('https://example.com/x'), (e: unknown) => e instanceof ProposeError && e.status === 422 && e.field === 'prUrl' && /Not a PR or MR link/.test(e.message))
})

test('the login hint names the host to log in to', () => {
  assert.match(loginHint('gh', 'github.acme.com'), /Run `gh auth login --hostname github\.acme\.com` in a terminal/)
  assert.equal(
    loginHint('glab', ''),
    "glab isn't logged in, or its token lacks a permission this needs. Run `glab auth login` in a terminal (the README's Tokens section lists the permissions), then try again",
  )
  assert.match(tokenHint(withPr({ forge: 'github', host: 'github.com' })), /Run `gh auth login --hostname github\.com`/)
  assert.match(tokenHint(withPr({ forge: 'gitlab', host: 'gitlab.example.com' })), /Run `glab auth login --hostname gitlab\.example\.com`/)
})

test('a refused or missing login is an AuthError, anything else an ApiError with stderr’s last line', async () => {
  for (const err of ['HTTP 401: Bad credentials', 'glab auth login first', 'populate the GH_TOKEN environment variable with a token']) {
    await assert.rejects(run(answering({ err, exit: 4 }), ['gh', 'api', 'x']), AuthError, err)
  }
  await assert.rejects(run(answering({ err: 'some detail\nHTTP 502', exit: 1 }), ['gh', 'api', 'x']), (e: unknown) => e instanceof ApiError && e.message === 'HTTP 502')
  await assert.rejects(run(answering({ err: '', exit: 3 }), ['gh']), (e: unknown) => e instanceof ApiError && e.message === 'exit 3')
  assert.equal(await run(answering({ ok: true, out: 'ok\n', exit: 0 }), ['gh']), 'ok\n')
})

test('every call is bounded by the approval’s deadline, and by 120 s outside one', async () => {
  assert.equal(timeoutMs(), 120_000)
  assert.equal(timeoutMs(clock(30)), 30_000)
  assert.equal(timeoutMs(clock(500)), 120_000)
  assert.equal(timeoutMs(clock(0.2)), 1000)
  const a = answering({ ok: true, out: '{}', exit: 0 })
  await api({ exec: a.exec, clock: clock(95) }, GH, 'user')
  assert.deepEqual(a.seen[0], { args: ['gh', 'api', '--hostname', 'github.com', 'user'], opts: { timeoutMs: 95_000 } })
})

test('pages until a short page; a full last page costs one more call', async () => {
  const forge = fakeForge({ 'items?per_page=100&page=1': Array.from({ length: 100 }, (_, i) => i), 'items?per_page=100&page=2': [1, 2, 3] })
  const cx = { exec: execWith(forge) }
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
  const cx = { exec: execWith(forge) }
  assert.equal(await api(cx, GL, 'empty'), null)
  assert.equal(await api(cx, GL, 'blank'), null)
  assert.deepEqual(forge.calls[0].argv, ['api', '--hostname', 'gitlab.com', 'empty'])
})

test('a send starts only with the time to finish, fields as -f and numbers as -F', async () => {
  const forge = fakeForge()
  const exec = execWith(forge)
  await send({ exec, clock: clock() }, GH, 'repos/u/gad/pulls/91/comments', 'POST', { body: 'Hi', side: 'RIGHT' }, { line: 42 })
  assert.deepEqual(forge.calls[0].argv, ['api', '--hostname', 'github.com', '-X', 'POST', 'repos/u/gad/pulls/91/comments', '-f', 'body=Hi', '-f', 'side=RIGHT', '-F', 'line=42'])
  await assert.rejects(send({ exec, clock: clock(89) }, GH, 'x', 'POST'), /^Error: Ran out of time before sending it; nothing was sent$/)
  assert.equal(forge.calls.length, 1, 'nothing sent')
})

test('GitLab takes the project path as one escaped segment', () => {
  assert.equal(quote('grp/sub/gad'), 'grp%2Fsub%2Fgad')
  assert.equal(quote("a b(c)!'*~"), "a%20b%28c%29%21%27%2A~")
})

test('the PR’s head now, and a forge that gives none is a failure, not an empty sha', async () => {
  const forge = fakeForge({ 'repos/u/gad/pulls/91': { head: { sha: 'abc' } }, 'projects/grp%2Fsub%2Fgad/merge_requests/91': { sha: 'def' } })
  const cx = { exec: execWith(forge) }
  assert.equal(await headNow(cx, GH, 91), 'abc')
  assert.equal(await headNow(cx, GL, 91), 'def')
  forge.serve({ 'repos/u/gad/pulls/91': {} })
  await assert.rejects(headNow(cx, GH, 91), ApiError)
})

test('a merged-results pipeline tests the head when its merge commit has the head for a parent', async () => {
  const forge = fakeForge({ 'projects/grp%2Fsub%2Fgad/repository/commits/m1': { parent_ids: ['base', 'h1'] } })
  const cx = { exec: execWith(forge) }
  assert.equal(await testsHead(cx, GL, 91, '', 'h1', 'h1'), true)
  assert.equal(await testsHead(cx, GL, 91, 'refs/merge-requests/91/merge', 'm1', 'h1'), true)
  assert.equal(await testsHead(cx, GL, 91, 'refs/merge-requests/91/train', 'm1', 'h2'), false)
  assert.equal(await testsHead(cx, GL, 92, 'refs/merge-requests/91/merge', 'm1', 'h1'), false, 'another MR’s pipeline')
  assert.equal(await testsHead(cx, GL, 91, 'main', 'm1', 'h1'), false)
})

test('git runs with nothing of the worktree’s able to start a program, and says why it failed', async () => {
  const ok = answering({ ok: true, out: ' abc \n', exit: 0 })
  assert.equal(await git(ok, '/w', 'rev-parse', 'HEAD'), 'abc')
  assert.deepEqual(ok.seen[0].args, ['git', ...SAFE_GIT, '-C', '/w', 'rev-parse', 'HEAD'])
  assert.deepEqual(SAFE_GIT, ['-c', 'core.fsmonitor=', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never'])
  const push = answering({ err: 'To x\n ! [rejected]        feat -> feat (stale info)\nerror: failed to push some refs', exit: 1 })
  await assert.rejects(git(push, '/w', 'push'), (e: unknown) => e instanceof GitError && e.code === 1 && e.message === '! [rejected]        feat -> feat (stale info)')
  const remote = answering({ err: 'remote: Permission denied\nfatal: unable to access', exit: 128 })
  await assert.rejects(git(remote, '/w', 'push'), (e: unknown) => e instanceof GitError && e.code === 128 && e.message === 'remote: Permission denied')
  await assert.rejects(git(answering({ exit: 2 }), '/w', 'grep'), (e: unknown) => e instanceof GitError && e.message === 'git grep failed')
})

test('splitLines cuts as Python’s str.splitlines does', () => {
  assert.deepEqual(splitLines(''), [])
  assert.deepEqual(splitLines('a\n'), ['a'])
  assert.deepEqual(splitLines('\n'), [''])
  assert.deepEqual(splitLines('a\r\nb\rc\n\nd'), ['a', 'b', 'c', '', 'd'])
  assert.deepEqual(splitLines('a\u2028b'), ['a', 'b'])
})

test('`a or b` as Python reads it', () => {
  assert.equal(pyOr({}, [], '', 0, 'x'), 'x')
  assert.equal(pyOr(null, ''), '')
  assert.deepEqual(pyOr({ a: 1 }, 'x'), { a: 1 })
})

test('a failure while proposing is the API’s 422, a refused login with the hint for that host', async () => {
  const url = 'https://github.example.com/u/gad/pull/91'
  await assert.rejects(
    proposing(url, async () => {
      throw new AuthError('HTTP 401: Bad credentials')
    }),
    (e: unknown) => e instanceof ProposeError && e.type === 'forge-failed' && e.message.startsWith("gh isn't logged in to github.example.com, ") && e.message.endsWith(' (HTTP 401: Bad credentials)'),
  )
  await assert.rejects(
    proposing(url, async () => {
      throw new ApiError('HTTP 502')
    }),
    (e: unknown) => e instanceof ProposeError && e.type === 'forge-failed' && e.message === 'HTTP 502',
  )
  await assert.rejects(
    proposing(url, async () => {
      throw new GitError('fatal: bad revision', 128)
    }),
    (e: unknown) => e instanceof ProposeError && e.type === 'invalid',
  )
})

test('a refused login while approving says how to log in to the proposal’s own host', async () => {
  const p = withPr({ forge: 'github', host: 'github.example.com' })
  await assert.rejects(
    running(p, async () => {
      throw new AuthError('HTTP 401: Bad credentials')
    }),
    (e: unknown) => e instanceof Error && e.message.startsWith("gh isn't logged in to github.example.com, ") && e.message.endsWith(' (HTTP 401: Bad credentials)'),
  )
})
