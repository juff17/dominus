import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import { type Seen, ASK_AGAIN_MS, MOST_MONITORS, MOST_SESSIONS, NO_LINKS, type SessionLinks, keptPr, linksIn, mergedLinks, pastMonitors, sessionLinkStore, withApproved } from './session-links.ts'
import { APP_PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'

const root = mkdtempSync(join(tmpdir(), 'session-links-'))
after(() => rmSync(root, { recursive: true, force: true }))

const url = (n: number) => pullUrl(n, APP_PROJECT)
const monitor = (description: string, startedAt: number, link = '') => ({ description, kind: 'x', url: link, startedAt })
const host = (prs: number[], o: object = {}) => [{ forge: 'gh', host: 'github.com', ok: true, prs: prs.map(n => ({ url: url(n) })), ...o }] as unknown as HostResult[]

let files = 0
function open(answer: (path: string) => unknown = () => ({}), file = join(root, `${files++}.json`)) {
  const asked: string[] = []
  let at = 1
  const quiet = { debug: () => {}, info: () => {}, warn: () => {} }
  const store = sessionLinkStore({
    file,
    call: async (_forge, _host, path) => {
      asked.push(path)
      return answer(path)
    },
    log: quiet,
    now: () => at,
  })
  return { store, asked, file, wait: (ms: number) => void (at += ms) }
}
const added = (links: Partial<SessionLinks>, id = 's') => new Map([[id, links]])
const states = (s: SessionLinks | undefined) => s?.prs.map(p => p.state)

test('what a session was linked to is there again after dominusd starts anew', () => {
  const first = open()
  const links = { prs: keptPr(url(4), 'Fix', 'author', 'merged'), tickets: ['AB-1'], monitors: [monitor('api logs', 5)] }
  assert.equal(first.store.add(added(links)), true)
  assert.equal(first.store.add(added(links)), false, 'nothing new writes nothing')
  const { prs, tickets, monitors } = open(undefined, first.file).store.of('s') ?? NO_LINKS
  assert.deepEqual({ prs, tickets, monitors }, links)
})

test('a link is never dropped by a later look that lacks it', () => {
  const { store } = open()
  store.add(added({ prs: keptPr(url(4), 'Fix', 'author', 'open'), tickets: ['AB-1'] }))
  store.add(added({ prs: keptPr(url(5), '', 'watcher'), tickets: ['AB-2'] }))
  store.add(added({}))
  assert.deepEqual(store.of('s')?.prs.map(p => p.ref), ['#4', '#5'])
  assert.deepEqual(store.of('s')?.tickets, ['AB-1', 'AB-2'])
})

test('a snapshot gives each listed session its PRs, tickets and running monitors', () => {
  const run = (description: string, state: string, command: string) => ({ description, state, command, kind: command ? 'pr-babysit' : 'sleep', startedAt: 1 })
  const agents = [{ id: 's', prompt: '', tickets: ['AB-1'], monitors: [run('PR 4', 'watching', `dominus-watch-pr ${url(4)}`), run('old', 'ended', '')] }] as unknown as Agent[]
  const on = (id: string) => ({ id, title: id, role: null, part: 'author', isLive: id === 's' })
  const found = linksIn({ agents, families: [{ url: url(4), title: 'Fix', state: 'open', agents: [on('s'), on('gone')] }] } as unknown as Seen)
  assert.deepEqual([...found.keys()], ['s'])
  assert.deepEqual(found.get('s'), { prs: keptPr(url(4), 'Fix', 'author', 'open'), tickets: ['AB-1'], monitors: [{ description: 'PR 4', kind: 'pr-babysit', url: url(4), startedAt: 1 }] })
})

test('a PR that left the list is asked about once, and its answer is kept', async () => {
  const { store, asked, file } = open(() => ({ merged: true }))
  store.add(added({ prs: [...keptPr(url(4), '', 'author', 'open'), ...keptPr(url(5), '', 'author', 'open')] }))
  assert.equal(await store.settle(host([4, 5]), new Set()), false)
  assert.equal(await store.settle(host([5]), new Set()), true)
  assert.equal(await store.settle(host([5]), new Set()), false)
  assert.deepEqual(asked, ['repos/jd/app/pulls/4'])
  assert.deepEqual(states(open(undefined, file).store.of('s')), ['merged', 'open'])
})

test('the forge is asked only on a host that was just read, and about an unknown PR only while its session is listed', async () => {
  const { store, asked } = open(() => ({ state: 'closed' }))
  store.add(added({ prs: [...keptPr(url(4), '', 'author'), ...keptPr('https://evil.example/a/b/pull/1', '', 'author', 'open')] }))
  await store.settle(host([], { ok: false }), new Set(['s']))
  await store.settle(host([]), new Set())
  assert.deepEqual(asked, [])
  await store.settle(host([]), new Set(['s']))
  assert.deepEqual(asked, ['repos/jd/app/pulls/4'])
  assert.deepEqual(states(store.of('s')), ['closed', 'open'])
})

test('a PR the forge couldn’t tell about is asked about again later', async () => {
  let isDown = true
  const { store, asked, wait } = open(() => {
    if (isDown) throw new Error('down')
    return { merged: true }
  })
  store.add(added({ prs: keptPr(url(4), '', 'author', 'open') }))
  await store.settle(host([]), new Set())
  await store.settle(host([]), new Set())
  assert.deepEqual([asked.length, states(store.of('s'))], [1, ['open']])
  isDown = false
  wait(ASK_AGAIN_MS + 1)
  await store.settle(host([]), new Set())
  assert.deepEqual([asked.length, states(store.of('s'))], [2, ['merged']])
})

test('with the clock set back an hour, a PR still open is asked about again', async () => {
  const { store, asked, wait } = open(() => ({ state: 'open' }))
  store.add(added({ prs: keptPr(url(4), '', 'author', 'open') }))
  await store.settle(host([]), new Set(['s']))
  store.add(added({ prs: keptPr(url(4), '', 'author', 'open') }))
  wait(-3_600_000)
  await store.settle(host([]), new Set(['s']))
  wait(ASK_AGAIN_MS + 1)
  await store.settle(host([]), new Set(['s']))
  assert.equal(asked.length, 2)
})

test('only the newest monitors and sessions are kept', () => {
  const many = Array.from({ length: MOST_MONITORS + 2 }, (_, i) => monitor(`m${i}`, i))
  assert.deepEqual(mergedLinks(NO_LINKS, { monitors: many }).monitors.map(m => m.description), many.slice(2).map(m => m.description))
  const { store, wait, file } = open()
  store.add(added({ tickets: ['AB-1'] }, 'oldest'))
  wait(1)
  store.add(new Map(Array.from({ length: MOST_SESSIONS }, (_, i) => [`s${i}`, { tickets: ['AB-1'] }])))
  assert.equal(store.of('oldest'), undefined)
  assert.equal(Object.keys(JSON.parse(readFileSync(file, 'utf8')).sessions).length, MOST_SESSIONS)
})

test('a saved file with junk in it gives only what is a real link', () => {
  const file = join(root, 'junk.json')
  writeFileSync(file, JSON.stringify({ sessions: { s: { prs: [{ url: 'javascript:alert(1)' }, { url: url(4), part: 'x', state: 'y' }, 3], tickets: ['AB-1', 'nope', 4], monitors: 'x' }, t: null } }))
  const { prs, tickets, monitors } = open(undefined, file).store.of('s') ?? NO_LINKS
  assert.deepEqual({ prs, tickets, monitors }, { prs: keptPr(url(4), '', 'author'), tickets: ['AB-1'], monitors: [] })
})

test('approvals add the PRs they opened, and what was kept says more about the same PR', () => {
  const linked = [{ url: url(4), title: 'Fix', ticket: 'AB-1' }]
  assert.deepEqual(withApproved(NO_LINKS, linked), { prs: keptPr(url(4), 'Fix', 'author'), tickets: ['AB-1'], monitors: [] })
  assert.deepEqual(states(withApproved({ ...NO_LINKS, prs: keptPr(url(4), '', 'author', 'merged') }, linked)), ['merged'])
})

test('past monitors leave out those running now and those on a PR', () => {
  const kept = { ...NO_LINKS, monitors: [monitor('a', 1), monitor('b', 2), monitor('c', 3), monitor('pr', 4, url(4))] }
  const live = { monitors: [{ description: 'b', state: 'watching' }, { description: 'c', state: 'ended' }] } as unknown as Agent
  assert.deepEqual(pastMonitors(kept, live).map(m => m.description), ['c', 'a'])
})
