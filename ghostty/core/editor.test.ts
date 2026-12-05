import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { editorCommand, envFromExample } from './editor.ts'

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

test('$VISUAL wins over $EDITOR, and either keeps its arguments', () => {
  assert.deepEqual(editorCommand('/f', { VISUAL: 'code --wait', EDITOR: 'vi' }), { editor: 'code --wait', cmd: 'sh', args: ['-c', 'code --wait "$1"', 'sh', '/f'] })
  assert.equal(editorCommand('/f', { EDITOR: 'emacsclient -t' }).editor, 'emacsclient -t')
})

test('with neither set, or both blank, it is nano', () => {
  assert.equal(editorCommand('/f', {}).editor, 'nano')
  assert.equal(editorCommand('/f', { VISUAL: ' ', EDITOR: '' }).editor, 'nano')
})

test('the file is an argument, never part of the command', () => {
  const { args } = editorCommand('/tmp/a "b"; rm -rf x', { EDITOR: 'vi' })
  assert.equal(args[1], 'vi "$1"')
  assert.equal(args[3], '/tmp/a "b"; rm -rf x')
})
