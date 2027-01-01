import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { logger } from '../core/log.ts'
import { formerSessions } from './former.ts'

const root = mkdtempSync(join(tmpdir(), 'former-'))
after(() => rmSync(root, { recursive: true, force: true }))
const byAgent = (name: string) => formerSessions(join(root, name), logger('watch'))
const open = (name: string) => {
  const look = byAgent(name)
  return (...asked: Parameters<typeof look>): string[] => [...look(...asked).values()].flat()
}
const saved = (name: string) => Object.keys(JSON.parse(readFileSync(join(root, name), 'utf8')).agents)

test('an agent’s earlier sessions are its own while it runs, and are forgotten a minute after it is gone', () => {
  const look = open('gone.json')
  assert.deepEqual(look([{ key: 'job-1', id: 'a' }, { key: '42:7', id: 'x' }], 0, true), [])
  assert.deepEqual(look([{ key: 'job-1', id: 'b' }, { key: '42:7', id: 'x' }], 1000, true), ['a'])
  assert.deepEqual(look([{ key: 'job-1', id: 'c' }], 2000, true), ['a', 'b'])
  assert.deepEqual(look([], 3000, true), [], 'not one that is missing')
  assert.deepEqual(look([{ key: 'job-1', id: 'c' }], 50_000, true), ['a', 'b'], 'it was missing for a moment')
  assert.deepEqual(saved('gone.json'), ['job-1', '42:7'])
  look([{ key: 'job-1', id: 'c' }], 62_000, true)
  assert.deepEqual(saved('gone.json'), ['job-1'])
})

test('a new dominusd takes a /clear it missed, and forgets no agent before the jobs are listed', () => {
  open('restart.json')([{ key: 'job-1', id: 'a' }, { key: 'job-2', id: 'x' }], 0, true)
  const look = open('restart.json')
  assert.deepEqual(look([{ key: 'job-1', id: 'b' }], 0, false), ['a'])
  look([{ key: 'job-1', id: 'b' }], 120_000, false)
  assert.deepEqual(saved('restart.json'), ['job-1', 'job-2'])
  assert.deepEqual(look([{ key: 'job-1', id: 'b' }, { key: 'job-2', id: 'y' }], 121_000, true), ['a', 'x'])
})

test('two sessions of one job for a moment are no change, going back is, and only the newest 50 are kept', () => {
  const look = open('many.json')
  look([{ key: 'job-1', id: 'a' }], 0, true)
  assert.deepEqual(look([{ key: 'job-1', id: 'b' }, { key: 'job-1', id: 'a' }], 0, true), [])
  assert.deepEqual(look([{ key: 'job-1', id: 'b' }], 0, true), ['a'])
  assert.deepEqual(look([{ key: 'job-1', id: 'a' }], 0, true), ['b'])
  for (let i = 0; i < 60; i++) look([{ key: 'job-1', id: `s${i}` }], 0, true)
  const former = look([{ key: 'job-1', id: 's59' }], 0, true)
  assert.deepEqual([former.length, former.at(-1)], [50, 's58'])
})

test('an id belongs to one agent: the one it was reopened as, also once that one starts over, and never to two', () => {
  const look = byAgent('owners.json')
  const [first, again] = [{ key: 'job-1', id: 'b' }, { key: 'job-2', id: 'a' }]
  look([{ key: 'job-1', id: 'a' }], 0, true)
  assert.deepEqual([...look([first], 0, true)], [['job-1', ['a']]])
  assert.deepEqual([...look([first, again], 0, true)], [['job-1', []], ['job-2', []]], 'reopened from Past')
  assert.deepEqual([...look([first, { key: 'job-2', id: 'c' }], 0, true)], [['job-1', []], ['job-2', ['a']]])
  assert.deepEqual([...byAgent('owners.json')([first], 0, true)], [['job-1', []]], 'not given back once that one is gone')
  look([{ key: 'job-3', id: 'x' }, { key: '42:7', id: 'x' }], 0, true)
  const both = look([{ key: 'job-3', id: 'y' }, { key: '42:7', id: 'z' }], 0, true)
  assert.deepEqual([...both].filter(([, ids]) => ids.includes('x')).length, 1, 'one session open in two places')
})
