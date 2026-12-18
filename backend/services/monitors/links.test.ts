import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Agent, Monitor } from '../../agents/classify.ts'
import { authorLine, authorOf, openedByOf, watchedUrls, watchersOf } from './links.ts'

const URL = 'https://github.com/jl/app/pull/12'

const agent = (id: string, o: Partial<Agent> = {}): Agent => ({ id, title: id, cwd: `/r/${id}`, branch: '', since: 1, prompt: '', monitors: [], state: 'idle', ...o }) as Agent

const babysit = (key: string, url: string, o: Partial<Monitor> = {}): Monitor =>
  ({ key, task: key, description: `babysit ${key}`, kind: 'pr-babysit', command: `dominus-watch-pr ${url}`, state: 'watching', busy: false, event: null, startedAt: 1, ended: null, history: [], ...o }) as Monitor

const prsBy = (by: Record<string, string[]>) => (a: Pick<Agent, 'id'>) => (by[a.id] ?? []).map(url => ({ url }))

test('the author is the session whose PRs hold the URL, never a watcher of it', () => {
  const writer = agent('writer', { since: 5 })
  const watcher = agent('watcher', { prompt: `/dominus:pr-babysit ${URL}` })
  const urls = prsBy({ writer: [URL], watcher: [URL] })
  assert.equal(authorOf(`${URL}/`, [watcher, writer], urls)?.id, 'writer')
  assert.equal(authorOf('https://github.com/jl/app/pull/13', [watcher, writer], urls), null)
})

test('a live author comes before a stopped one, then the oldest', () => {
  const stopped = agent('stopped', { since: 1, stopped: true })
  const late = agent('late', { since: 9 })
  const early = agent('early', { since: 3 })
  const urls = prsBy({ stopped: [URL], late: [URL], early: [URL] })
  assert.equal(authorOf(URL, [stopped, late, early], urls)?.id, 'early')
  assert.equal(authorOf(URL, [stopped], urls)?.id, 'stopped')
})

test('a watcher is found from its armed monitor or, before that, its prompt', () => {
  assert.deepEqual([...watchedUrls(agent('w', { prompt: `/pr-babysit ${URL}.` }))], [URL])
  assert.deepEqual([...watchedUrls(agent('w', { monitors: [babysit('m', `${URL}/`)] }))], [URL])
  assert.deepEqual([...watchedUrls(agent('w'))], [])
})

test("a session lists the other sessions' monitors on its PRs", () => {
  const writer = agent('writer')
  const watcher = agent('watcher', { title: 'monitor app #12', monitors: [babysit('m1', URL), babysit('m2', 'https://github.com/jl/app/pull/99')] })
  const urls = prsBy({ writer: [URL] })
  assert.deepEqual(watchersOf(writer, [writer, watcher], urls), [{ key: 'm1', description: 'babysit m1', state: 'watching', agentId: 'watcher', agentTitle: 'monitor app #12' }])
  assert.deepEqual(watchersOf(watcher, [writer, watcher], urls), [])
})

test('its own monitors are not listed as watchers', () => {
  const self = agent('self', { monitors: [babysit('m', URL)] })
  assert.deepEqual(watchersOf(self, [self], prsBy({ self: [URL] })), [])
})

test('a watcher names the session that opened its PR; any other session names none', () => {
  const writer = agent('writer', { title: 'Fix login' })
  const watcher = agent('watcher', { prompt: `/dominus:pr-babysit ${URL}` })
  const urls = prsBy({ writer: [URL] })
  assert.deepEqual(openedByOf(watcher, [writer, watcher], urls), { id: 'writer', title: 'Fix login' })
  assert.equal(openedByOf(writer, [writer, watcher], urls), null)
  assert.equal(openedByOf(watcher, [watcher], urls), null)
})

test('the prompt line names the author and, when found, its transcript', () => {
  assert.equal(authorLine({ id: 's1', title: 'Fix login' }, '/h/.claude/projects/-r-app/s1.jsonl'), 'Opened by: session "Fix login" (s1), transcript /h/.claude/projects/-r-app/s1.jsonl.')
  assert.equal(authorLine({ id: 's1', title: 'Fix login' }, null), 'Opened by: session "Fix login" (s1).')
})
