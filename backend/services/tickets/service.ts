// dominusd's Tickets board and what it does to the world: reading .env and
// Settings, fetching the board, the cache, the links and starting a ticket's
// agent. Each action answers with a Result; the board's data (the model) is
// all it keeps, and no screen: the desktop app keeps its own cursor, picker
// and notes, and asks for all of it through the API. ticketsService() takes
// the world, so tests hand it fakes.

import { type ChildProcess, type SpawnOptions, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { Agent } from '../../agents/classify.ts'
import { type TicketSpec, launch } from '../../agents/launch.ts'
import { ROLES, Role, slug } from '../../agents/launch.ts'
import { locate } from '../../agents/locate.ts'
import { pluginInstalled, pluginMissing } from '../../core/hub-skills.ts'
import { isRecord, readJsonFile } from '../../core/json.ts'
import { workSet } from '../../core/work.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { claudeBin, expandHome, tilde } from '../../core/paths.ts'
import { type Runner, run } from '../../core/proc.ts'
import { t } from '../../core/text.ts'
import { defaultFolder, load as loadSettings, set as setSetting, settingsFile } from '../../settings/settings.ts'
import type { Settings } from '../../settings/catalog.ts'
import { JIRA_NEEDED, type JiraKey, envFile, envSet, readEnv } from '../../settings/env.ts'
import { type FetchLike, type JiraConfig, browseUrl, jiraClient, trimSite } from './jira.ts'
import { type Link, type Links, type Prefs, type Setup, type TicketsModel, isLinked, mergeLinks, missing, takeBoard, ticketOf, waitLeft } from './board.ts'
import { type Board, type BoardChoice, type Failure, type Person, type Ticket, type Tracker, type Result as TrackerResult, factLines, handoffFacts, isBoard, scoutText } from './tracker.ts'
import { type Result, bad, ok, warn } from '../result.ts'
import { startInBackground } from '../launch.ts'
import { updateStateFile, writeStateFile } from '../../core/state-file.ts'
import { sandboxed } from '../../agents/sandbox-policy.ts'
import { isCheckout } from '../../agents/sandbox.ts'
import { ticketWorktree } from '../../agents/worktree.ts'
import { FOUND_WORKTREE, MADE_WORKTREE } from '../../core/prompts/shared.ts'

const log = logger('tickets')

export const ticketsDir = (): string => join(dirname(settingsFile()), 'tickets')

export type JiraTracker = Tracker & { base(): Promise<string> }

export type World = {
  env: () => Record<string, string>
  envSet: () => Record<JiraKey, boolean>
  envFile: string
  settings: () => Settings
  setSetting: (key: 'jira.board' | 'jira.team' | 'jira.cloudId', value: string) => void
  // `found`: told once a cloud id has been asked of the site and saved.
  tracker: (config: JiraConfig, found?: (cloudId: string) => void) => JiraTracker
  run: Runner
  spawn: (cmd: string, args: readonly string[], opts: SpawnOptions) => ChildProcess
  agents: () => Agent[] | null
  claude: () => string
  plugin: () => boolean
  cacheFile: string
  linksFile: string
  now: () => number
  later: (fn: () => void, ms: number) => void
  // Where a sandboxed start makes what the sandbox denies (services/launch.ts).
  home?: string
}

export const world = (agents: () => Agent[] | null, runner: Runner = run): World => ({
  env: () => readEnv(),
  envSet: () => envSet(),
  envFile: envFile(),
  settings: loadSettings,
  setSetting: (key, value) => setSetting(key, value),
  tracker: (config, found) =>
    jiraClient({
      config,
      fetch: fetch as unknown as FetchLike,
      log,
      onCloudId: id => {
        setSetting('jira.cloudId', id)
        found?.(id)
      },
    }),
  run: runner,
  spawn,
  agents,
  claude: () => claudeBin(),
  plugin: pluginInstalled,
  cacheFile: join(ticketsDir(), 'cache.json'),
  linksFile: join(ticketsDir(), 'links.json'),
  now: Date.now,
  later: (fn, ms) => void setTimeout(fn, ms).unref(),
})

// ------------------------------------------------------------ files

const writeJson = (file: string, value: unknown): void => writeStateFile(file, value)
// None yet, or broken: start without it.
const readJson = (file: string): unknown => readJsonFile(file, log)

// A repo's own checkout, where .git is a folder. In a worktree it's a file,
// and worktrees made from there would nest inside it.
const isRepo = (dir: string): boolean => statSync(join(dir, '.git'), { throwIfNoEntry: false })?.isDirectory() ?? false

// What's kept between dominusd's runs: the last board, for the board it was,
// and when the MCP was last found.
// `cloudFor`: the site the saved cloud id was asked of; `meFor`: the site
// and account `me` is.
export type Cache = { boardId: string; board: Board | null; fetchedAt: number; me: Person | null; mcp: { ok: boolean; at: number } | null; cloudFor?: string; meFor?: string }

export function readCache(file: string): Cache | null {
  const v = readJson(file)
  if (!isRecord(v) || typeof v.boardId !== 'string') return null
  const board = isBoard(v.board) ? v.board : null
  const me = isRecord(v.me) && typeof v.me.id === 'string' ? (v.me as Person) : null
  const mcp = isRecord(v.mcp) && typeof v.mcp.ok === 'boolean' && typeof v.mcp.at === 'number' ? { ok: v.mcp.ok, at: v.mcp.at } : null
  const text = (x: unknown) => (typeof x === 'string' ? x : '')
  return { boardId: v.boardId, board, fetchedAt: typeof v.fetchedAt === 'number' ? v.fetchedAt : 0, me, mcp, cloudFor: text(v.cloudFor), meFor: text(v.meFor) }
}

const isLink = (v: unknown): v is Link => isRecord(v) && typeof v.name === 'string' && typeof v.at === 'number' && (v.jobId === undefined || typeof v.jobId === 'string')

// Each ticket's agents by role. A link on its own, as links were kept
// before tickets had a reviewer and a tester, is the worker's.
export const readLinks = (file: string): Record<string, Links> => linksOf(readJson(file))

function linksOf(v: unknown): Record<string, Links> {
  if (!isRecord(v)) return {}
  const out: Record<string, Links> = {}
  for (const [key, entry] of Object.entries(v)) {
    if (isLink(entry)) out[key] = { [Role.Work]: entry }
    else if (isRecord(entry)) {
      const links: Links = {}
      for (const role of ROLES) if (isLink(entry[role])) links[role] = entry[role]
      if (Object.keys(links).length) out[key] = links
    }
  }
  return out
}

// A ticket's link is kept 30 days after its agent started, and after that
// for as long as its agent is listed.
const LINK_DAYS = 30

// The Settings › Tickets rows each role's agent starts with.
export function roleSettings(v: Settings, role: Role): { model: string; mode: string; effort: string; sandbox: boolean } {
  const rows = role === Role.Review ? 'tickets.review' : role === Role.Test ? 'tickets.test' : 'tickets.handoff'
  const starter = role === Role.Review ? 'ticket-review' : role === Role.Test ? 'ticket-test' : 'ticket-work'
  return { model: v[`${rows}.model`], mode: v[`${rows}.mode`], effort: v[`${rows}.effort`], sandbox: sandboxed(starter, v) }
}

// ------------------------------------------------------------ what Settings and .env say

export function configOf(env: Record<string, string>, v: Settings): JiraConfig {
  return {
    site: trimSite(env.JIRA_SITE ?? ''),
    email: env.JIRA_EMAIL ?? '',
    token: env.JIRA_API_TOKEN ?? '',
    kind: env.JIRA_TOKEN_KIND === 'classic' ? 'classic' : 'scoped',
    cloudId: v['jira.cloudId'],
    boardId: v['jira.board'],
    teamId: v['jira.teamId'],
  }
}

export const setupOf = (w: Pick<World, 'envSet' | 'settings'>, mcp: boolean | null = null): Setup => {
  const v = w.settings()
  return { env: w.envSet(), board: v['jira.board'], team: v['jira.team'], mcp, check: { state: 'idle' } }
}

export const prefsOf = (v: Settings): Prefs => ({
  showDone: v['tickets.showDone'],
  folder: tilde(v['tickets.folder'] || defaultFolder(v)),
  roles: Object.fromEntries(ROLES.map(role => [role, { model: roleSettings(v, role).model, effort: roleSettings(v, role).effort }])) as Prefs['roles'],
})

const DAY = 24 * 3600 * 1000
// The same Atlassian server under the two names it gets: added by hand
// (README › Tokens), or installed as Claude Code's Atlassian plugin.
const ATLASSIAN_MCP = ['atlassian', 'plugin:atlassian:atlassian'] as const

// Why Jira didn't move a ticket, as the board says it.
export function moveRefused(key: string, column: string, f: Failure): string {
  if (f.refused === 'no-transition') return t('tickets.notes.noTransition', { key, column })
  if (f.refused === 'needs-fields') return t('tickets.notes.needsFields', { key, column, fields: (f.fields ?? []).join(', ') })
  if (f.why === 'auth') return t('tickets.notes.moveDenied', { key, err: f.err })
  if (f.why === 'limited') return t('tickets.notes.moveLimited', { key, secs: f.retryAfter ?? 30 })
  return t('tickets.notes.moveFailed', { key, err: f.err })
}

// ------------------------------------------------------------ the service

export type TicketsService = {
  // The cache and the links, at start.
  load: () => void
  // The agents as the watch lists them now, for each ticket's links.
  agents: () => void
  // .env and Settings read again, then Jira asked who you are; a check that
  // passes goes on to read the board.
  check: () => Promise<Result>
  // The board read again; `fresh` asks for its columns and sprint too, and
  // `reconcile` names tickets Jira should look at again (a worker's write).
  // One asked for while a read runs joins it, or the one after it when it
  // asks for more.
  refresh: (o?: { fresh?: boolean; reconcile?: string[] }) => Promise<Result>
  // Boards whose name matches, for one caller alone.
  boards: (query: string) => Promise<TrackerResult<BoardChoice[]>>
  // Saves the board and reads it.
  pick: (board: BoardChoice, query: string) => Promise<Result>
  // Moves a ticket to another column in Jira, showing it there meanwhile.
  move: (key: string, columnId: string) => Promise<Result>
  // Starts a role's agent on a ticket and links it.
  start: (ticket: Ticket, role: Role, fix: boolean) => Promise<Result>
  // Whether the Atlassian MCP is set up; asked of claude once a day unless
  // `force`.
  checkMcp: (force?: boolean) => Promise<void>
  // The ticket's page on the site .env names, '' with no site.
  url: (key: string) => string
  // Agents being started, which a caller closing may wait for.
  busy: () => boolean
  settled: () => Promise<void>
}

export function ticketsService(s: TicketsModel, io: World): TicketsService {
  // One client while the config stays the same, so it keeps its cached
  // columns, sprint and cloud id between refreshes.
  let client: { key: string; tracker: JiraTracker } | null = null
  // Whose the saved cloud id and `me` are (Cache). Empty, from a cache from
  // before they were kept: taken as the site and account of now.
  let cloudFor = ''
  let meFor = ''
  function tracker(): JiraTracker {
    const config = configOf(io.env(), io.settings())
    const who = `${config.site} ${config.email}`
    cloudFor ||= config.site
    meFor ||= who
    // A cloud id asked of another site would send every call to that site:
    // it's asked again of this one.
    if (cloudFor !== config.site) config.cloudId = ''
    // Another site or account: "me" (whom a hand-off assigns) is asked again.
    if (meFor !== who) {
      s.me = null
      meFor = who
    }
    // A digest, not the length: a fixed token is often as long as the old one.
    const key = JSON.stringify({ ...config, token: createHash('sha256').update(config.token).digest('hex') })
    if (!client || client.key !== key)
      client = {
        key,
        tracker: io.tracker(config, () => {
          cloudFor = config.site
          saveCache()
        }),
      }
    return client.tracker
  }
  let mcp: Cache['mcp'] = null

  function saveCache(): void {
    try {
      writeJson(io.cacheFile, { boardId: s.setup.board, board: s.board, fetchedAt: s.fetchedAt, me: s.me, mcp, cloudFor, meFor } satisfies Cache)
    } catch (err) {
      log.warn('cache not written', { path: io.cacheFile, err: errorMessage(err) })
    }
  }

  // Read again and merged under the file's lock: another process may have
  // linked an agent since this one read it.
  function saveLinks(): void {
    const keep = io.now() - LINK_DAYS * DAY
    // Not known (the watch hasn't listed any yet): every old link is kept,
    // as its agent may yet be listed.
    const listed = io.agents()
    const isListed = (link: Link) => !listed || listed.some(a => isLinked(a, link))
    try {
      s.links = updateStateFile({ file: io.linksFile, parse: linksOf, log }, onDisk => mergeLinks(onDisk, s.links, keep, isListed))
    } catch (err) {
      log.warn('links not written', { path: io.linksFile, err: errorMessage(err) })
    }
  }

  function load(): void {
    const c = readCache(io.cacheFile)
    cloudFor = c?.cloudFor ?? ''
    meFor = c?.meFor ?? ''
    s.links = readLinks(io.linksFile)
    s.agents = io.agents() ?? []
    if (c?.mcp && io.now() - c.mcp.at < DAY) {
      mcp = c.mcp
      s.setup.mcp = c.mcp.ok
    }
    if (c && c.boardId === s.setup.board && c.board) {
      s.me = c.me
      takeBoard(s, c.board, c.fetchedAt)
    }
  }

  // claude mcp get answers slowly, so the answer is kept a day.
  async function checkMcp(force = false): Promise<void> {
    if (!force && mcp && io.now() - mcp.at < DAY) return
    let r = { ok: false, exit: null as number | null }
    let found = ''
    for (const name of ATLASSIAN_MCP) {
      r = await io.run([io.claude(), 'mcp', 'get', name], { timeout: 20000 })
      if (r.ok) {
        found = name
        break
      }
    }
    mcp = { ok: r.ok, at: io.now() }
    s.setup.mcp = r.ok
    log.debug('mcp checked', { ok: r.ok, exit: r.exit, id: found })
    saveCache()
  }

  // Settings or .env may have changed since they were last read.
  function reread(): void {
    const fresh = setupOf(io, s.setup.mcp)
    const boardChanged = fresh.board !== s.setup.board
    s.setup = { ...fresh, check: boardChanged ? { state: 'idle' } : s.setup.check }
    s.prefs = prefsOf(io.settings())
    if (boardChanged) {
      s.board = null
      s.fetchedAt = 0
    }
  }

  async function check(): Promise<Result> {
    reread()
    void checkMcp()
    const lacking = missing(s.setup)
    if (JIRA_NEEDED.some(k => !s.setup.env[k])) return warn(t('desktop.api.ticketsSetup', { missing: lacking.join(', ') }))
    s.setup.check = { state: 'running' }
    const r = await tracker().me()
    if (!r.ok) {
      s.setup.check = { state: 'failed', why: r.why, err: r.err }
      log.warn('setup check failed', { why: r.why, err: r.err })
      return bad(r.err, r.why)
    }
    s.me = r.value
    s.setup.check = { state: 'ok', name: r.value.name }
    log.info('setup checked', { ok: true })
    // A passed check opens the board, which would otherwise wait for the
    // next timed refresh.
    if (!missing(s.setup).length) return refresh()
    return ok('')
  }

  // Tickets to reconcile, asked for while Jira said to wait or a read ran.
  // Dropped, a worker's own write could stay unseen until the next read.
  const owed = new Set<string>()
  let owedLater = false
  let current: Promise<Result> | null = null
  // The read after the one under way, which callers asking for more (a
  // fresh read, tickets to reconcile) share.
  let queued: { fresh: boolean; done: Promise<Result> } | null = null

  function refresh({ fresh = false, reconcile = [] as string[] } = {}): Promise<Result> {
    for (const key of reconcile) owed.add(key)
    if (!current) {
      current = readBoard(fresh).finally(() => {
        current = null
      })
      return current
    }
    if (!fresh && !reconcile.length) return current
    if (queued) {
      queued.fresh ||= fresh
      return queued.done
    }
    const next: { fresh: boolean; done: Promise<Result> } = { fresh, done: Promise.resolve(ok('')) }
    const after = () => {
      queued = null
      return refresh({ fresh: next.fresh })
    }
    next.done = current.then(after, after)
    queued = next
    return next.done
  }

  async function readBoard(fresh: boolean): Promise<Result> {
    // Jira said how long to wait: nothing is asked of it until then, polled
    // or pressed for. What's owed is asked for once the wait is over.
    const wait = waitLeft(s.fetch, io.now())
    if (wait) {
      if (owed.size && !owedLater) {
        owedLater = true
        io.later(() => {
          owedLater = false
          void refresh()
        }, wait)
      }
      return warn(t('tickets.notes.waiting', { secs: Math.ceil(wait / 1000) }))
    }
    reread()
    if (missing(s.setup).length && !s.board) return warn(t('desktop.api.ticketsSetup', { missing: missing(s.setup).join(', ') }))
    // With no board yet and no check passed, this read is the check: the
    // board call asks who you are too, so it saves a round trip to Jira.
    const checking = !s.board && s.setup.check.state !== 'ok'
    if (checking) {
      s.setup.check = { state: 'running' }
      void checkMcp()
    }
    s.fetch = { ...s.fetch, state: 'loading' }
    const keys = [...owed]
    owed.clear()
    // A board picked while a read was on its way: that read is the old
    // board's, so it's dropped and the new one read, a few times at most.
    for (let tries = 0; ; tries++) {
      const tr = tracker()
      let me: Awaited<ReturnType<JiraTracker['me']>> | null
      let r: Awaited<ReturnType<JiraTracker['board']>>
      try {
        ;[me, r] = await Promise.all([s.me ? null : tr.me(), tr.board({ fresh: fresh || tries > 0, reconcile: keys })])
      } catch (err) {
        // The tracker answers its failures; one that threw is said as one.
        log.error('board not read', { err: errorMessage(err) })
        r = { ok: false, why: 'failed', err: errorMessage(err) }
        me = null
      }
      if (me?.ok) s.me = me.value
      if (r.ok && s.setup.board && r.value.id !== s.setup.board && tries < 3) {
        log.info('board read dropped', { id: r.value.id, board: s.setup.board })
        continue
      }
      if (r.ok) {
        takeBoard(s, r.value, io.now())
        if (s.setup.check.state !== 'ok') s.setup.check = { state: 'ok', name: s.me?.name ?? '' }
        saveCache()
        return ok('')
      }
      s.fetch = { state: 'failed', why: r.why, err: r.err, retryAfter: r.retryAfter, at: io.now() }
      if (!s.board && (checking || r.why === 'auth')) s.setup.check = { state: 'failed', why: r.why, err: r.err }
      // Asked for again with the next read, rather than at once.
      for (const key of keys) owed.add(key)
      return bad(r.err, r.why)
    }
  }

  async function pick(board: BoardChoice, query: string): Promise<Result> {
    try {
      io.setSetting('jira.board', board.id)
    } catch (err) {
      log.error('board not saved', { id: board.id, err: errorMessage(err) })
      return bad(t('tickets.notes.notSaved', { err: errorMessage(err) }))
    }
    // The team is a name to show, as Settings takes text: one line, at most
    // 100 characters. Not saved, the board still is, and the pick stands.
    const team = (query.trim() || board.name).replace(/\s+/g, ' ').trim().slice(0, 100)
    if (!s.setup.team && team) {
      try {
        io.setSetting('jira.team', team)
      } catch (err) {
        log.warn('team not saved', { id: board.id, err: errorMessage(err) })
      }
    }
    log.info('board picked', { id: board.id, project: board.project })
    // Taken in now, so the read doesn't take the pick for a board changed
    // behind its back, reset the check and leave the board unread.
    s.setup = { ...setupOf(io, s.setup.mcp), check: s.setup.check }
    s.board = null
    s.fetchedAt = 0
    // A read under way is the old board's: one that succeeds sees the pick,
    // drops what it read and reads this one (readBoard), so it's joined
    // rather than followed by another. One that failed (the old board was
    // the broken one) read nothing of this board, so it's read now.
    const joined = current
    let read = await (joined ?? refresh({ fresh: true }))
    if (joined && (s.board as Board | null)?.id !== board.id && read.tone === 'bad') read = await refresh({ fresh: true })
    // Jira saying to wait doesn't undo the pick.
    return read.tone === 'bad' ? read : ok(t('tickets.notes.boardPicked', { name: board.name }))
  }

  // A card dragged to another column: shown there at once, moved in Jira, and
  // put back with Jira's reason if it refuses. The lane is the assignee's, so
  // only the column changes.
  async function move(key: string, columnId: string): Promise<Result> {
    const b = s.board
    const ticket = ticketOf(b, key)
    if (!b || !ticket) return bad(t('desktop.api.ticketGone'), 'not-found')
    const to = b.columns.find(c => c.id === columnId)
    if (!to) return bad(t('tickets.notes.noColumn', { key }), 'not-found')
    if (s.moving[key]) return warn(t('tickets.notes.moving', { key }))
    // Dropped where it was: nothing to tell Jira.
    if (ticket.column === to.id) return ok('')
    const from = ticket.column
    const fromName = b.columns.find(c => c.id === from)?.name ?? from
    s.moving[key] = { from, to: to.id }
    ticket.column = to.id
    const started = io.now()
    log.debug('ticket move start', { id: key, from: fromName, to: to.name })
    let r: Awaited<ReturnType<Tracker['move']>>
    try {
      r = await tracker().move(key, to.statusIds)
    } catch (err) {
      // The tracker answers its failures; one that threw is said as one.
      r = { ok: false, why: 'failed', err: errorMessage(err) }
    }
    delete s.moving[key]
    // A read while it moved may have replaced the board, and the ticket in it.
    const now = ticketOf(s.board, key)
    if (r.ok) {
      if (now) now.column = to.id
      log.info('ticket moved', { id: key, from: fromName, to: to.name, status: r.value.status, ms: io.now() - started })
      saveCache()
      // Search lags a write: the next read asks Jira to look at this one again.
      void refresh({ reconcile: [key] })
      return ok(t('tickets.notes.moved', { key, column: to.name }))
    }
    if (now) now.column = from
    log.error('ticket move failed', { id: key, from: fromName, to: to.name, why: r.why, refused: r.refused, ms: io.now() - started, err: r.err })
    return bad(moveRefused(key, to.name, r), r.refused ?? r.why)
  }

  // '' once the agent runs, or what went wrong.
  function spawnBg(spec: TicketSpec, key: string): Promise<{ err: string; name: string; jobId: string }> {
    const what = { id: key, kind: 'agent' as const, fields: { model: spec.model, effort: spec.effort } }
    return startInBackground({ spawn: io.spawn, claude: io.claude(), log, now: io.now, home: io.home }, launch(spec), spec.cwd, what)
  }

  // The repo the ticket belongs in, so its agent's sandbox covers that repo
  // alone. null when the finder isn't sure: the agent then starts in the
  // folder and looks itself.
  async function findRepo(tr: Tracker, ticket: Ticket, folder: string, v: Settings): Promise<string | null> {
    log.info('finding repo', { id: ticket.key })
    const more = await tr.details(ticket.key)
    const opts = { model: v['locate.model'], effort: v['locate.effort'], timeoutSecs: v['locate.timeoutSecs'], depth: v['locate.depth'] }
    const found = await locate({ id: ticket.key, work: scoutText(ticket, more.ok ? more.value : null), root: folder }, opts, io.claude(), io.run, io.now)
    return found.ok && found.sure ? found.repo : null
  }

  // A role on a ticket being started: finding its repo and starting Claude
  // take a while, and asking again meanwhile must not start another.
  const starting = new Map<string, Promise<Result>>()
  const work = workSet()

  function start(ticket: Ticket, role: Role, fix: boolean): Promise<Result> {
    const id = `${ticket.key}:${role}`
    const under = starting.get(id)
    if (under) return Promise.resolve({ ...warn(t('tickets.notes.starting', { key: ticket.key, role: t(`tickets.roles.${role}`) }), true), code: 'starting' })
    const p = work.track(startOnce(ticket, role, fix)).finally(() => starting.delete(id))
    starting.set(id, p)
    return p
  }

  async function startOnce(ticket: Ticket, role: Role, fix: boolean): Promise<Result> {
    if (!io.plugin()) return bad(pluginMissing())
    const b = s.board
    if (!b) return bad(t('desktop.api.ticketGone'), 'not-found')
    const tr = tracker()
    if (!s.me) {
      const me = await tr.me()
      if (!me.ok) return bad(t('tickets.notes.noMe', { err: me.err }))
      s.me = me.value
    }
    const v = io.settings()
    const folder = v['tickets.folder'] ? expandHome(v['tickets.folder']) : defaultFolder(v)
    const facts = handoffFacts(tr.id, configOf(io.env(), v).site, ticket, s.me, b)
    const repo = v['tickets.findRepo'] ? await findRepo(tr, ticket, folder, v) : null
    let cwd = repo ?? folder
    const run = roleSettings(v, role)
    const lines = factLines(facts, role !== Role.Work)
    // An agent in a repo starts in the worktree of the ticket's earlier
    // branch, when there is one, and carries on there. A reviewer or tester
    // with none starts in the repo, where its skill finds the change and
    // reads it in a worktree of its own. A worker with none starts there
    // too and makes its branch from origin's default, not whatever the
    // checkout has out. A sandboxed agent can't start in Dominus's own
    // checkout, nor add a worktree to it (agents/worktree.ts), so there it
    // must have one: a worker gets a new branch, made here.
    const where = [repo ? `Repo: ${tilde(repo)}` : `Folder: ${tilde(folder)}`]
    const hub: string[] = []
    const guarded = run.sandbox && isCheckout(cwd)
    if (guarded || isRepo(cwd)) {
      const fresh = guarded && role === Role.Work ? `${ticket.key}-${slug(ticket.title)}` : null
      const tree = await ticketWorktree({ run: io.run, log }, cwd, ticket.key, fresh)
      if (!tree && guarded) return bad(t('tickets.notes.noBranch', { key: ticket.key, role: t(`tickets.roles.${role}`) }))
      if (tree && 'err' in tree) {
        if (guarded || role !== Role.Work) return bad(t('tickets.notes.startFailed', { key: ticket.key, err: t('agents.sandbox.worktreeFailed', { path: tilde(cwd), err: tree.err }) }))
        // ticket-work looks for the branch itself from the repo.
        log.warn('ticket worktree lookup failed', { id: ticket.key, role, path: cwd, err: tree.err })
      } else if (tree) {
        where.push(`Worktree: ${tilde(tree.path)} (${tree.found ? 'existing' : 'new'} branch ${tree.branch})`)
        // The checkout itself may be the one with the branch out: it's
        // the user's, not one made for this agent.
        if (tree.path !== realpathSync(cwd)) hub.push(tree.found ? FOUND_WORKTREE : MADE_WORKTREE)
        cwd = tree.path
      }
    }
    const spec: TicketSpec = {
      kind: 'ticket',
      role,
      fix,
      cwd,
      model: run.model,
      mode: run.mode,
      effort: run.effort,
      sandbox: run.sandbox,
      url: ticket.url,
      lines: [...lines, ...where],
      hub,
      // The worker keeps the name it always had, so its card finds it.
      name: `${ticket.key}-${role === Role.Work ? '' : `${role}-`}${slug(ticket.title)}`.slice(0, 60),
    }
    const { err, name, jobId } = await spawnBg(spec, ticket.key)
    if (err) {
      // Trusting a folder doesn't cover the git repos inside it, so the
      // first agent in a repo the finder picked can meet this.
      const untrusted = /Workspace not trusted/i.test(err)
      return bad(untrusted ? t('tickets.notes.untrusted', { key: ticket.key, dir: tilde(cwd) }) : t('tickets.notes.startFailed', { key: ticket.key, err }))
    }
    s.links[ticket.key] = { ...s.links[ticket.key], [role]: { name, at: io.now(), ...(jobId ? { jobId } : {}) } }
    saveLinks()
    s.agents = io.agents() ?? s.agents
    // A worker assigns and moves the ticket through the MCP; search lags a
    // write, so these ask Jira to reconcile it. The others write nothing.
    if (role === Role.Work) for (const ms of [30_000, 120_000]) io.later(() => void refresh({ reconcile: [ticket.key] }), ms)
    return { ...ok(t('tickets.notes.started', { key: ticket.key, role: t(`tickets.roles.${role}`) })), data: { name } }
  }

  return {
    load,
    agents(): void {
      const a = io.agents()
      if (a) s.agents = a
    },
    check,
    refresh,
    boards: (query: string) => tracker().boards(query),
    pick,
    move,
    start,
    checkMcp,
    url(key: string): string {
      const site = configOf(io.env(), io.settings()).site
      return site ? browseUrl(site, key) : ''
    },
    busy: work.busy,
    settled: work.settled,
  }
}
