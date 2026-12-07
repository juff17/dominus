import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { envFromExample } from './editor.ts'

test('a .env to fill in starts as the example beside it, kept to its owner; one there is left alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'env-'))
  const env = join(dir, '.env')
  assert.equal(envFromExample(env), '', 'no example: nothing made, nothing wrong')
  writeFileSync(join(dir, '.env.example'), 'JIRA_SITE=\n')
  assert.equal(envFromExample(env), '')
  assert.equal(readFileSync(env, 'utf8'), 'JIRA_SITE=\n')
  assert.equal(statSync(env).mode & 0o777, 0o600)
  writeFileSync(env, 'JIRA_SITE=x\n')
  envFromExample(env)
  assert.equal(readFileSync(env, 'utf8'), 'JIRA_SITE=x\n')
})
