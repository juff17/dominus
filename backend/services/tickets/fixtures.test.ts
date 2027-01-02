import { SEEDS } from '../../settings/automations.ts'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'

import type { BgChild, BgSpawn } from '../../agents/launch.ts'
import { type Start, starter } from '../../agents/start.ts'
import { logger } from '../../core/log.ts'
import type { Settings } from '../../settings/catalog.ts'
import type { Prefs } from './board.ts'
import type { JiraTracker, World } from './ticket-world.ts'
import type { Board, Ticket } from '../../clients/jira/tracker.ts'
import { ACCOUNT_EMAIL, SITE_URL } from '../../../tests/fixtures/names.ts'

const run = { model: 'opus', effort: 'medium' }
export const starting = (spawn: BgSpawn, home?: string): Start => starter({ spawn, claude: 'claude', log: logger('tickets'), home })

export const prefsAt = (folder: string): Prefs => ({ showDone: false, folder, roles: { work: run, review: { model: 'opus', effort: 'high' } } })

export const tk = (key: string, column: string, assignee = false): Ticket => ({
  key,
  title: `${key} title`,
  url: `https://acme.atlassian.net/browse/${key}`,
  column,
  type: 'story',
  updated: '2026-11-22T10:00:00Z',
  ...(assignee ? { assignee: { id: 'me-1', name: 'Me' } } : {}),
})

export const BOARD: Board = {
  id: '42',
  name: 'Payments',
  sprint: { id: '8', name: 'Sprint 42', ends: '2026-12-02T00:00:00Z' },
  others: [],
  columns: [
    { id: '0', name: 'To Do', phase: 'todo', statusIds: ['1'], started: false },
    { id: '1', name: 'In Progress', phase: 'doing', statusIds: ['3'], started: true },
    { id: '2', name: 'In Review', phase: 'doing', statusIds: ['4'], started: false },
    { id: '3', name: 'Done', phase: 'done', statusIds: ['5'], started: false },
  ],
  unassigned: [tk('ENG-1', '0'), tk('ENG-2', '0'), tk('ENG-3', '1'), tk('ENG-9', '3')],
  mine: [tk('ENG-4', '1', true), tk('ENG-5', '2', true)],
}

export const SETTINGS = {
  automations: SEEDS,
  'jira.board': '42',
  'jira.boardName': 'Payments',
  'jira.teamId': '',
  'jira.fieldDefaults': [],
  'jira.cloudId': '',
  'tickets.folder': '/work',
  'tickets.handoff.model': 'opus',
  'tickets.handoff.mode': 'auto',
  'tickets.handoff.effort': 'medium',
  'tickets.review.model': 'sonnet',
  'tickets.review.mode': 'auto',
  'tickets.review.effort': 'high',
  'tickets.review.scope': 'both',
  'agents.skill': 'dominus:work',
  'tickets.review.skill': 'dominus:check',
  'tickets.showDone': false,
  'general.coder': 'claude',
  'general.folder': '',
} as unknown as Settings

export const ENV = { JIRA_SITE: SITE_URL, JIRA_EMAIL: ACCOUNT_EMAIL, JIRA_API_TOKEN: 'secret-token' }

export type Spawned = { cmd: string; args: readonly string[]; cwd?: string }

export const notAsked = async () => ({ ok: false, why: 'failed', err: 'not asked' }) as const

export function fakeWorld(dir: string) {
  const spawned: Spawned[] = []
  const timers: number[] = []
  const moved = new Map<string, string>()
  const tracker: JiraTracker = {
    id: 'jira',
    base: async () => SITE_URL,
    me: async () => ({ ok: true, value: { id: 'me-1', name: 'Me' } }),
    board: async () => {
      const value = structuredClone(BOARD)
      for (const x of [...value.unassigned, ...value.mine]) x.column = value.columns.find(c => c.statusIds.includes(moved.get(x.key) ?? ''))?.id ?? x.column
      return { ok: true, value }
    },
    boards: async () => ({ ok: true, value: [] }),
    details: async () => ({ ok: true, value: { description: 'Retry payouts that failed; see services/payouts.', components: ['payouts'], labels: [] } }),
    text: async () => ({ ok: true, value: { description: 'Retry payouts that failed.', components: [], labels: [], reporter: '', fields: [], links: [], comments: [], commentCount: 0 } }),
    standing: async key => {
      const r = await tracker.board()
      if (!r.ok) return r
      const found = [...r.value.unassigned, ...r.value.mine].find(x => x.key === key)
      return { ok: true, value: { statusId: r.value.columns.find(c => c.id === found?.column)?.statusIds[0] ?? '', assignee: found?.assignee } }
    },
    move: async (key, statusIds) => (moved.set(key, statusIds[0] ?? ''), { ok: true, value: { status: 'In Progress' } }),
    assign: async () => ({ ok: true, value: null }),
  }
  const spawn: BgSpawn = (cmd, args, opts) => {
    spawned.push({ cmd, args, cwd: opts.cwd })
    const child = new EventEmitter() as BgChild & EventEmitter
    Object.assign(child, { stdout: new EventEmitter(), stderr: new EventEmitter(), unref: () => {} })
    setImmediate(() => child.emit('close', 0))
    return child
  }
  const w: World = {
    env: () => ENV,
    envSet: () => ({ JIRA_SITE: true, JIRA_EMAIL: true, JIRA_API_TOKEN: true, JIRA_TOKEN_KIND: false }),
    envFile: join(dir, '.env'),
    settings: () => SETTINGS,
    setSetting: () => {},
    tracker: () => tracker,
    run: async () => ({ ok: true, out: '', err: '', exit: 0 }),
    start: starting(spawn, join(dir, 'home')),
    agents: () => [],
    claude: () => 'claude',
    plugin: () => true,
    skills: () => [],
    cacheFile: join(dir, 'cache.json'),
    linksFile: join(dir, 'links.json'),
    now: () => 1_000_000,
    later: (_fn, ms) => void timers.push(ms),
  }
  return { w, spawned, timers }
}

export const setup = { env: { JIRA_SITE: true, JIRA_EMAIL: true, JIRA_API_TOKEN: true, JIRA_TOKEN_KIND: false }, board: '42', boardName: 'Payments', mcp: true, check: { state: 'ok' as const, name: 'Me' } }
