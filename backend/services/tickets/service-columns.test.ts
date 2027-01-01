import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseMeta } from '../../clients/jira/jira.ts'
import type { Board } from '../../clients/jira/tracker.ts'
import { type Rule, rulesOf } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import { aRule, rulesWith } from '../../settings/rule-fixtures.test.ts'
import { startModel } from './board.ts'
import { BOARD, ENV, SETTINGS, fakeWorld, prefsAt, setup, tk } from './fixtures.test.ts'
import { ticketsService } from './service.ts'

process.env.AGENT_HUB_PROMPTS = '/nonexistent/prompts'

const OTHER_SITE = 'https://other.atlassian.net'
const column = (name: string, ...ids: string[]) => ({ name, statuses: ids.map(id => ({ id })) })
const TODO = column('To Do', '1')
const DOING = column('In Progress', '3')
const REVIEW = column('In Review', '4')
const DONE = column('Done', '5')
const BLOCKED = column('Blocked', '9')
const byPlace = (which: string, act: string, board = '42'): Rule => aRule('jira', 'column', which, act, { board })

function boardWith(...columns: ReturnType<typeof column>[]): Board {
  const meta = parseMeta({ name: 'Payments', columnConfig: { columns } }, [])
  return { ...structuredClone(BOARD), columns: meta.columns, unassigned: [tk('ENG-1', meta.columns[0]?.id ?? ''), tk('ENG-2', meta.columns[0]?.id ?? '')], mine: [] }
}

function world(t: { after(fn: () => void): void }, rules: readonly Rule[], { cached = null as unknown, site = ENV.JIRA_SITE } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ticket-columns-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned } = fakeWorld(dir)
  const saved: Record<string, unknown> = { ...SETTINGS, automations: rulesWith({}, rules) }
  const now = { board: boardWith(TODO, DOING, REVIEW, DONE), site, isOnline: true, writes: 0 }
  if (cached) writeFileSync(w.cacheFile, JSON.stringify(cached))
  const io = {
    ...w,
    env: () => ({ ...ENV, JIRA_SITE: now.site }),
    settings: () => saved as unknown as Settings,
    setSetting: (key: string, value: string) => void (saved[key] = value),
    setRules: (next: readonly Rule[]) => {
      assert.deepEqual(rulesOf(next), next, 'rules the settings take')
      now.writes++
      saved.automations = next
    },
    tracker: () => ({ ...w.tracker({} as never), board: async () => (now.isOnline ? { ok: true as const, value: structuredClone(now.board) } : { ok: false as const, why: 'failed' as const, err: 'offline' }) }),
  }
  const open = () => {
    const m = startModel({ ...setup, board: String(saved['jira.board']) }, prefsAt('/work'))
    const fx = ticketsService(m, io)
    fx.load()
    const idOf = (name: string) => m.board?.columns.find(c => c.name === name)?.id ?? `no ${name}`
    const starts = async (key: string, name: string) => {
      const before = spawned.length
      assert.equal((await fx.move(key, idOf(name))).isOk, true)
      await fx.settled()
      return spawned.slice(before).filter(x => x.cmd === 'claude').length
    }
    return { m, fx, idOf, starts }
  }
  const columnRules = () => (saved.automations as Rule[]).filter(r => r.event === 'column')
  return { open, now, saved, columnRules, cacheFile: w.cacheFile }
}

const oldCache = (more: object = {}) => ({ boardId: '42', board: BOARD, fetchedAt: 5, me: null, mcp: null, cloudFor: ENV.JIRA_SITE, meFor: `${ENV.JIRA_SITE} ${ENV.JIRA_EMAIL}`, ...more })

test('a rule stays with its column when the board gets another one before it', async t => {
  const { open, now, saved } = world(t, [])
  const { fx, idOf, starts } = open()
  await fx.refresh()
  saved.automations = rulesWith({}, [byPlace(idOf('In Review'), 'review')])
  now.board = boardWith(TODO, DOING, BLOCKED, REVIEW, DONE)
  await fx.refresh()
  assert.equal(await starts('ENG-1', 'Blocked'), 0)
  assert.equal(await starts('ENG-2', 'In Review'), 1)
})

test('a rule stays with its column when a status is added to it or comes first in it', async t => {
  const { open, now, saved } = world(t, [])
  const { fx, idOf, starts } = open()
  await fx.refresh()
  saved.automations = rulesWith({}, [byPlace(idOf('In Review'), 'review')])
  now.board = boardWith(TODO, DOING, column('In Review', '9', '4'), DONE)
  await fx.refresh()
  assert.equal(await starts('ENG-1', 'In Review'), 1)
})

test('rules saved by a column’s place go over to the column itself once, also offline', async t => {
  const { open, now, columnRules } = world(t, [byPlace('2', 'review'), byPlace('1', 'work', '7')], { cached: oldCache() })
  now.isOnline = false
  const first = open()
  assert.deepEqual(first.m.board?.columns.map(c => c.name), ['To Do', 'In Progress', 'In Review', 'Done'])
  assert.deepEqual(first.m.board?.mine.map(x => x.column), [first.idOf('In Progress'), first.idOf('In Review')])
  const carried = columnRules()
  assert.deepEqual(carried.map(r => [r.board, r.which, r.act]), [['42', first.idOf('In Review'), 'review'], ['7', '1', 'work']])
  await first.fx.refresh()
  now.isOnline = true
  now.board = boardWith(TODO, BLOCKED, DOING, REVIEW, DONE)
  await first.fx.refresh()
  const again = open()
  assert.deepEqual([columnRules(), now.writes], [carried, 1])
  assert.equal(await again.starts('ENG-1', 'In Progress'), 0)
  assert.equal(await again.starts('ENG-2', 'In Review'), 1)
})

test('with no board kept from before, a rule by place stays as it is and starts nothing', async t => {
  const { open, columnRules, now } = world(t, [byPlace('2', 'review')])
  const { fx, starts } = open()
  await fx.refresh()
  assert.equal(await starts('ENG-1', 'In Review'), 0)
  open()
  assert.deepEqual([columnRules().map(r => r.which), now.writes], [['2'], 0])
})

test('a rule an older version saved after a rollback is taken over too, and stands for one it doubles', async t => {
  const { open, columnRules } = world(t, [byPlace('s4', 'review'), byPlace('2', 'review'), byPlace('1', 'work')], { cached: oldCache() })
  open()
  assert.deepEqual(columnRules().map(r => [r.which, r.act]), [['s4', 'review'], ['s3', 'work']])
})

test('another Jira site drops the board choice, also when the site was cleared in between, and asks for one', async t => {
  for (const steps of [[OTHER_SITE], ['', OTHER_SITE]]) {
    const { open, now, saved } = world(t, [])
    const { m, fx } = open()
    await fx.refresh()
    for (const site of steps) {
      now.site = site
      await fx.check()
    }
    assert.deepEqual([saved['jira.board'], saved['jira.boardName'], m.setup.board, m.board], ['', '', '', null], steps.join(' then '))
    assert.equal(m.setup.check.state, 'ok')
  }
})

test('the site is known from the last version’s cache too, and a change made while Dominus was off counts', t => {
  const { open, saved } = world(t, [], { cached: oldCache(), site: OTHER_SITE })
  const { m } = open()
  assert.deepEqual([saved['jira.board'], m.board], ['', null])
})

test('the same site written another way, a new login or a cleared site keeps the board choice', async t => {
  const { open, now, saved } = world(t, [])
  const { m, fx } = open()
  await fx.refresh()
  for (const site of ['https://ACME.atlassian.net/', 'acme.atlassian.net', '', 'http://acme.atlassian.net', ENV.JIRA_SITE]) {
    now.site = site
    await fx.check()
    assert.equal(saved['jira.board'], '42', site)
  }
  assert.equal(m.board?.id, '42')
  const { open: reopen, saved: kept } = world(t, [], { cached: { boardId: '42', board: BOARD, fetchedAt: 5, me: null, mcp: null }, site: OTHER_SITE })
  reopen()
  assert.equal(kept['jira.board'], '42', 'nothing says which site it was')
})

test('a board of the same number on another site runs none of the first one’s rules, and going back brings them back', async t => {
  const { open, now } = world(t, [byPlace('s4', 'review')])
  const { fx, starts } = open()
  await fx.refresh()
  const pick = () => fx.pick({ id: '42', name: 'Payments', project: 'ENG' })
  now.site = OTHER_SITE
  await fx.check()
  await pick()
  assert.equal(await starts('ENG-1', 'In Review'), 0)
  now.site = ENV.JIRA_SITE
  await fx.check()
  await pick()
  assert.equal(await starts('ENG-2', 'In Review'), 1)
})
