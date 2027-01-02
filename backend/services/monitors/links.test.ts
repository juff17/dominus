import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Agent, Monitor } from '../../agents/classify.ts'
import { authorLine, authorOf, watchedUrls } from './links.ts'
import { APP_PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'

const URL = pullUrl(12, APP_PROJECT)

const agent = (id: string, o: Partial<Agent> = {}): Agent => ({ id, title: id, cwd: `/r/${id}`, branch: '', since: 1, prompt: '', monitors: [], state: 'idle', ...o }) as Agent

const babysit = (key: string, url: string, o: Partial<Monitor> = {}): Monitor =>
  ({ key, task: key, description: `babysit ${key}`, kind: 'pr-babysit', command: `dominus-watch-pr ${url}`, state: 'watching', busy: false, event: null, startedAt: 1, ended: null, history: [], ...o }) as Monitor

const prsBy = (by: Record<string, string[]>) => (a: Pick<Agent, 'id'>) => (by[a.id] ?? []).map(url => ({ url }))

test('the author is the session whose PRs hold the URL, never a watcher of it', () => {
  const writer = agent('writer', { since: 5 })
  const watcher = agent('watcher', { prompt: `/dominus:pr-babysit ${URL}` })
  const urls = prsBy({ writer: [URL], watcher: [URL] })
  assert.equal(authorOf(`${URL}/`, [watcher, writer], urls)?.id, 'writer')
  assert.equal(authorOf(pullUrl(13, APP_PROJECT), [watcher, writer], urls), null)
})

test('a PR no list has yet is by the session that opened it, unless that one is a watcher', () => {
  const agents = [agent('other'), agent('writer', { since: 5 }), agent('watcher', { prompt: `/dominus:pr-babysit ${URL}` })]
  assert.equal(authorOf(URL, agents, prsBy({}), 'writer')?.id, 'writer')
  assert.equal(authorOf(URL, agents, prsBy({}), 'watcher'), null)
})

test('a PR no list has yet is by the session that opened it, also when that one was cleared since', () => {
  assert.equal(authorOf(URL, [agent('other'), agent('cleared', { formerIds: ['writer'] })], prsBy({}), 'writer')?.id, 'cleared')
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

test('the prompt line names the author and, when found, its transcript', () => {
  assert.equal(authorLine({ id: 's1', title: 'Fix login' }, '/h/.claude/projects/-r-app/s1.jsonl'), 'Opened by: session "Fix login" (s1), transcript /h/.claude/projects/-r-app/s1.jsonl.')
  assert.equal(authorLine({ id: 's1', title: 'Fix login' }, null), 'Opened by: session "Fix login" (s1).')
})
