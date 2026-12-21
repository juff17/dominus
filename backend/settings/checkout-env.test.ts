import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { moveCheckoutEnv } from './checkout-env.ts'
import { envFile, readEnv } from './env.ts'

const LOGIN = 'JIRA_SITE=https://acme.atlassian.net\nJIRA_EMAIL=me@acme.test\nJIRA_API_TOKEN=fake\nJIRA_TOKEN_KIND=classic\n'

function setup({ isInstalled = true } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'checkout-env-')))
  const main = join(dir, 'main')
  const linked = join(main, '.git', 'worktrees', 'wt')
  const wt = join(dir, 'wt')
  const installed = join(dir, 'home', '.local', 'share', 'dominus')
  for (const d of [linked, wt, installed]) mkdirSync(d, { recursive: true })
  writeFileSync(join(linked, 'commondir'), '../..\n')
  writeFileSync(join(wt, '.git'), `gitdir: ${linked}\n`)
  if (isInstalled) symlinkSync(main, join(installed, 'current'))
  const env: NodeJS.ProcessEnv = { HOME: join(dir, 'home') }
  const to = envFile(env)
  const put = (file: string, body: string) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, body)
  }
  return { main, wt, old: join(main, '.env'), to, env, put }
}
const text = (f: string): string => readFileSync(f, 'utf8')
const isLink = (f: string): boolean => lstatSync(f).isSymbolicLink()

test('a checkout’s .env moves whole to ~/.config/dominus, at 0600, and a link stays for branches from before the move', () => {
  const b = setup()
  b.put(b.old, `# mine\n${LOGIN}OTHER=1\n`)
  assert.equal(moveCheckoutEnv(b.main, b.env), 'moved')
  assert.equal(text(b.to), `# mine\n${LOGIN}OTHER=1\n`)
  assert.equal(statSync(b.to).mode & 0o777, 0o600)
  assert.ok(isLink(b.old))
  assert.equal(readEnv({ file: b.old, environ: {}, keyring: null }).JIRA_API_TOKEN, 'fake', 'an older branch still reads the login')
  assert.equal(moveCheckoutEnv(b.main, b.env), 'none', 'it moves once')
})

test('a worktree of the installed checkout moves it too, so the first one to start has the login', () => {
  const b = setup()
  b.put(b.old, LOGIN)
  assert.equal(moveCheckoutEnv(b.wt, b.env), 'moved')
  assert.equal(text(b.to), LOGIN)
})

test('an app started before the move, with DOMINUS_ENV_FILE at the old place, moves it and still reads it', () => {
  const b = setup()
  b.put(b.old, LOGIN)
  const env = { ...b.env, DOMINUS_ENV_FILE: b.old }
  assert.equal(moveCheckoutEnv(b.main, env), 'moved')
  assert.equal(readEnv({ file: envFile(env), environ: {}, keyring: null }).JIRA_API_TOKEN, 'fake')
})

test('a blank file made by install is filled in, and keys only it has are kept', () => {
  const b = setup()
  b.put(b.old, LOGIN)
  b.put(b.to, 'JIRA_SITE=\nJIRA_EMAIL=\nJIRA_API_TOKEN=\nJIRA_TOKEN_KIND=scoped\nKIBANA_API_KEY=k\n')
  assert.equal(moveCheckoutEnv(b.main, b.env), 'moved')
  assert.equal(text(b.to), `${LOGIN}KIBANA_API_KEY=k\n`)
  assert.ok(isLink(b.old))
})

test('two different logins are never mixed or lost: both files stay', () => {
  const b = setup()
  b.put(b.old, `${LOGIN}KIBANA_API_KEY=k\n`)
  const other = 'JIRA_SITE=https://other.atlassian.net\n'
  b.put(b.to, other)
  assert.equal(moveCheckoutEnv(b.main, b.env), 'kept')
  assert.equal(text(b.to), other)
  assert.equal(text(b.old), `${LOGIN}KIBANA_API_KEY=k\n`)
})

test('nothing moves for a checkout this home didn’t install, or with DOMINUS_ENV_FILE set, so a test run never takes the real login', () => {
  const apart = setup({ isInstalled: false })
  const set = setup()
  for (const [b, env] of [[apart, apart.env], [set, { ...set.env, DOMINUS_ENV_FILE: '/x/.env' }]] as const) {
    b.put(b.old, LOGIN)
    assert.equal(moveCheckoutEnv(b.main, env), 'none')
    assert.equal(text(b.old), LOGIN)
    assert.ok(!isLink(b.old))
    assert.ok(!existsSync(b.to))
  }
})

test('when the new place can’t be written, the old file stays as it was', () => {
  const b = setup()
  b.put(b.old, LOGIN)
  b.put(join(b.env.HOME ?? '', '.config'), 'a file in the way\n')
  assert.equal(moveCheckoutEnv(b.main, b.env), 'failed')
  assert.equal(text(b.old), LOGIN)
  assert.ok(!isLink(b.old))
})
