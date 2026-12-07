// The forge and git calls the proposal kinds share, against a fake gh and
// glab (tests/fixtures/proposals/fake-forge.ts) and a fake runner: never a
// real host. Ported from the dominus plugin's test_agent_hub_forge.py and the parts
// of test_pr_babysit_forge.py that aren't the watcher's.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { RunResult } from '../../core/proc.ts'
import { clock, execWith, fakeForge } from '../../../tests/fixtures/proposals/fake-forge.ts'
import { ApiError, AuthError, api, loginHint } from '../../core/forge.ts'
import { GitError, SAFE_GIT, call, git, headNow, prInfo, proposing, running, send, timeoutMs, tokenHint } from './forge.ts'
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
  await send({ exec, clock: clock() }, GH, 'repos/u/gad/pulls/91/comments', 'POST', { body: 'Hi', side: 'RIGHT' }, { line: 42 })
  assert.deepEqual(forge.calls[0].argv, ['api', '--hostname', 'github.com', '-X', 'POST', 'repos/u/gad/pulls/91/comments', '-f', 'body=Hi', '-f', 'side=RIGHT', '-F', 'line=42'])
  await assert.rejects(send({ exec, clock: clock(89) }, GH, 'x', 'POST'), /^Error: Ran out of time before sending it; nothing was sent$/)
  assert.equal(forge.calls.length, 1, 'nothing sent')
})

test('the PR’s head now, and a forge that gives none is a failure, not an empty sha', async () => {
  const forge = fakeForge({ 'repos/u/gad/pulls/91': { head: { sha: 'abc' } }, 'projects/grp%2Fsub%2Fgad/merge_requests/91': { sha: 'def' } })
  const cx = { exec: execWith(forge) }
  assert.equal(await headNow(cx, GH, 91), 'abc')
  assert.equal(await headNow(cx, GL, 91), 'def')
  forge.serve({ 'repos/u/gad/pulls/91': {} })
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

test('a failure while proposing is the API’s 422, a refused login with the hint for that host', async () => {
  const url = 'https://github.example.com/u/gad/pull/91'
  await assert.rejects(
    proposing(url, async () => {
      throw new AuthError('HTTP 401: Bad credentials', 'auth', [], 1)
    }),
    (e: unknown) => e instanceof ProposeError && e.type === 'forge-failed' && e.message.startsWith("gh isn't logged in to github.example.com, ") && e.message.endsWith(' (HTTP 401: Bad credentials)'),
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
    (e: unknown) => e instanceof Error && e.message.startsWith("gh isn't logged in to github.example.com, ") && e.message.endsWith(' (HTTP 401: Bad credentials)'),
  )
})
