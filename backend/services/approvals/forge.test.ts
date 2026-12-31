import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { type RunResult, run } from '../../core/proc.ts'
import { clock, execWith, fakeForge } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { ApiError, AuthError, api, loginHint } from '../../core/forge.ts'
import { SAFE_GIT } from '../../core/git.ts'
import { GitError, call, git, headNow, isDirty, prInfo, proposing, running, send, timeoutMs, tokenHint } from './forge.ts'
import type { Exec, Stored } from './types.ts'
import { ProposeError } from './types.ts'
import { GITLAB_HOST, GROUP_PROJECT, mrUrl, PROJECT, pullUrl, REPO_NAME } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-forge-'))

const GH = { kind: 'github', cli: 'gh', host: 'github.com', project: PROJECT } as const
const GL = { kind: 'gitlab', cli: 'glab', host: 'gitlab.com', project: GROUP_PROJECT } as const

const withPr = (pr: { forge: string; host: string }): Stored => ({ pr }) as unknown as Stored

function answering(r: Partial<RunResult>) {
  const seen: { args: string[]; opts?: { cwd?: string; timeoutMs?: number } }[] = []
  const exec: Exec = async (args, opts) => {
    seen.push({ args, opts })
    return { ok: false, out: '', err: '', exit: 1, ...r }
  }
  return { exec, seen }
}

test('the PR as proposals name it', () => {
  assert.deepEqual(prInfo(pullUrl(91)), {
    key: 'github.com/jd/gizmo#91',
    url: pullUrl(91),
    host: 'github.com',
    project: PROJECT,
    number: 91,
    forge: 'github',
    repo: REPO_NAME,
    ref: '#91',
  })
  const gl = prInfo(mrUrl(91))
  assert.deepEqual([gl.key, gl.forge, gl.repo, gl.ref], ['gitlab.com/grp/sub/gizmo#91', 'gitlab', REPO_NAME, '!91'])
  assert.throws(() => prInfo('https://example.com/x'), (e: unknown) => e instanceof ProposeError && e.status === 422 && e.field === 'prUrl' && /Not a PR link/.test(e.message))
})

test('the login hint names the host to log in to', () => {
  assert.match(loginHint('gh', 'github.acme.com'), /Run `gh auth login --hostname github\.acme\.com` in a terminal/)
  assert.equal(
    loginHint('glab', ''),
    "glab isn’t logged in, or its token lacks a permission this needs. Run `glab auth login --use-keyring` in a terminal or press Log in in Settings › GitLab (the README’s Tokens section lists the permissions), then try again",
  )
  assert.match(tokenHint(withPr({ forge: 'github', host: 'github.com' })), /Run `gh auth login --hostname github\.com`/)
  assert.match(tokenHint(withPr({ forge: 'gitlab', host: GITLAB_HOST })), /Run `glab auth login --use-keyring --hostname gitlab\.example\.com`/)
})

test('every call is bounded by the approval’s deadline, and by 120 s outside one', async () => {
  assert.equal(timeoutMs(), 120_000)
  assert.equal(timeoutMs(clock(30)), 30_000)
  assert.equal(timeoutMs(clock(500)), 120_000)
  assert.equal(timeoutMs(clock(0.2)), 1000)
  const a = answering({ ok: true, out: '{}', exit: 0 })
  await api(call({ exec: a.exec, clock: clock(95) }), GH, 'user')
  assert.deepEqual(a.seen[0], { args: ['gh', 'api', '--hostname', 'github.com', 'user'], opts: { timeoutMs: 95_000 } })
})

test('a send starts only with the time to finish, fields as -f and numbers as -F', async () => {
  const forge = fakeForge()
  const exec = execWith(forge)
  await send({ exec, clock: clock() }, GH, 'repos/jd/gizmo/pulls/91/comments', 'POST', { body: 'Hi', commit_id: 'abc', path: 'a.ts', side: 'RIGHT' }, { line: 42 })
  assert.deepEqual(forge.calls[0].argv, ['api', '--hostname', 'github.com', '-X', 'POST', 'repos/jd/gizmo/pulls/91/comments', '-f', 'body=Hi', '-f', 'commit_id=abc', '-f', 'path=a.ts', '-f', 'side=RIGHT', '-F', 'line=42'])
  await assert.rejects(send({ exec, clock: clock(89) }, GH, 'x', 'POST'), /^Error: Ran out of time before sending it; nothing was sent$/)
  assert.equal(forge.calls.length, 1, 'nothing sent')
})

test('the PR’s head now, and a forge that gives none is a failure, not an empty sha', async () => {
  const forge = fakeForge({ 'repos/jd/gizmo/pulls/91': { head: { sha: 'abc' } }, 'projects/grp%2Fsub%2Fgizmo/merge_requests/91': { sha: 'def' } })
  const cx = { exec: execWith(forge) }
  assert.equal(await headNow(cx, GH, 91), 'abc')
  assert.equal(await headNow(cx, GL, 91), 'def')
  forge.serve({ 'repos/jd/gizmo/pulls/91': {} })
  await assert.rejects(headNow(cx, GH, 91), ApiError)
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

test('looking for uncommitted changes finds them and never runs a filter the repo’s own config names', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'proposals-dirty-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cx = { exec: (args: string[]) => run(args) }
  const own = async (...args: string[]) => assert.ok((await run(['git', '-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args])).ok, args.join(' '))
  const ran = join(dir, '.git', 'ran')
  writeFileSync(join(dir, 'a.txt'), 'a\n')
  await own('init', '-q')
  await own('add', 'a.txt')
  await own('commit', '-qm', 'first')
  await own('config', 'filter.sly.clean', `touch '${ran}'; cat`)
  writeFileSync(join(dir, '.git', 'info', 'attributes'), '*.txt filter=sly\n')
  utimesSync(join(dir, 'a.txt'), 1, 1)
  assert.equal(await isDirty(cx, dir), false)
  writeFileSync(join(dir, 'a.txt'), 'b\n')
  assert.equal(await isDirty(cx, dir), true)
  assert.ok(!existsSync(ran))
})

test('a failure while proposing is the API’s 422, a refused login with the hint for that host', async () => {
  const url = 'https://github.example.com/jd/gizmo/pull/91'
  await assert.rejects(
    proposing(url, async () => {
      throw new AuthError('HTTP 401: Bad credentials', 'auth', [], 1)
    }),
    (e: unknown) => e instanceof ProposeError && e.type === 'forge-failed' && e.message.startsWith('gh isn’t logged in to github.example.com, ') && e.message.endsWith(' (HTTP 401: Bad credentials)'),
  )
  await assert.rejects(
    proposing(url, async () => {
      throw new ApiError('HTTP 502', 'failed', [], 1)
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
      throw new AuthError('HTTP 401: Bad credentials', 'auth', [], 1)
    }),
    (e: unknown) => e instanceof Error && e.message.startsWith('gh isn’t logged in to github.example.com, ') && e.message.endsWith(' (HTTP 401: Bad credentials)'),
  )
})
