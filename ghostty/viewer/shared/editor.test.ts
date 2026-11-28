import assert from 'node:assert/strict'
import { test } from 'node:test'

import { editorCommand } from './editor.ts'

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
