import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { envSet, envValueProblem, jiraLogin, parseEnv, readEnv, setEnvLines, writeEnv } from './env.ts'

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
    JIRA_SITE: 'https://acme.atlassian.net',
    JIRA_EMAIL: 'me@acme.test',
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
  const after = setEnvLines(before, { JIRA_SITE: 'https://acme.atlassian.net', JIRA_EMAIL: 'me@acme.test', JIRA_API_TOKEN: 'abc' })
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
    writeEnv({ JIRA_SITE: 'https://acme.atlassian.net', JIRA_API_TOKEN: 'tok' }, file, example)
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(readFileSync(file, 'utf8'), '# a comment\nJIRA_SITE=https://acme.atlassian.net\nJIRA_TOKEN_KIND=scoped\nJIRA_API_TOKEN=tok\n')
    chmodSync(file, 0o644)
    writeEnv({ JIRA_API_TOKEN: null }, file, example)
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.match(readFileSync(file, 'utf8'), /^JIRA_API_TOKEN=$/m)
    assert.throws(() => writeEnv({ OTHER: 'x' } as never, file, example), /isn't a Jira key/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the login view gives site, email and kind, only whether a token is set, and which keys the environment sets', () => {
  const read = () => 'JIRA_SITE=https://file.test\nJIRA_EMAIL=me@file.test\nJIRA_API_TOKEN=secret\nJIRA_TOKEN_KIND=classic'
  const v = jiraLogin({ file: '/x/.env', read, environ: { JIRA_EMAIL: 'me@env.test' } })
  assert.deepEqual(v, { file: '/x/.env', site: 'https://file.test', email: 'me@env.test', kind: 'classic', isTokenSet: true, fromEnv: ['JIRA_EMAIL'] })
  assert.ok(!JSON.stringify(v).includes('secret'))
})
