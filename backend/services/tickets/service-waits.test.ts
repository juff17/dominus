import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import type { Rule } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import { aRule, rulesWith } from '../../settings/rule-fixtures.test.ts'
import { startModel as start } from './board.ts'
import { readCache, readLinks } from './files.ts'
import { BOARD, ENV, SETTINGS, type Spawned, fakeWorld, prefsAt, setup } from './fixtures.test.ts'
import { ticketsService } from './service.ts'
import type { World } from './ticket-world.ts'

process.env.AGENT_HUB_PROMPTS = '/nonexistent/prompts'

const prefs = prefsAt('/work')
const column = (id: string, act: string): Rule => aRule('jira', 'column', id, act, { board: '42' })
const withRules = (w: World, ...extra: Rule[]): void => void (w.settings = () => ({ ...SETTINGS, automations: rulesWith({}, extra) }))
const claudes = (spawned: Spawned[]): number => spawned.filter(x => x.cmd === 'claude').length
const turn = () => new Promise(r => setImmediate(r))

function world(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return fakeWorld(dir)
}
const withBoard = () => Object.assign(start(setup, prefs), { board: structuredClone(BOARD) })

async function loginSavedMidRead(t: { after(fn: () => void): void }, isAnswered: boolean) {
  const { w } = world(t)
  const other = 'other@acme.test'
  let env: Record<string, string> = ENV
  let release: () => void = () => {}
  const reads: string[] = []
  const tracker: World['tracker'] = c => ({
    ...w.tracker(c),
    me: async () => ({ ok: true, value: { id: c.email, name: c.email } }),
    board: async () => {
      reads.push(c.email)
      if (c.email === other) return { ok: true, value: { ...structuredClone(BOARD), name: 'Theirs' } }
      await new Promise<void>(r => void (release = r))
      return isAnswered ? { ok: true, value: structuredClone(BOARD) } : { ok: false, why: 'auth', err: 'HTTP 401' }
    },
  })
  const s = start(setup, prefs)
  const fx = ticketsService(s, { ...w, env: () => env, tracker })
  const first = fx.refresh()
  await turn()
  env = { ...ENV, JIRA_EMAIL: other, JIRA_API_TOKEN: 'another' }
  const checked = fx.check()
  await turn()
  release()
  await first
  assert.equal((await checked).isOk, true)
  assert.deepEqual(reads, [ENV.JIRA_EMAIL, other])
  assert.deepEqual([s.me?.id, s.board?.name, s.setup.check.state, s.fetch.state], [other, 'Theirs', 'ok', 'idle'])
  assert.equal(readCache(w.cacheFile)?.me?.id, other)
}

test('a login saved while the board is read has the board read again with it', t => loginSavedMidRead(t, true))
test('a login saved while the old one is refused has the board read with it, and the check stays passed', t => loginSavedMidRead(t, false))

test('finding the cloud id during the first read does not read the board twice', async t => {
  const { w } = world(t)
  let cloudId = ''
  let reads = 0
  const fx = ticketsService(start(setup, prefs), {
    ...w,
    settings: () => ({ ...SETTINGS, 'jira.cloudId': cloudId }) as Settings,
    tracker: c => ({ ...w.tracker(c), board: async () => ((cloudId = 'found'), reads++, { ok: true, value: structuredClone(BOARD) }) }),
  })
  await fx.refresh()
  assert.equal(reads, 1)
})

test('a start a rule makes is work Dominus waits for before it stops', async t => {
  const { w, spawned } = world(t)
  withRules(w, column('2', 'review'))
  const acts: { name: string; fields: Record<string, unknown>; done: Promise<unknown> }[] = []
  const s = withBoard()
  const fx = ticketsService(s, {
    ...w,
    act: (name, fields, run) => {
      const done = run()
      acts.push({ name, fields, done })
      return done
    },
  })
  assert.ok((await fx.move('ENG-1', '2')).isOk)
  assert.deepEqual(acts.map(a => [a.name, a.fields]), [['start rule agent', { id: 'ENG-1', role: 'review', column: '2' }]])
  await acts[0]?.done
  assert.deepEqual([claudes(spawned), s.links['ENG-1']?.review?.name], [1, 'ENG-1: ENG-1 title'])
})

async function movedBeforeKnown(t: { after(fn: () => void): void }, columns: readonly string[], listed: readonly Agent[], isMovedAfter = false) {
  const { w, spawned } = world(t)
  withRules(w, column('1', 'work'), column('2', 'review'))
  let isListed = false
  const later: (() => void)[] = []
  const s = withBoard()
  s.links['ENG-1'] = { review: { name: 'old-review', at: 1 } }
  const fx = ticketsService(s, { ...w, isListed: () => isListed, agents: () => (isListed ? [...listed] : []), later: (fn, ms) => void (ms === 1000 && later.push(fn)) })
  const wait = async () => {
    for (const fn of later.splice(0)) fn()
    await turn()
  }
  await columns.reduce<Promise<unknown>>((was, to) => was.then(() => fx.move('ENG-1', to)), Promise.resolve())
  await wait()
  assert.equal(claudes(spawned), 0)
  isListed = true
  if (isMovedAfter) await fx.move('ENG-1', '3')
  await wait()
  await fx.settled()
  await wait()
  assert.equal(later.length, 0)
  return { starts: claudes(spawned), links: s.links['ENG-1'] }
}

test('a card moved before every agent is known fires its last column’s rules once they are, and only once', async t => {
  const { starts, links } = await movedBeforeKnown(t, ['1', '2'], [])
  assert.deepEqual([starts, links?.review?.at, links?.work], [1, 1_000_000, undefined])
})

test('a rule that waited starts nothing when the role has a stopped agent, or the card moved on', async t => {
  const stopped = { id: 'a1', kind: 'bg', title: 'old-review', state: 'idle', stopped: true } as Agent
  assert.equal((await movedBeforeKnown(t, ['2'], [stopped])).starts, 0)
  assert.equal((await movedBeforeKnown(t, ['2', '3'], [])).starts, 0)
  assert.equal((await movedBeforeKnown(t, ['2'], [], true)).starts, 0)
})

function slowStart(t: { after(fn: () => void): void }, act: 'work' | 'review') {
  const { w, spawned } = world(t)
  let rules = [column('1', act)]
  const found = Promise.withResolvers<void>()
  const jira: string[] = []
  const tr = w.tracker({} as never)
  let status = ''
  const s = withBoard()
  const statusOf = (id: string) => s.board?.columns.find(c => c.id === id)?.statusIds[0] ?? ''
  const fx = ticketsService(s, {
    ...w,
    settings: () => ({ ...SETTINGS, 'tickets.findRepo': true, automations: rulesWith({}, rules) }) as Settings,
    tracker: () => ({
      ...tr,
      details: async () => (await found.promise, { ok: false, why: 'failed', err: 'no answer' }),
      standing: async () => ({ ok: true, value: { statusId: status } }),
      move: async (_key, ids) => ((status = ids[0] ?? ''), jira.push(`move ${ids[0]}`), { ok: true, value: { status: 'x' } }),
      assign: async () => (jira.push('assign'), { ok: true, value: null }),
    }),
  })
  const end = async () => {
    found.resolve()
    await fx.settled()
    return { starts: claudes(spawned), jira, failed: s.failed }
  }
  return { fx, s, end, turnOff: () => void (rules = []), setColumn: (key: string, id: string) => void ([...(s.board?.unassigned ?? [])].filter(x => x.key === key).forEach(x => (x.column = id))), statusOf }
}

test('a card dragged back while its rule’s start looks for the repo starts nothing and stays where it is', async t => {
  for (const act of ['work', 'review'] as const) {
    const { fx, s, end } = slowStart(t, act)
    for (const to of ['1', '0']) assert.ok((await fx.move('ENG-1', to)).isOk)
    assert.deepEqual(await end(), { starts: 0, jira: ['move 3', 'move 1'], failed: {} }, act)
    assert.equal(s.board?.unassigned.find(x => x.key === 'ENG-1')?.column, '0')
  }
})

test('a rule turned off while its start looks for the repo starts nothing', async t => {
  const { fx, end, turnOff } = slowStart(t, 'work')
  await fx.move('ENG-1', '1')
  turnOff()
  assert.deepEqual(await end(), { starts: 0, jira: ['move 3'], failed: {} })
})

test('a board read that is behind on the card’s move doesn’t stop its rule’s start', async t => {
  const { fx, end, setColumn } = slowStart(t, 'work')
  await fx.move('ENG-1', '1')
  await turn()
  setColumn('ENG-1', '0')
  assert.equal((await end()).starts, 1)
})

test('a rule that waits for the agent list ends when Dominus stops, and says what it didn’t start', async t => {
  const { w, spawned } = world(t)
  withRules(w, column('1', 'work'))
  const later: (() => void)[] = []
  const notes: string[] = []
  let isStopping = false
  const s = withBoard()
  const fx = ticketsService(s, { ...w, isListed: () => false, isStopping: () => isStopping, note: (title: string, message: string) => void notes.push(`${title}: ${message}`), later: (fn: () => void, ms: number) => void (ms === 1000 && later.push(fn)) } as World)
  const passed = async () => {
    for (const fn of later.splice(0)) fn()
    await turn()
  }
  await fx.move('ENG-1', '1')
  await passed()
  assert.equal(fx.busy(), true)
  isStopping = true
  await passed()
  assert.equal(fx.busy(), false)
  assert.deepEqual([later.length, claudes(spawned), notes.length], [0, 0, 1])
  assert.match(notes[0] ?? '', /^ENG-1: .*worker/)
})

test('a move that fails or gets no answer has the ticket read again, and one Jira has no time for doesn’t', async t => {
  const { w } = world(t)
  const tr = w.tracker({} as never)
  const asked: string[][] = []
  let why: 'failed' | 'limited' = 'failed'
  const elsewhere = structuredClone(BOARD)
  for (const x of elsewhere.unassigned) if (x.key === 'ENG-1') x.column = '3'
  const s = withBoard()
  const fx = ticketsService(s, { ...w, tracker: () => ({ ...tr, move: async () => ({ ok: false, why, err: 'timed out after 10 s' }), board: async o => (asked.push([...(o?.reconcile ?? [])]), { ok: true, value: structuredClone(elsewhere) }) }) })
  assert.equal((await fx.move('ENG-1', '1')).isOk, false)
  await turn()
  assert.deepEqual([asked, s.board?.unassigned.find(x => x.key === 'ENG-1')?.column], [[['ENG-1']], '3'])
  why = 'limited'
  await fx.move('ENG-1', '1')
  await turn()
  assert.equal(asked.length, 1)
})

test('a link past 30 days is kept while the agents are not all known', t => {
  const { w } = world(t)
  const now = 90 * 24 * 3600_000
  let isListed = false
  const s = start(setup, prefs)
  const fx = ticketsService(s, { ...w, now: () => now, isListed: () => isListed })
  const links = { 'ENG-1': { work: { name: 'stopped', at: 1, jobId: 'job-1' } } }
  fx.setLinks(links)
  assert.deepEqual(readLinks(w.linksFile), links)
  isListed = true
  fx.setLinks(links)
  assert.deepEqual(readLinks(w.linksFile), {})
})

test('with the clock set back an hour, a rate limit from Jira ends after the time Jira gave', async t => {
  const { w } = world(t)
  const s = withBoard()
  let reads = 0
  let now = 10_000_000
  const tracker: World['tracker'] = c => ({ ...w.tracker(c), board: async () => (reads++ ? { ok: true, value: structuredClone(BOARD) } : { ok: false, why: 'limited', err: 'HTTP 429', retryAfter: 60 }) })
  const fx = ticketsService(s, { ...w, now: () => now, tracker })
  await fx.refresh()
  now -= 3_600_000
  await fx.refresh()
  assert.equal(reads, 1)
  now += 60_000
  await fx.refresh()
  assert.equal(reads, 2)
})

test('a rule starts its agent when the last one started just before the clock was set back and is gone', async t => {
  const { w, spawned } = world(t)
  withRules(w, column('2', 'review'))
  const s = withBoard()
  s.links['ENG-1'] = { review: { name: 'old-review', at: w.now() + 3_600_000 } }
  const fx = ticketsService(s, w)
  await fx.move('ENG-1', '2')
  await fx.settled()
  assert.equal(claudes(spawned), 1)
})
