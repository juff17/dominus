import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { FetchLike } from './jira.ts'
import { saveLogin } from './login.ts'
import { ACCOUNT_EMAIL } from '../../../tests/fixtures/names.ts'

function jira(status: number, body: unknown) {
  const urls: string[] = []
  const fetch: FetchLike = async url => {
    urls.push(url)
    return { ok: status < 300, status, text: async () => JSON.stringify(body) }
  }
  return { fetch, urls }
}

function withDir(fn: (file: string) => Promise<void>) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jira-login-'))
    try {
      await fn(join(dir, '.env'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

test(
  'new values are checked with one read call to Jira before they are saved',
  withDir(async file => {
    const j = jira(200, { accountId: 'a-1', displayName: 'Jane Doe' })
    const r = await saveLogin({ JIRA_SITE: 'acme.test/', JIRA_EMAIL: ' me@acme.test ', JIRA_API_TOKEN: 'tok', JIRA_TOKEN_KIND: 'classic' }, { file, environ: {}, fetch: j.fetch, example: '/none' })
    assert.deepEqual(r, { ok: true, check: { ok: true, name: 'Jane Doe' } })
    assert.deepEqual(j.urls, ['https://acme.test/rest/api/3/myself'])
    assert.equal(readFileSync(file, 'utf8'), 'JIRA_SITE=https://acme.test\nJIRA_EMAIL=me@acme.test\nJIRA_API_TOKEN=tok\nJIRA_TOKEN_KIND=classic\n')
    assert.equal(statSync(file).mode & 0o777, 0o600)
  }),
)

test(
  "values Jira refuses are not saved, and Jira's reason comes back",
  withDir(async file => {
    writeFileSync(file, 'JIRA_SITE=https://acme.test\nJIRA_EMAIL=me@acme.test\nJIRA_API_TOKEN=old\nJIRA_TOKEN_KIND=classic\n')
    const r = await saveLogin({ JIRA_API_TOKEN: 'wrong' }, { file, environ: {}, fetch: jira(401, { errorMessages: ['Client must be authenticated'] }).fetch })
    assert.equal(r.ok, false)
    assert.equal(!r.ok && r.why, 'refused')
    assert.match(!r.ok ? r.err : '', /401.*Client must be authenticated/)
    assert.match(readFileSync(file, 'utf8'), /JIRA_API_TOKEN=old/)
  }),
)

test(
  'clearing the token saves without asking Jira',
  withDir(async file => {
    writeFileSync(file, 'JIRA_SITE=https://acme.test\nJIRA_EMAIL=me@acme.test\nJIRA_API_TOKEN=old\n')
    const j = jira(500, {})
    assert.deepEqual(await saveLogin({ JIRA_API_TOKEN: null }, { file, environ: {}, fetch: j.fetch }), { ok: true, check: null })
    assert.equal(j.urls.length, 0)
    assert.match(readFileSync(file, 'utf8'), /^JIRA_API_TOKEN=$/m)
  }),
)

test(
  'a key the environment sets is the one checked, since it wins over .env',
  withDir(async file => {
    const j = jira(200, { displayName: 'Env' })
    await saveLogin({ JIRA_SITE: 'https://file.test', JIRA_EMAIL: ACCOUNT_EMAIL, JIRA_API_TOKEN: 'tok', JIRA_TOKEN_KIND: 'classic' }, { file, environ: { JIRA_SITE: 'https://env.test' }, fetch: j.fetch })
    assert.deepEqual(j.urls, ['https://env.test/rest/api/3/myself'])
  }),
)

test(
  'a bad value is refused before anything is asked or saved',
  withDir(async file => {
    const saved = 'JIRA_SITE=https://acme.test\nJIRA_EMAIL=me@acme.test\nJIRA_API_TOKEN=old\nJIRA_TOKEN_KIND=classic\n'
    writeFileSync(file, saved)
    const j = jira(200, {})
    for (const bad of [{ JIRA_API_TOKEN: 'a\nb' }, {}]) {
      const r = await saveLogin(bad, { file, environ: {}, fetch: j.fetch })
      assert.equal(!r.ok && r.why, 'invalid')
    }
    assert.deepEqual([j.urls, readFileSync(file, 'utf8')], [[], saved])
  }),
)
