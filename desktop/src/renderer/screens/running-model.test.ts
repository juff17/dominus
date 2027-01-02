import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type RunWork, type Running, agentKey, agentOfKey, firstOf, keyNow, runningOf, worksOf } from './running-model.ts'
import type { PrFamily } from '../api.ts'
import { APP_PROJECT, pullUrl } from '../../../../tests/fixtures/names.ts'

const row = (key: string, agentId: string, o: Partial<Running> = {}): Running => ({ key, agentId, kind: 'pr', group: 'watching', state: 'watching', title: key, target: key, url: 'https://github.com/jd/app/pull/9/', forge: 'gh', startedAt: 1, lastEvent: null, ended: null, waits: [], ...o })
const family: PrFamily = {
  key: pullUrl(9, APP_PROJECT),
  url: pullUrl(9, APP_PROJECT),
  forge: 'gh',
  repo: APP_PROJECT,
  ref: '#9',
  title: 'Fix it',
  state: 'open',
  ticket: '',
  agents: [
    { id: 'w', title: 'w', role: 'worker', part: 'author', isLive: true },
    { id: 'm', title: 'm', role: 'monitor', part: 'watcher', isLive: true },
  ],
}
const kids = (w: RunWork) => w.kids.map(k => k.id)

test('the monitors of one PR make one group with its other agents; anything else stands alone', () => {
  const works = worksOf([row('m:1', 'm'), row('logs', 'l', { kind: 'logs', url: undefined }), row('m:2', 'm')], [family], [])
  assert.deepEqual(works.map(w => [w.id, kids(w)]), [[family.key, [agentKey('w'), 'm:1', 'm:2']], ['logs', []]])
})

test('a proposal left by the author’s session takes the author’s row, and one from an unknown session gets its own', () => {
  const [work] = worksOf([row('left:w', 'w', { standIn: 'left', group: 'needs' }), row('gone:x', '', { standIn: 'gone' })], [family], [])
  assert.deepEqual(kids(work), ['left:w', agentKey('m'), 'gone:x'])
})

test('a PR needs you when its monitor does or any of its agents does', () => {
  const group = (rows: Running[], lane: 'needs' | 'done') => worksOf(rows, [family], [{ id: 'w', lane }])[0].group
  assert.equal(group([row('m:1', 'm')], 'done'), 'watching')
  assert.equal(group([row('m:1', 'm')], 'needs'), 'needs')
  assert.equal(group([row('m:1', 'm', { group: 'needs' })], 'done'), 'needs')
})

test('an ended monitor leaves the list, unless an approval of its own still waits', () => {
  const ended = (key: string, waits: string[] = []) => row(key, 'm', { group: 'ended', state: 'ended', waits })
  const shown = runningOf([row('m:1', 'm'), ended('m:2'), ended('m:3', ['p1'])])
  assert.deepEqual(shown.map(r => [r.key, r.group]), [['m:1', 'watching'], ['m:3', 'needs']])
  assert.deepEqual(worksOf(runningOf([ended('m:2')]), [family], []), [])
  assert.deepEqual(kids(worksOf(runningOf([ended('m:2'), row('m:1', 'm')]), [family], [])[0]), [agentKey('w'), 'm:1'])
})

test('the first pick is the monitor that needs you, else the first one', () => {
  assert.equal(firstOf([]), undefined)
  const other = { ...family, key: pullUrl(8, APP_PROJECT), agents: [] }
  const works = worksOf([row('a', 'a', { url: other.key }), row('m:1', 'm'), row('m:2', 'm', { group: 'needs' })], [family, other], [])
  assert.equal(firstOf(works), 'm:2')
  assert.equal(firstOf(worksOf([row('logs', 'l', { kind: 'logs' })], [], [])), 'logs')
})

test('an agent’s key is told from a monitor’s', () => {
  assert.equal(agentOfKey(agentKey('s-1')), 's-1')
  assert.equal(agentOfKey('s-1:t1'), null)
  assert.equal(agentOfKey(undefined), null)
})

test('an agent picked in the list is the one picked after its /clear, and other rows keep their key', () => {
  const agents = [{ id: 'b', formerIds: ['a'] }, { id: 'c' }]
  assert.deepEqual([agentKey('a'), agentKey('c'), agentKey('gone'), 'run:1', undefined].map(key => keyNow(key, agents)), [agentKey('b'), agentKey('c'), agentKey('gone'), 'run:1', undefined])
})
