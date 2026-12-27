import assert from 'node:assert/strict'
import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { envFile, envSet, envValueProblem, jiraLogin, moveToKeyring, parseEnv, readEnv, setEnvLines, writeEnv, kibanaKey } from './env.ts'
import { type Keyring, type Spawn, secretTool, systemKeyring } from './keyring.ts'
import { ACCOUNT_EMAIL, SITE_URL } from '../../tests/fixtures/names.ts'

test('.env lines: comments, quotes, export and a trailing comment', () => {
  const env = parseEnv(
    [
      '# comment',
      'JIRA_SITE=https://acme.atlassian.net',
      'export JIRA_EMAIL = me@acme.test',
      'JIRA_API_TOKEN="abc # not a comment"',
      'JIRA_TOKEN_KIND=scoped   # scoped | classic',
      'EMPTY=',
      'HINTED=   # e.g. https://acme.atlassian.net',
      'HASHED=abc#def',
      'not a line',
    ].join('\n'),
  )
  assert.deepEqual(env, {
    JIRA_SITE: SITE_URL,
    JIRA_EMAIL: ACCOUNT_EMAIL,
    JIRA_API_TOKEN: 'abc # not a comment',
    JIRA_TOKEN_KIND: 'scoped',
    EMPTY: '',
    HINTED: '',
    HASHED: 'abc#def',
  })
})

test('the environment wins over the file, and a missing file reads as empty', () => {
  const read = () => 'JIRA_SITE=https://file.test\nJIRA_EMAIL=file@test'
  assert.deepEqual(readEnv({ read, environ: { JIRA_SITE: 'https://env.test' } }), { JIRA_SITE: 'https://env.test', JIRA_EMAIL: 'file@test' })
  assert.deepEqual(readEnv({ read: () => undefined, environ: {} }), {})
})

test('envSet says only whether each key has a value', () => {
  const read = () => 'JIRA_SITE=https://acme.atlassian.net\nJIRA_API_TOKEN=\nJIRA_EMAIL=me@acme.test'
  assert.deepEqual(envSet({ read, environ: {} }), { JIRA_SITE: true, JIRA_EMAIL: true, JIRA_API_TOKEN: false, JIRA_TOKEN_KIND: false })
})

test('writing a Jira key replaces its line in place and leaves every other line as it was', () => {
  const before = '# keep me\nJIRA_SITE=\nexport JIRA_EMAIL=old@acme.test\nOTHER=1\n'
  const after = setEnvLines(before, { JIRA_SITE: SITE_URL, JIRA_EMAIL: ACCOUNT_EMAIL, JIRA_API_TOKEN: 'abc' })
  assert.equal(after, '# keep me\nJIRA_SITE=https://acme.atlassian.net\nJIRA_EMAIL=me@acme.test\nOTHER=1\nJIRA_API_TOKEN=abc\n')
  assert.equal(setEnvLines(after, { JIRA_API_TOKEN: null, JIRA_SITE: undefined }), after.replace('JIRA_API_TOKEN=abc', 'JIRA_API_TOKEN='))
})

test('a value with a space, # or quote reads back as written', () => {
  for (const v of ['a b', 'x#y', 'say "hi"', "it's"]) assert.equal(parseEnv(setEnvLines('', { JIRA_EMAIL: v })).JIRA_EMAIL, v)
  assert.match(envValueProblem('JIRA_API_TOKEN', 'a\nb') ?? '', /line break/)
  assert.match(envValueProblem('JIRA_TOKEN_KIND', 'other') ?? '', /scoped or classic/)
})

test('.env is written at 0600, from .env.example when there is none yet', () => {
  const dir = mkdtempSync(join(tmpdir(), 'env-'))
  try {
    const file = join(dir, 'sub', '.env')
    const example = join(dir, '.env.example')
    writeFileSync(example, '# a comment\nJIRA_SITE=\nJIRA_TOKEN_KIND=scoped\n')
    writeEnv({ JIRA_SITE: SITE_URL, JIRA_API_TOKEN: 'tok' }, file, example)
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(readFileSync(file, 'utf8'), '# a comment\nJIRA_SITE=https://acme.atlassian.net\nJIRA_TOKEN_KIND=scoped\nJIRA_API_TOKEN=tok\n')
    chmodSync(file, 0o644)
    writeEnv({ JIRA_API_TOKEN: null }, file, example)
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.match(readFileSync(file, 'utf8'), /^JIRA_API_TOKEN=$/m)
    assert.throws(() => writeEnv({ OTHER: 'x' } as never, file, example), /isn’t a Jira key/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the login view gives site, email and kind, only whether a token is set, and which keys the environment sets', () => {
  const read = () => 'JIRA_SITE=https://file.test\nJIRA_EMAIL=me@file.test\nJIRA_API_TOKEN=secret\nJIRA_TOKEN_KIND=classic'
  const v = jiraLogin({ file: '/x/.env', read, environ: { JIRA_EMAIL: 'me@env.test' } })
  assert.deepEqual(v, { file: '/x/.env', site: 'https://file.test', email: 'me@env.test', kind: 'classic', isTokenSet: true, fromEnv: ['JIRA_EMAIL'], store: 'file', hasKeyring: false })
  assert.ok(!JSON.stringify(v).includes('secret'))
})

const TOKEN_HOME = 'The Jira token goes only to the system keyring, or to .env (0600) when there is no keyring, never to settings.json or install.json, because agents can read those files.'

const memoryKeyring = (works = true) => {
  const kept = new Map<string, string>()
  const k: Keyring = {
    get: account => kept.get(account) ?? null,
    set: (account, _label, secret) => (works ? (kept.set(account, secret), true) : false),
    clear: account => kept.delete(account),
  }
  return { k, kept }
}

test('with a keyring, the token goes there and .env keeps only a mark', () => {
  const dir = mkdtempSync(join(tmpdir(), 'env-keyring-'))
  try {
    const file = join(dir, '.env')
    writeFileSync(file, 'JIRA_SITE=https://acme.atlassian.net\nJIRA_EMAIL=me@acme.test\nJIRA_API_TOKEN=old\n')
    const { k, kept } = memoryKeyring()
    writeEnv({ JIRA_API_TOKEN: 'fresh-token' }, file, join(dir, 'none'), k)
    const text = readFileSync(file, 'utf8')
    assert.ok(!text.includes('fresh-token') && !text.includes('old'), `${TOKEN_HOME}\n${text}`)
    assert.match(text, /^JIRA_API_TOKEN=$/m, TOKEN_HOME)
    assert.match(text, /^JIRA_TOKEN_STORE=keyring$/m, TOKEN_HOME)
    assert.equal(kept.get('jira-api-token'), 'fresh-token', TOKEN_HOME)
    assert.equal(readEnv({ file, environ: {}, keyring: k }).JIRA_API_TOKEN, 'fresh-token')
    assert.equal(envSet({ file, environ: {}, keyring: null }).JIRA_API_TOKEN, true, 'set without asking the keyring')
    const v = jiraLogin({ file, environ: {}, keyring: k })
    assert.deepEqual([v.store, v.isTokenSet, v.hasKeyring], ['keyring', true, true])
    assert.equal(jiraLogin({ file, environ: { JIRA_API_TOKEN: 'exported' }, keyring: k }).store, 'env')
    writeEnv({ JIRA_API_TOKEN: null }, file, join(dir, 'none'), k)
    assert.equal(kept.size, 0)
    assert.doesNotMatch(readFileSync(file, 'utf8'), /JIRA_TOKEN_STORE=keyring/)
    assert.equal(jiraLogin({ file, environ: {}, keyring: k }).store, 'none')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a keyring that refuses the token leaves it in .env, and no keyring at all does too', () => {
  const dir = mkdtempSync(join(tmpdir(), 'env-keyring-'))
  try {
    const file = join(dir, '.env')
    writeEnv({ JIRA_API_TOKEN: 'tok' }, file, join(dir, 'none'), memoryKeyring(false).k)
    assert.match(readFileSync(file, 'utf8'), /^JIRA_API_TOKEN=tok$/m, TOKEN_HOME)
    assert.doesNotMatch(readFileSync(file, 'utf8'), /JIRA_TOKEN_STORE/, TOKEN_HOME)
    writeEnv({ JIRA_API_TOKEN: 'tok2' }, file, join(dir, 'none'), null)
    const v = jiraLogin({ file, environ: {}, keyring: null })
    assert.deepEqual([v.store, v.hasKeyring], ['file', false])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('secret-tool gets the token on stdin, never in its arguments', () => {
  const calls: { args: string[]; input?: string }[] = []
  const spawn: Spawn = (_cmd, args, opts) => (calls.push({ args, input: opts.input }), { status: 0, stdout: args[0] === 'lookup' ? 'tok\n' : '' })
  const k = secretTool(spawn)
  assert.equal(k.set('jira-api-token', 'Dominus Jira API token', 'tok'), true)
  assert.equal(k.get('jira-api-token'), 'tok')
  assert.deepEqual(calls[0], { args: ['store', '--label=Dominus Jira API token', 'service', 'dominus', 'account', 'jira-api-token'], input: 'tok' })
  assert.ok(!calls.some(c => c.args.includes('tok')))
  for (const failed of [{ status: 1, stdout: 'tok' }, { status: null, stdout: 'tok', error: new Error('timed out') }]) {
    const broken = secretTool(() => failed)
    assert.deepEqual([broken.get('jira-api-token'), broken.set('jira-api-token', 'Jira', 'tok'), broken.clear('jira-api-token')], [null, false, false], 'a failed call must say so, or the secret is taken for saved and lost')
  }
})

test('tests and DOMINUS_KEYRING=off never reach the real keyring', () => {
  const PATH = mkdtempSync(join(tmpdir(), 'env-path-'))
  try {
    writeFileSync(join(PATH, 'secret-tool'), '#!/bin/sh\n', { mode: 0o755 })
    assert.notEqual(systemKeyring({ PATH }), null, 'secret-tool is there to be used')
    assert.equal(systemKeyring({ NODE_TEST_CONTEXT: 'child', PATH }), null)
    assert.equal(systemKeyring({ DOMINUS_KEYRING: 'off', PATH }), null)
  } finally {
    rmSync(PATH, { recursive: true, force: true })
  }
})

test('a token saved before the keyring was there moves into it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'env-keyring-'))
  try {
    const file = join(dir, '.env')
    writeFileSync(file, 'JIRA_SITE=https://acme.atlassian.net\nJIRA_API_TOKEN=plain\n')
    assert.equal(moveToKeyring(file, null), 'no-keyring')
    assert.equal(moveToKeyring(file, memoryKeyring(false).k), 'refused')
    const { k, kept } = memoryKeyring()
    assert.equal(moveToKeyring(file, k), 'moved')
    assert.equal(kept.get('jira-api-token'), 'plain', TOKEN_HOME)
    assert.doesNotMatch(readFileSync(file, 'utf8'), /plain/, TOKEN_HOME)
    assert.equal(moveToKeyring(file, k), 'none')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the Kibana key comes from the environment, else the env file', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'kibana-')), '.env')
  assert.equal(kibanaKey(file, {}), '')
  writeFileSync(file, 'KIBANA_API_KEY=from-file\n')
  assert.equal(kibanaKey(file, {}), 'from-file')
  assert.equal(kibanaKey(file, { KIBANA_API_KEY: 'from-env' }), 'from-env')
})

test('the login is in ~/.config/dominus wherever the code runs, so a worktree needs nothing copied', () => {
  assert.equal(envFile({ HOME: '/home/me' }), '/home/me/.config/dominus/.env')
  assert.equal(envFile({ HOME: '/home/me', XDG_CONFIG_HOME: '/cfg' }), '/cfg/dominus/.env')
  assert.equal(envFile({ HOME: '/home/me', DOMINUS_ENV_FILE: '/x/.env' }), '/x/.env', 'DOMINUS_ENV_FILE still wins')
})

test('a missing .env is an empty login, not an error', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'env-none-')), '.env')
  assert.deepEqual(readEnv({ file, environ: {}, keyring: null }), {})
  assert.equal(jiraLogin({ file, environ: {}, keyring: null }).isTokenSet, false)
})

test('saving through a link writes the file it points to and keeps the link', () => {
  const dir = mkdtempSync(join(tmpdir(), 'env-link-'))
  const file = join(dir, 'real.env')
  const link = join(dir, '.env')
  writeFileSync(file, 'KIBANA_API_KEY=k\n')
  symlinkSync(file, link)
  writeEnv({ JIRA_SITE: SITE_URL }, link, join(dir, 'none'), null)
  assert.ok(lstatSync(link).isSymbolicLink())
  assert.equal(readFileSync(file, 'utf8'), 'KIBANA_API_KEY=k\nJIRA_SITE=https://acme.atlassian.net\n')
})

test('a .env that cannot be read is left as it is, and says so', { skip: process.getuid?.() === 0 && 'root reads every file' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'env-unread-'))
  const file = join(dir, '.env')
  try {
    writeFileSync(file, 'OTHER_LOGIN=keep\n')
    chmodSync(file, 0o200)
    assert.throws(() => writeEnv({ JIRA_SITE: SITE_URL }, file, join(dir, 'none'), null), /Couldn’t read .*nothing was saved/)
    chmodSync(file, 0o600)
    assert.equal(readFileSync(file, 'utf8'), 'OTHER_LOGIN=keep\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
