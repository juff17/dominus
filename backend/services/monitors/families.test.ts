import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Agent, Monitor } from '../../agents/classify.ts'
import type { AgentPr } from '../../clients/forge/agent-prs.ts'
import { launch } from '../../agents/launch.ts'
import { promptLine } from '../../agents/text.ts'
import { load } from '../../settings/settings.ts'
import { type FamilySources, type KeptPr, prFamilies, reviewUrl } from './families.ts'
import { reviewSpec } from './review-agents.ts'
import { APP_PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'
import type { Opener } from '../../clients/forge/opened.ts'
import type { Pr } from '../../clients/forge/prs.ts'

const url = (n: number) => pullUrl(n, APP_PROJECT)
const pr = (n: number): AgentPr => ({ forge: 'gh', host: 'github.com', repo: APP_PROJECT, number: n, url: url(n), title: `PR ${n}`, ref: `#${n}` })
const agent = (id: string, o: Partial<Agent> = {}): Agent => ({ id, title: id, cwd: `/r/${id}`, branch: '', since: 1, prompt: '', monitors: [], state: 'idle', ...o }) as Agent
const monitor = (n: number, o: Partial<Monitor> = {}): Monitor =>
  ({ key: `k${n}`, task: 't', description: `PR #${n}`, kind: 'pr-babysit', command: `dominus-watch-pr ${url(n)}`, state: 'watching', busy: false, event: null, startedAt: 1, ended: null, history: [], ...o }) as Monitor

type World = { prs?: Record<string, number[]>; tickets?: Record<string, string[]>; openers?: Record<number, Opener[]>; open?: number[]; kept?: Record<string, KeptPr[]> }
const from = (w: World): FamilySources => ({
  prsOf: a => (w.prs?.[a.id] ?? []).map(pr),
  keptOf: id => w.kept?.[id] ?? [],
  ticketsOf: id => w.tickets?.[id] ?? [],
  openersOf: u => w.openers?.[Number(u.split('/').at(-1))] ?? [],
  prOf: u => (w.open ?? []).map(pr).find(p => p.url === u) ?? null,
})
const parts = (agents: Agent[], w: World) => prFamilies(agents, from(w)).map(f => [f.ref, f.agents.map(a => `${a.id}:${a.part}${a.isLive ? '' : ':ended'}`)])

test('a PR lists its author, its reviewer and its monitor, in that order', () => {
  const sitter = agent('sitter', { since: 1, prompt: `/dominus:pr-babysit ${url(9)}` })
  const reviewer = agent('reviewer', { since: 2, prompt: `/dominus:review ${url(9)} --feedback` })
  const writer = agent('writer', { since: 3 })
  assert.deepEqual(parts([sitter, reviewer, writer], { prs: { writer: [9] } }), [['#9', ['writer:author', 'reviewer:reviewer', 'sitter:watcher']]])
})

test('a reviewer on the PR’s own branch is its reviewer, and a monitor there is only its monitor', () => {
  const reviewer = agent('reviewer', { prompt: `/dominus:review ${url(9)}` })
  const sitter = agent('sitter', { prompt: `/dominus:pr-babysit ${url(9)}`, since: 2 })
  assert.deepEqual(parts([reviewer, sitter], { prs: { reviewer: [9], sitter: [9, 10] } }), [['#9', ['reviewer:reviewer', 'sitter:watcher']]])
})

test('a reviewer Dominus starts on a PR is its reviewer, from the first line its agent keeps', () => {
  for (const scope of ['both', 'review', 'test'] as const) {
    const { argv } = launch({ ...reviewSpec({ ...pr(9), head: 'fix', mine: true } as unknown as Pr, '/c', '/c/wt', 'abc123', load(), scope), coder: 'claude' })
    const reviewer = agent('reviewer', { prompt: promptLine(argv.at(-1)), role: 'reviewer' })
    assert.deepEqual(parts([reviewer], {}), [['#9', ['reviewer:reviewer']]], `${scope}: ${reviewer.prompt}`)
  }
})

test('an author that watches its own PR is listed once, as its author', () => {
  assert.deepEqual(parts([agent('self', { monitors: [monitor(9)] })], { prs: { self: [9] } }), [['#9', ['self:author']]])
})

test('an author that has ended stays, from the approval that opened the PR', () => {
  const sitter = agent('sitter', { prompt: `/dominus:pr-babysit ${url(9)}` })
  const opener: Opener = { session: 'gone', agent: 'Fix login', ticket: 'AB-1', title: 'Fix the login' }
  const [family] = prFamilies([sitter], from({ openers: { 9: [opener, opener] } }))
  assert.deepEqual(family.agents[0], { id: 'gone', title: 'Fix login', role: null, part: 'author', isLive: false })
  assert.equal(family.agents.length, 2)
  assert.deepEqual([family.ticket, family.title, family.state], ['AB-1', 'Fix the login', 'unknown'])
})

test('the live session that opened a merged PR is its author while a monitor still shows it', () => {
  const sitter = agent('sitter', { prompt: `/dominus:pr-babysit ${url(9)}` })
  const opener: Opener = { session: 'writer', agent: 'writer', ticket: '', title: '' }
  const openers = { 9: [opener, opener] }
  assert.deepEqual(parts([agent('writer'), sitter], { openers }), [['#9', ['writer:author', 'sitter:watcher']]])
  assert.deepEqual(parts([agent('writer')], { openers }), [])
})

test('the author of a PR is still live after a /clear', () => {
  const sitter = agent('sitter', { prompt: `/dominus:pr-babysit ${url(9)}` })
  const opener: Opener = { session: 'writer', agent: 'writer', ticket: '', title: '' }
  assert.deepEqual(parts([agent('cleared', { formerIds: ['writer'] }), sitter], { openers: { 9: [opener, opener] } }), [['#9', ['cleared:author', 'sitter:watcher']]])
})

test('the state is open while a list has the PR, else what its monitor last said', () => {
  const ended = (tag: string) => agent('s', { prompt: `/dominus:pr-babysit ${url(9)}`, monitors: [monitor(9, { state: 'ended', event: { line: '', tag, at: 1 } })] })
  const state = (a: Agent, open: number[] = []) => prFamilies([a], from({ open }))[0].state
  assert.equal(state(ended('merged'), [9]), 'open')
  assert.equal(state(ended('merged')), 'merged')
  assert.equal(state(ended('closed')), 'closed')
  assert.equal(state(ended('unwatched')), 'unknown')
  const after = { task: 't', startedAt: 1, ended: null, events: ['merged', 'after', 'stage'].map(tag => ({ line: '', tag, at: 1 })) }
  assert.equal(state(agent('s', { prompt: `/dominus:pr-babysit ${url(9)}`, monitors: [monitor(9, { event: { line: '', tag: 'stage', at: 1 }, history: [after] })] })), 'merged')
})

test('a PR kept for a session stays once it left every list, with the state and title it was kept with', () => {
  const kept = (part: KeptPr['part'], state: KeptPr['state']): KeptPr => ({ ...pr(9), part, state })
  const one = (a: Agent, k: KeptPr, open: number[] = []) => prFamilies([a], from({ kept: { [a.id]: [k] }, open }))[0]
  const merged = one(agent('w'), kept('author', 'merged'))
  assert.deepEqual([merged.ref, merged.title, merged.state, merged.agents[0].part, merged.agents[0].isPast], ['#9', 'PR 9', 'merged', 'author', undefined])
  assert.equal(one(agent('w'), kept('author', 'merged'), [9]).state, 'open', 'a list that has it is newer')
  assert.equal(one(agent('w'), kept('author', 'open')).state, 'unknown', 'no list has it, so it may have ended')
  assert.equal(one(agent('w'), kept('watcher', 'closed')).agents[0].isPast, true)
  assert.equal(one(agent('w', { monitors: [monitor(9)] }), kept('watcher', 'open')).agents[0].isPast, undefined, 'its monitor runs again')
})

test('a PR takes its author’s ticket only when there is one to take', () => {
  const ticket = (keys: string[]) => prFamilies([agent('w')], from({ prs: { w: [9] }, tickets: { w: keys } }))[0].ticket
  assert.equal(ticket(['AB-1']), 'AB-1')
  assert.equal(ticket(['AB-1', 'AB-2']), '')
  assert.equal(ticket([]), '')
})

test('a review names its PR only in its own command, and only a PR', () => {
  const said = (prompt: string, role?: Agent['role']) => reviewUrl({ prompt, role })
  assert.equal(said(`/dominus:review --fix ${url(9)}.`), url(9))
  assert.equal(said(`/dominus:check ${url(9)} --feedback`), url(9), 'a check reviews too')
  assert.equal(said(`/dominus:check ${url(9)} --test-only --feedback`), url(9), 'a reviewer that only tests is still the PR’s reviewer')
  assert.equal(said(`/dominus:review AB-9\nLink: ${url(9)}`), '')
  assert.equal(said('/dominus:review https://x.atlassian.net/browse/AB-9'), '')
  assert.equal(said(`look at ${url(9)}`), '')
})

test('a link with a mode names the PR only in a reviewer, whose skill its rules name', () => {
  const said = (prompt: string, role: Agent['role'] = 'reviewer') => reviewUrl({ prompt, role })
  assert.equal(said(`${url(9)} --review-only --feedback`), url(9))
  assert.equal(said(`${url(9)} --fix`), url(9))
  assert.equal(said('https://x.atlassian.net/browse/AB-9 --fix'), '', 'a ticket’s reviewer')
  assert.equal(said(`${url(9)} --feedback`, 'worker'), '')
  assert.equal(said(`${url(9)} --feedback`, 'new'), '')
  assert.equal(said(url(9)), '', 'a link you typed to it later')
  assert.equal(said(`look at ${url(9)} --fix`), '')
})
