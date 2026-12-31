import assert from 'node:assert/strict'
import { test } from 'node:test'

import { saidOn } from './transcript.ts'

const line = (type: string, content: unknown, more: object = {}) => saidOn(JSON.stringify({ type, message: { role: type, content }, ...more }), '/t.jsonl')
const text = { type: 'text', text: 'It retries twice' }
const tool = { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }

test('what is said is what the user typed and the agent answered, without tools and their output', () => {
  assert.deepEqual(line('user', 'Retry the login'), ['Retry the login'])
  assert.deepEqual(line('user', '<command-message>work</command-message>\n<command-name>/dominus:work</command-name>\n<command-args>Retry the refunds twice</command-args>'), ['/dominus:work Retry the refunds twice'])
  assert.deepEqual(line('user', '<system-reminder>Hidden</system-reminder>'), [])
  assert.deepEqual(line('user', [text]), ['It retries twice'])
  assert.deepEqual(line('user', 'It has "toolUseResult": and ,"toolUseResult": in it'), ['It has "toolUseResult": and ,"toolUseResult": in it'])
  assert.deepEqual(line('assistant', [text, tool]), ['It retries twice'])
  assert.deepEqual(line('assistant', [tool]), [])
  assert.deepEqual(line('user', [{ type: 'tool_result', content: [text] }], { toolUseResult: 'x' }), [])
  assert.deepEqual(line('user', 'Hidden', { isMeta: true }), [])
  assert.deepEqual(line('system', 'Hidden'), [])
  assert.deepEqual(saidOn('{"type":"user", broken', '/t.jsonl'), [])
})
