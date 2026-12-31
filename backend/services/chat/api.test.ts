import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CHAT_API } from './api.ts'

const beforeOf = (before?: string) => CHAT_API['GET /v1/agents/{agentId}/chat'].query.safeParse({ before }).data?.before ?? null
const isTaken = (before?: string) => CHAT_API['GET /v1/agents/{agentId}/chat'].query.safeParse({ before }).success

test('the chat pages back before a whole number, and refuses anything else rather than reading it as one', () => {
  assert.deepEqual([undefined, '0', '40', '1234567890'].map(b => [isTaken(b), beforeOf(b)]), [[true, null], [true, 0], [true, 40], [true, 1234567890]])
  assert.deepEqual(['', ' ', '0x10', '1e3', '-1', '1.5', 'x'].filter(isTaken), [])
})
