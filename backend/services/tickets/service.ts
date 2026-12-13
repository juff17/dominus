import { type ChildProcess, type SpawnOptions, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { Agent } from '../../agents/classify.ts'
import { type TicketSpec, launch } from '../../agents/launch.ts'
import { ROLES, Role, slug } from '../../agents/launch.ts'
import { locate } from '../../agents/locate.ts'
import { pluginInstalled, pluginMissing } from '../../core/hub-skills.ts'
import { type InstalledSkill, installedSkills } from '../../core/skills.ts'
import { row } from '../../settings/catalog.ts'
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
import { type Link, type Links, type Prefs, type Setup, STARTING_MS, type TicketsModel, agentOf, isLinked, mergeLinks, missing, takeBoard, ticketOf, waitLeft } from './board.ts'
import { type Rule, ruleBookOf, rulesFor, uniqueRules } from './rules.ts'
import { type Board, type BoardChoice, type Failure, type Person, type Ticket, type TicketWriter, type Tracker, type Result as TrackerResult, factLines, handoffFacts, isBoard, scoutText } from './tracker.ts'
import { jiraWriter } from './jira-writer.ts'
import { type Result, bad, ok, warn } from '../result.ts'
import { startInBackground } from '../launch.ts'
import { updateStateFile, writeStateFile } from '../../core/state-file.ts'
import { sandboxed } from '../../agents/sandbox-policy.ts'
import { isCheckout } from '../../agents/sandbox.ts'
import { sandboxHostRefusal } from '../../agents/sandbox-host.ts'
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
  setSetting: (key: 'jira.board' | 'jira.boardName' | 'jira.cloudId', value: string) => void
  tracker: (config: JiraConfig, found?: (cloudId: string) => void) => JiraTracker
  writer?: (config: JiraConfig, base: () => Promise<string>) => TicketWriter
  run: Runner
  spawn: (cmd: string, args: readonly string[], opts: SpawnOptions) => ChildProcess
  agents: () => Agent[] | null
  claude: () => string
  plugin: () => boolean
  skills: () => InstalledSkill[]
  cacheFile: string
  linksFile: string
  rulesFile: string
  now: () => number
  later: (fn: () => void, ms: number) => void
  home?: string
  sandboxHost?: (localSockets: boolean) => string | null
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
  writer: (config, base) => jiraWriter({ config, fetch: fetch as unknown as FetchLike, base, log }),
  run: runner,
  spawn,
  agents,
  claude: () => claudeBin(),
  plugin: pluginInstalled,
  skills: () => installedSkills(),
  cacheFile: join(ticketsDir(), 'cache.json'),
  linksFile: join(ticketsDir(), 'links.json'),
  rulesFile: join(ticketsDir(), 'rules.json'),
  now: Date.now,
  later: (fn, ms) => void setTimeout(fn, ms).unref(),
  sandboxHost: sockets => sandboxHostRefusal(sockets),
})

const writeJson = (file: string, value: unknown): void => writeStateFile(file, value)
const readJson = (file: string): unknown => readJsonFile(file, log)

const isRepo = (dir: string): boolean => statSync(join(dir, '.git'), { throwIfNoEntry: false })?.isDirectory() ?? false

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

export const readLinks = (file: string): Record<string, Links> => linksOf(readJson(file))

export const readRules = (file: string, board: string): Rule[] => (board ? (ruleBookOf(readJson(file))[board] ?? []) : [])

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

const LINK_DAYS = 30

const rowsOf = (role: Role) => (role === Role.Review ? 'tickets.review' : role === Role.Test ? 'tickets.test' : 'tickets.handoff')

export const roleSkill = (role: Role): string => row(`${rowsOf(role)}.skill`).default

export function roleSettings(v: Settings, role: Role): { model: string; mode: string; effort: string; skill: string; sandbox: boolean } {
  const rows = rowsOf(role)
  const starter = role === Role.Review ? 'ticket-review' : role === Role.Test ? 'ticket-test' : 'ticket-work'
  return { model: v[`${rows}.model`], mode: v[`${rows}.mode`], effort: v[`${rows}.effort`], skill: v[`${rows}.skill`], sandbox: sandboxed(starter, v) }
}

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
  return { env: w.envSet(), board: v['jira.board'], boardName: v['jira.boardName'], mcp, check: { state: 'idle' } }
}

export const prefsOf = (v: Settings): Prefs => ({
  showDone: v['tickets.showDone'],
  folder: tilde(v['tickets.folder'] || defaultFolder(v)),
  roles: Object.fromEntries(ROLES.map(role => [role, { model: roleSettings(v, role).model, effort: roleSettings(v, role).effort }])) as Prefs['roles'],
})

const DAY = 24 * 3600 * 1000
const ATLASSIAN_MCP = ['atlassian', 'plugin:atlassian:atlassian'] as const

export function moveRefused(key: string, column: string, f: Failure): string {
  if (f.refused === 'no-transition') return t('tickets.notes.noTransition', { key, column })
  if (f.refused === 'needs-fields') return t('tickets.notes.needsFields', { key, column, fields: (f.fields ?? []).join(', ') })
  if (f.why === 'auth') return t('tickets.notes.moveDenied', { key, err: f.err })
  if (f.why === 'limited') return t('tickets.notes.moveLimited', { key, secs: f.retryAfter ?? 30 })
  return t('tickets.notes.moveFailed', { key, err: f.err })
}
export type TicketsService = {
  load: () => void
  agents: () => void
  check: () => Promise<Result>
  refresh: (o?: { fresh?: boolean; reconcile?: string[] }) => Promise<Result>
  boards: (query: string) => Promise<TrackerResult<BoardChoice[]>>
  pick: (board: BoardChoice) => Promise<Result>
  move: (key: string, columnId: string) => Promise<Result>
  start: (ticket: Ticket, role: Role, fix: boolean) => Promise<Result>
  setRules: (rules: Rule[]) => Result
  checkMcp: (force?: boolean) => Promise<void>
  url: (key: string) => string
  writer: () => TicketWriter | null
  busy: () => boolean
  settled: () => Promise<void>
}

export function ticketsService(s: TicketsModel, io: World): TicketsService {
  let client: { key: string; tracker: JiraTracker } | null = null
  let cloudFor = ''
  let meFor = ''
  function tracker(): JiraTracker {
    const config = configOf(io.env(), io.settings())
    const who = `${config.site} ${config.email}`
    cloudFor ||= config.site
    meFor ||= who
    if (cloudFor !== config.site) config.cloudId = ''
    if (meFor !== who) {
      s.me = null
      meFor = who
    }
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
  let writing: { tracker: JiraTracker; writer: TicketWriter } | null = null

  function writer(): TicketWriter | null {
    if (missing(s.setup).length || !io.writer) return null
    const tr = tracker()
    if (writing?.tracker !== tr) writing = { tracker: tr, writer: io.writer(configOf(io.env(), io.settings()), () => tr.base()) }
    return writing.writer
  }

  function saveCache(): void {
    try {
      writeJson(io.cacheFile, { boardId: s.setup.board, board: s.board, fetchedAt: s.fetchedAt, me: s.me, mcp, cloudFor, meFor } satisfies Cache)
    } catch (err) {
      log.warn('cache not written', { path: io.cacheFile, err: errorMessage(err) })
    }
  }

  function saveLinks(): void {
    const keep = io.now() - LINK_DAYS * DAY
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
    s.rules = readRules(io.rulesFile, s.setup.board)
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

  function reread(): void {
    const fresh = setupOf(io, s.setup.mcp)
    const boardChanged = fresh.board !== s.setup.board
    s.setup = { ...fresh, check: boardChanged ? { state: 'idle' } : s.setup.check }
    s.prefs = prefsOf(io.settings())
    if (boardChanged) {
      s.board = null
      s.fetchedAt = 0
      s.rules = readRules(io.rulesFile, s.setup.board)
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
    if (!missing(s.setup).length) return refresh()
    return ok('')
  }

  const owed = new Set<string>()
  let owedLater = false
  let current: Promise<Result> | null = null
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
    const checking = !s.board && s.setup.check.state !== 'ok'
    if (checking) {
      s.setup.check = { state: 'running' }
      void checkMcp()
    }
    s.fetch = { ...s.fetch, state: 'loading' }
    const keys = [...owed]
    owed.clear()
    for (let tries = 0; ; tries++) {
      const tr = tracker()
      let me: Awaited<ReturnType<JiraTracker['me']>> | null
      let r: Awaited<ReturnType<JiraTracker['board']>>
      try {
        ;[me, r] = await Promise.all([s.me ? null : tr.me(), tr.board({ fresh: fresh || tries > 0, reconcile: keys })])
      } catch (err) {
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
        rememberName(r.value.name)
        if (s.setup.check.state !== 'ok') s.setup.check = { state: 'ok', name: s.me?.name ?? '' }
        saveCache()
        return ok('')
      }
      s.fetch = { state: 'failed', why: r.why, err: r.err, retryAfter: r.retryAfter, at: io.now() }
      if (!s.board && (checking || r.why === 'auth')) s.setup.check = { state: 'failed', why: r.why, err: r.err }
      for (const key of keys) owed.add(key)
      return bad(r.err, r.why)
    }
  }

  function rememberName(name: string): void {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 200)
    if (!clean || clean === s.setup.boardName) return
    try {
      io.setSetting('jira.boardName', clean)
      s.setup = { ...s.setup, boardName: clean }
    } catch (err) {
      log.warn('board name not saved', { id: s.setup.board, err: errorMessage(err) })
    }
  }

  async function pick(board: BoardChoice): Promise<Result> {
    try {
      io.setSetting('jira.board', board.id)
    } catch (err) {
      log.error('board not saved', { id: board.id, err: errorMessage(err) })
      return bad(t('tickets.notes.notSaved', { err: errorMessage(err) }))
    }
    log.info('board picked', { id: board.id, project: board.project })
    s.setup = { ...setupOf(io, s.setup.mcp), check: s.setup.check }
    s.rules = readRules(io.rulesFile, board.id)
    rememberName(board.name)
    s.board = null
    s.fetchedAt = 0
    const joined = current
    let read = await (joined ?? refresh({ fresh: true }))
    if (joined && (s.board as Board | null)?.id !== board.id && read.tone === 'bad') read = await refresh({ fresh: true })
    return read.tone === 'bad' ? read : ok(t('tickets.notes.boardPicked', { name: board.name }))
  }

  async function move(key: string, columnId: string): Promise<Result> {
    const b = s.board
    const ticket = ticketOf(b, key)
    if (!b || !ticket) return bad(t('desktop.api.ticketGone'), 'not-found')
    const to = b.columns.find(c => c.id === columnId)
    if (!to) return bad(t('tickets.notes.noColumn', { key }), 'not-found')
    if (s.moving[key]) return warn(t('tickets.notes.moving', { key }))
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
      r = { ok: false, why: 'failed', err: errorMessage(err) }
    }
    delete s.moving[key]
    const now = ticketOf(s.board, key)
    if (r.ok) {
      if (now) now.column = to.id
      log.info('ticket moved', { id: key, from: fromName, to: to.name, status: r.value.status, ms: io.now() - started })
      saveCache()
      void refresh({ reconcile: [key] })
      fire(key, to.id)
      return ok(t('tickets.notes.moved', { key, column: to.name }))
    }
    if (now) now.column = from
    log.error('ticket move failed', { id: key, from: fromName, to: to.name, why: r.why, refused: r.refused, ms: io.now() - started, err: r.err })
    return bad(moveRefused(key, to.name, r), r.refused ?? r.why)
  }
  function spawnBg(spec: TicketSpec, key: string): Promise<{ err: string; name: string; jobId: string }> {
    const what = { id: key, kind: 'agent' as const, fields: { model: spec.model, effort: spec.effort } }
    return startInBackground({ spawn: io.spawn, claude: io.claude(), log, now: io.now, home: io.home, sandboxHost: io.sandboxHost }, launch(spec), spec.cwd, what)
  }

  async function findRepo(tr: Tracker, ticket: Ticket, folder: string, v: Settings): Promise<string | null> {
    log.info('finding repo', { id: ticket.key })
    const more = await tr.details(ticket.key)
    const opts = { model: v['locate.model'], effort: v['locate.effort'], timeoutSecs: v['locate.timeoutSecs'], depth: v['locate.depth'] }
    const found = await locate({ id: ticket.key, work: scoutText(ticket, more.ok ? more.value : null), root: folder }, opts, io.claude(), io.run, io.now)
    return found.ok && found.sure ? found.repo : null
  }

  const starting = new Map<string, Promise<Result>>()
  const work = workSet()

  function setRules(rules: Rule[]): Result {
    const board = s.setup.board
    if (!board) return bad(t('tickets.notes.noBoard'), 'not-found')
    const next = uniqueRules(rules)
    try {
      updateStateFile({ file: io.rulesFile, parse: ruleBookOf, log }, onDisk => {
        const book = { ...onDisk }
        if (next.length) book[board] = next
        else delete book[board]
        return book
      })
    } catch (err) {
      log.error('rules not saved', { id: board, path: io.rulesFile, err: errorMessage(err) })
      return bad(t('tickets.notes.rulesNotSaved', { err: errorMessage(err) }))
    }
    s.rules = next
    log.info('rules saved', { id: board, n: next.length })
    return ok(t('tickets.notes.rulesSaved'))
  }

  function fire(key: string, column: string): void {
    const rules = rulesFor(s.rules, column)
    if (!rules.length) return
    const listed = io.agents()
    if (listed) s.agents = listed
    for (const rule of rules) {
      const link = s.links[key]?.[rule.role]
      if (agentOf(s, key, rule.role) || (link && io.now() - link.at < STARTING_MS)) {
        log.debug('rule skipped', { id: key, role: rule.role, column, why: 'running' })
        continue
      }
      work.track(fireOne(key, rule))
    }
  }

  async function fireOne(key: string, rule: Rule): Promise<void> {
    const ticket = ticketOf(s.board, key)
    if (!ticket) return
    log.info('rule fired', { id: key, role: rule.role, column: rule.column })
    let r: Result
    try {
      r = await start(ticket, rule.role, rule.isFix)
    } catch (err) {
      r = bad(t('tickets.notes.startFailed', { key, err: errorMessage(err) }))
    }
    if (r.isOk || r.code === 'starting') return
    s.failed[key] = { role: rule.role, message: r.message, at: io.now() }
    log.error('rule start failed', { id: key, role: rule.role, column: rule.column, err: r.message })
  }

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
    const chosen = roleSettings(v, role).skill
    if (chosen !== roleSkill(role) && !io.skills().some(sk => sk.id === chosen)) {
      log.warn('ticket skill missing', { id: ticket.key, role, skill: chosen })
      return bad(t('tickets.notes.noSkill', { key: ticket.key, role: t(`tickets.roles.${role}`), skill: chosen }), 'no-skill')
    }
    const folder = v['tickets.folder'] ? expandHome(v['tickets.folder']) : defaultFolder(v)
    const facts = handoffFacts(tr.id, configOf(io.env(), v).site, ticket, s.me, b)
    const repo = v['tickets.findRepo'] ? await findRepo(tr, ticket, folder, v) : null
    let cwd = repo ?? folder
    const run = roleSettings(v, role)
    const lines = factLines(facts, role !== Role.Work)
    const where = [repo ? `Repo: ${tilde(repo)}` : `Folder: ${tilde(folder)}`]
    const hub: string[] = []
    const guarded = run.sandbox && isCheckout(cwd)
    if (guarded || isRepo(cwd)) {
      const fresh = guarded && role === Role.Work ? `${ticket.key}-${slug(ticket.title)}` : null
      const tree = await ticketWorktree({ run: io.run, log, fetch: v['worktree.fetch'] }, cwd, ticket.key, fresh)
      if (!tree && guarded) return bad(t('tickets.notes.noBranch', { key: ticket.key, role: t(`tickets.roles.${role}`) }))
      if (tree && 'err' in tree) {
        if (guarded || role !== Role.Work) return bad(t('tickets.notes.startFailed', { key: ticket.key, err: t('agents.sandbox.worktreeFailed', { path: tilde(cwd), err: tree.err }) }))
        log.warn('ticket worktree lookup failed', { id: ticket.key, role, path: cwd, err: tree.err })
      } else if (tree) {
        where.push(`Worktree: ${tilde(tree.path)} (${tree.found ? 'existing' : 'new'} branch ${tree.branch})`)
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
      ...(run.skill === roleSkill(role) ? {} : { skill: run.skill }),
      sandbox: run.sandbox,
      url: ticket.url,
      lines: [...lines, ...where],
      hub,
      name: `${ticket.key}-${role === Role.Work ? '' : `${role}-`}${slug(ticket.title)}`.slice(0, 60),
    }
    const { err, name, jobId } = await spawnBg(spec, ticket.key)
    if (err) {
      const untrusted = /Workspace not trusted/i.test(err)
      return bad(untrusted ? t('tickets.notes.untrusted', { key: ticket.key, dir: tilde(cwd) }) : t('tickets.notes.startFailed', { key: ticket.key, err }))
    }
    s.links[ticket.key] = { ...s.links[ticket.key], [role]: { name, at: io.now(), ...(jobId ? { jobId } : {}) } }
    if (s.failed[ticket.key]?.role === role) delete s.failed[ticket.key]
    saveLinks()
    s.agents = io.agents() ?? s.agents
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
    setRules,
    checkMcp,
    url(key: string): string {
      const site = configOf(io.env(), io.settings()).site
      return site ? browseUrl(site, key) : ''
    },
    writer,
    busy: work.busy,
    settled: work.settled,
  }
}
