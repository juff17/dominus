import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RunResult, Runner } from '../../core/proc.ts'
import { checkLogin, logins, parseStatus, viewOf } from './logins.ts'
import { LOGIN } from '../../../tests/fixtures/names.ts'

const GH_IN = `github.com
  ✓ Logged in to github.com account jd (keyring)
  - Active account: true
  - Git operations protocol: https
  - Token: gho_************************************
  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'
`

const GH_TWO = `github.com
  ✓ Logged in to github.com account old-me (keyring)
  - Active account: false
  - Token scopes: 'repo'
  ✓ Logged in to github.com account jd (GH_TOKEN)
  - Active account: true
  - Token scopes: 'gist'
`

const GH_FAILED = `github.com
  X Failed to log in to github.com account jd (keyring)
  - Active account: true
  - The token in keyring is invalid.
  - To re-authenticate, run: gh auth login -h github.com
`

const GLAB_IN = `gitlab.com
  ✓ Logged in to gitlab.com as jd (keyring)
  ✓ Git operations for gitlab.com configured to use ssh protocol.
  ✓ Token: **************************
`

const said = (r: Partial<RunResult>): Runner => async () => ({ ok: true, out: '', err: '', exit: 0, ...r })

test('gh status: the active account, where its token lives and its scopes', () => {
  assert.deepEqual(parseStatus(GH_IN), { isOk: true, account: LOGIN, where: 'keyring', isActive: true, scopes: ['gist', 'read:org', 'repo', 'workflow'], said: '' })
  const two = parseStatus(GH_TWO)
  assert.equal(two?.account, LOGIN)
  assert.equal(two?.where, 'GH_TOKEN')
})

test('a refused login keeps the reason gh gives', () => {
  const b = parseStatus(GH_FAILED)
  assert.equal(b?.isOk, false)
  assert.equal(b?.said, 'Failed to log in to github.com account jd (keyring)')
})

test('logged in with a keyring token and every scope', async () => {
  const l = await checkLogin(said({ out: GH_IN }), 'gh', 'github.com', () => 5)
  assert.deepEqual(l, { cli: 'gh', host: 'github.com', state: 'in', account: LOGIN, source: 'keyring', envVar: '', missingScopes: [], err: '', at: 5 })
})

test('an exported token that wins over the keyring is named, and a missing scope is listed', async () => {
  const l = await checkLogin(said({ out: GH_TWO }), 'gh', 'github.com')
  assert.equal(l.state, 'in')
  assert.equal(l.source, 'env')
  assert.equal(l.envVar, 'GH_TOKEN')
  assert.deepEqual(l.missingScopes, ['repo', 'read:org'])
})

test('glab logged in, from its stderr', async () => {
  const l = await checkLogin(said({ ok: false, exit: 1, err: GLAB_IN }), 'glab', 'gitlab.com')
  assert.equal(l.state, 'in')
  assert.equal(l.account, LOGIN)
  assert.equal(l.source, 'keyring')
})

test('not logged in, not installed, and no answer in time', async () => {
  const out = await checkLogin(said({ ok: false, exit: 1, err: 'x gitlab.acme.test has not been authenticated with glab. Run `glab auth login` to authenticate' }), 'glab', 'gitlab.acme.test')
  assert.equal(out.state, 'out')
  assert.match(out.err, /has not been authenticated/)
  const gone = await checkLogin(said({ ok: false, exit: null, err: 'spawn gh ENOENT' }), 'gh', 'github.com')
  assert.equal(gone.state, 'missing')
  const slow = await checkLogin(said({ ok: false, exit: null, code: 'ETIMEDOUT' }), 'gh', 'github.com', Date.now, 20_000)
  assert.deepEqual([slow.state, slow.err], ['failed', 'no answer in 20 s'])
})

test('a refused login never shows the masked token line', async () => {
  const l = await checkLogin(said({ ok: false, exit: 1, out: GH_FAILED }), 'gh', 'github.com')
  assert.equal(l.state, 'out')
  assert.doesNotMatch(l.err, /gho_/)
  const odd = await checkLogin(said({ ok: false, exit: 1, err: 'X Token: gho_**** is invalid, not logged in\nX You are not logged in to github.com' }), 'gh', 'github.com')
  assert.equal(odd.err, 'You are not logged in to github.com')
})

test('the login command runs on the host, and glab keeps its token in the keyring', () => {
  const base = { state: 'out' as const, account: '', source: null, envVar: '', missingScopes: [], err: '', at: 0 }
  assert.deepEqual(viewOf({ ...base, cli: 'gh', host: 'github.com' }).argv, ['gh', 'auth', 'login', '--hostname', 'github.com'])
  const gl = viewOf({ ...base, cli: 'glab', host: 'git.acme.test' })
  assert.equal(gl.command, 'glab auth login --use-keyring --hostname git.acme.test')
  assert.equal(viewOf({ ...base, cli: 'gh', host: 'ghe.acme.test' }).isEnterprise, true)
})

test('the first read checks every host once, and shows them as checking until it ends', async () => {
  const calls: string[][] = []
  let finish = (): void => {}
  const gate = new Promise<void>(r => (finish = r))
  const run: Runner = async args => {
    calls.push(args)
    await gate
    return { ok: true, out: GH_IN, err: '', exit: 0 }
  }
  let changes = 0
  const l = logins({ run, targets: () => [{ cli: 'gh', host: 'github.com' }], log: { debug() {}, info() {}, warn() {} }, changed: () => changes++ })
  assert.equal(l.view()[0].state, 'checking')
  l.view()
  assert.equal(calls.length, 1)
  finish()
  const [after] = await l.check()
  assert.equal(after.state, 'in')
  assert.equal(l.view()[0].account, LOGIN)
  assert.ok(changes >= 2)
})

test('a refused Monitors read re-checks a login that looked fine, at most once a minute', async () => {
  let t = 0
  let calls = 0
  const run: Runner = async () => (calls++, { ok: true, out: GH_IN, err: '', exit: 0 })
  const l = logins({ run, targets: () => [{ cli: 'gh', host: 'github.com' }], log: { debug() {}, info() {}, warn() {} }, changed: () => {}, now: () => t })
  await l.check()
  l.stale({ cli: 'gh', host: 'github.com' })
  assert.equal(calls, 1)
  t = 61_000
  l.stale({ cli: 'gh', host: 'github.com' })
  assert.equal(calls, 2)
  await l.check()
})
