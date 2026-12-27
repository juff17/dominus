import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PrFamily } from '../../../../backend/services/monitors/families.ts'
import type { Agent, AgentPr, Monitor } from '../api.ts'
import { type Tree, factsOf, memberLabel, memberState, placeWaits, rowKey, treeOf, troubleOf, watchOf } from './family-model.ts'
import { APP_PROJECT } from '../../../../tests/fixtures/names.ts'

type One = PrFamily['agents'][number]
const on = (id: string, part: One['part'], isLive = true): One => ({ id, title: id, role: null, part, isLive })
const family = (n: number, ticket: string, agents: One[]): PrFamily => ({ key: `u${n}`, url: `u${n}`, forge: 'gh', repo: APP_PROJECT, ref: `#${n}`, title: '', state: 'open', ticket, agents })
const agent = (id: string, tickets: string[] = []) => ({ id, title: id, tickets })
const none = { tickets: [], prs: [] }

const drawn = (t: Tree) => [
  ...t.tickets.map(x => [x.key, x.agents.map(a => a.id), x.prs.map(p => [p.family.ref, p.agents.map(a => a.id)])]),
  ...t.prs.map(p => [p.family.ref, p.agents.map(a => a.id)]),
]

test('every session of a PR sees the same tree, whichever one is open', () => {
  const f = family(9, 'AB-1', [on('w', 'author'), on('r', 'reviewer'), on('m', 'watcher')])
  const want = [['AB-1', [], [['#9', ['w', 'r', 'm']]]]]
  const agents = [agent('w', ['AB-1']), agent('r'), agent('m')]
  for (const id of ['w', 'r', 'm']) assert.deepEqual(drawn(treeOf(id, { tickets: id === 'w' ? ['AB-1'] : [], prs: [] }, [f], agents)), want)
})

test('a worker that opened two PRs for one ticket sits beside them', () => {
  const fs = [family(9, 'AB-1', [on('w', 'author'), on('m9', 'watcher')]), family(10, 'AB-1', [on('w', 'author'), on('m10', 'watcher')])]
  const want = [['AB-1', ['w'], [['#9', ['m9']], ['#10', ['m10']]]]]
  assert.deepEqual(drawn(treeOf('w', { tickets: ['AB-1'], prs: [] }, fs, [agent('w', ['AB-1'])])), want)
  assert.deepEqual(drawn(treeOf('m9', none, fs, [agent('w', ['AB-1'])]))[0][0], 'AB-1')
})

test('an agent with PRs for two tickets stays under each, and its monitor shows only its own ticket', () => {
  const fs = [family(9, 'AB-1', [on('w', 'author'), on('m', 'watcher')]), family(10, 'AB-2', [on('w', 'author')])]
  assert.deepEqual(drawn(treeOf('w', { tickets: ['AB-1', 'AB-2'], prs: [] }, fs, [])), [['AB-1', [], [['#9', ['w', 'm']]]], ['AB-2', [], [['#10', ['w']]]]])
  assert.deepEqual(drawn(treeOf('m', none, fs, [])), [['AB-1', [], [['#9', ['w', 'm']]]]])
})

test('before a PR, the ticket holds its agents; with neither there is no tree', () => {
  assert.deepEqual(drawn(treeOf('w', { tickets: ['AB-1'], prs: [] }, [], [agent('w', ['AB-1']), agent('t', ['AB-1']), agent('x')])), [['AB-1', ['w', 't'], []]])
  assert.deepEqual(drawn(treeOf('x', none, [], [agent('x')])), [])
})

test('a past session keeps its own PR when no listed agent is on it', () => {
  const pr = { forge: 'gh', host: 'github.com', repo: APP_PROJECT, number: 4, url: 'U4/', title: 't', ref: '#4' } as AgentPr
  assert.deepEqual(drawn(treeOf('gone', { tickets: [], prs: [pr] }, [], [])), [['#4', []]])
  assert.deepEqual(drawn(treeOf('gone', { tickets: [], prs: [pr] }, [family(4, '', [on('gone', 'author', false)])], [])), [['#4', ['gone']]])
})

const ask = (id: string, agentId: string | null, url?: string) => ({ id, agentId, work: { mr: url ? { url } : null } })
const placed = (id: string, t: Tree, asks: ReturnType<typeof ask>[]) => {
  const { under, loose } = placeWaits(id, t, asks)
  return { under: Object.fromEntries([...under].map(([k, ps]) => [k, ps.map(p => p.id)])), loose: loose.map(p => p.id) }
}

test('a session’s approvals hang off its own row, and stand alone only when the tree has no row for it', () => {
  const asks = [ask('a', 'w'), ask('b', 'm'), ask('c', null)]
  const pr = { forge: 'gh', host: 'github.com', repo: APP_PROJECT, number: 4, url: 'U4', title: 't', ref: '#4' } as AgentPr
  assert.deepEqual(placed('w', treeOf('w', none, [], [agent('w')]), asks), { under: {}, loose: ['a'] })
  assert.deepEqual(placed('w', treeOf('w', { tickets: [], prs: [pr] }, [], [agent('w')]), asks), { under: {}, loose: ['a'] })
  assert.deepEqual(placed('w', treeOf('w', { tickets: ['TB-1'], prs: [] }, [], [agent('w', ['TB-1'])]), asks), { under: { [rowKey('TB-1', 'w')]: ['a'] }, loose: [] })
  for (const ticket of ['TB-1', '']) assert.deepEqual(placed('m', treeOf('m', none, [family(9, ticket, [on('w', 'author'), on('m', 'watcher')])], []), asks), { under: { [rowKey('u9', 'w')]: ['a'], [rowKey('u9', 'm')]: ['b'] }, loose: [] })
})

test('an approval of an agent on two PRs shows once, under the PR it is for, else under the first', () => {
  const t = treeOf('w', none, [family(1, '', [on('w', 'author')]), family(2, '', [on('w', 'author')])], [])
  assert.deepEqual(placed('w', t, [ask('a', 'w', 'U2/'), ask('b', 'w'), ask('c', 'w', 'u3')]), { under: { [rowKey('u2', 'w')]: ['a'], [rowKey('u1', 'w')]: ['b', 'c'] }, loose: [] })
})

test('a member is named by its role, else by its part in the PR', () => {
  assert.equal(memberLabel({ role: 'worker', part: 'author' }), 'Worker')
  assert.equal(memberLabel({ role: 'new', part: 'author' }), 'Author')
  assert.equal(memberLabel({ role: null, part: 'watcher' }), 'Monitor')
  assert.equal(memberLabel({ role: 'new', part: null }), 'General')
  assert.equal(memberLabel({ role: null, part: null }), 'Session')
})

const mon = (key: string, state: Monitor['state'], kind = 'pr-babysit'): Monitor => ({ key, state, kind, description: key, startedAt: 1 })
const seen = (o: Partial<Agent>) => ({ state: 'idle', isStopped: false, since: 5, stateSince: 5, monitors: [], ...o }) as Agent

test('what a member shows: proposals first, then what its session or monitor is doing', () => {
  const say = (part: One['part'], o: Partial<Agent> | null, waits = 0) => memberState({ part }, o ? seen(o) : undefined, waits, at => `${at}m`)
  assert.deepEqual(say('watcher', { monitors: [mon('a', 'watching')] }, 2), { look: 'needs', text: '2 to approve' })
  assert.deepEqual(say('watcher', { monitors: [mon('a', 'watching')] }), { look: 'watching', text: 'Watching' })
  assert.deepEqual(say('watcher', { monitors: [mon('a', 'action')] }), { look: 'needs', text: 'Needs you' })
  assert.deepEqual(say('watcher', { monitors: [mon('a', 'ended')], state: 'working' }), { look: 'working', text: 'Working' })
  assert.deepEqual(say('author', { monitors: [mon('a', 'watching')], state: 'done' }), { look: 'done', text: 'Done 5m' })
  assert.deepEqual(say('author', { state: 'needs' }), { look: 'needs', text: 'Needs you' })
  assert.deepEqual(say('author', { isStopped: true }), { look: 'stopped', text: 'Stopped' })
  assert.deepEqual(say('author', null), { look: 'ended', text: 'Ended' })
})

test('a watcher whose monitor on the PR has ended shows its session, not another monitor it runs', () => {
  const a = seen({ monitors: [mon('logs', 'watching', 'log-watcher')], state: 'working' })
  assert.equal(memberState({ part: 'watcher', isPast: true }, a, 0, String).text, 'Working')
  assert.equal(memberState({ part: 'watcher' }, a, 0, String).text, 'Watching')
})

test('a past session’s PR shows the state it was kept with', () => {
  const pr = { forge: 'gh', host: 'github.com', repo: APP_PROJECT, number: 4, url: 'U4', title: 't', ref: '#4', state: 'merged' } as AgentPr
  assert.equal(treeOf('gone', { tickets: [], prs: [pr] }, [], []).prs[0].family.state, 'merged')
})

test('the monitor a watcher is stopped by is its live PR one', () => {
  assert.equal(watchOf({ monitors: [mon('old', 'ended'), mon('other', 'watching', 'sleep'), mon('pr', 'watching')] })?.key, 'pr')
  assert.equal(watchOf({ monitors: [mon('old', 'ended')] }), undefined)
})

test('a PR’s facts, and the one that matters most', () => {
  const facts = (o: object) => factsOf({ pipeline: { state: 'running', done: 11, total: 14 }, reviews: { approvedBy: ['a'], required: 2 }, branch: { state: 'ok', behind: null }, ...o })
  const f = facts({})
  assert.deepEqual([f.checks.text, f.reviews.text, f.branch?.text], ['✻ running · 11 of 14', '1 of 2 approved', 'up to date'])
  assert.equal(troubleOf(f), null)
  assert.equal(troubleOf(facts({ reviews: { changes: true } }))?.text, 'changes asked')
  assert.equal(troubleOf(facts({ reviews: { changes: true }, branch: { state: 'conflict', behind: null } }))?.text, '⚠ conflicts')
  assert.deepEqual([facts({ pipeline: { state: 'none' } }).checks.text, facts({ branch: { state: 'unknown', behind: null } }).branch], ['no checks', null])
  assert.equal(troubleOf(null), null)
})
