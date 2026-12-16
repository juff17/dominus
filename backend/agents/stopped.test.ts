import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { jobTitle, readHead } from './stopped.ts'

type Cleanup = { after: (fn: () => void) => void }

const user = (content: string, gitBranch = 'main') => ({ type: 'user', timestamp: '2026-12-16T10:00:00.000Z', gitBranch, message: { role: 'user', content } })
const ai = (aiTitle: string) => ({ type: 'ai-title', aiTitle })
const agent = (agentName: string) => ({ type: 'agent-name', agentName })
const custom = (customTitle: string) => ({ type: 'custom-title', customTitle })
const filler = (kb: number) => ({ type: 'attachment', text: 'x'.repeat(kb * 1024) })
const SLUG = 'fix-session-titles'

function head(t: Cleanup, entries: unknown[], raw = '') {
  const dir = mkdtempSync(join(tmpdir(), 'stopped-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 's.jsonl')
  writeFileSync(path, raw + entries.map(e => `${JSON.stringify(e)}\n`).join(''))
  return readHead(path)
}

const title = (h: ReturnType<typeof readHead>, name = '') => jobTitle({ name, nameSource: '' }, h, 'repo')

test('a title and prompt far into a transcript are found', t => {
  const h = head(t, [filler(400), user('go'), filler(400), ai('Fix session titles'), filler(400)])
  assert.deepEqual([title(h), h.prompt], ['Fix session titles', 'go'])
})

test('the slug Claude Code gives a job later never replaces its title', t => {
  const turn = [ai(SLUG), agent(SLUG)]
  const start = [user('go'), ai('Fix session titles')]
  assert.equal(title(head(t, [...start, ...turn]), SLUG), 'Fix session titles', 'a short transcript')
  assert.equal(title(head(t, [...start, filler(600), ...turn, filler(10), ...turn]), SLUG), 'Fix session titles', 'a long one')
  assert.equal(title(head(t, [...start, filler(600), ai(SLUG), filler(100), agent(SLUG), filler(20), ...turn]), SLUG), 'Fix session titles', 'a pair cut by where the end is read from')
})

test('a rename late in a long transcript wins', t => {
  assert.equal(title(head(t, [user('go'), ai('Fix session titles'), filler(600), custom('Titles')])), 'Titles')
})

test('a broken line is skipped, and the branch stays the one it started on', t => {
  const h = head(t, [user('go', 'first'), ai('Fix session titles'), user('more', 'second')], '{"type":"user",\n')
  assert.deepEqual([title(h), h.branch], ['Fix session titles', 'first'])
})
