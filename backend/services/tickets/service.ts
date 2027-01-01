import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'

import type { Again } from '../../agents/holds.ts'
import { type TicketSpec, Role, launch, roleFact } from '../../agents/launch.ts'
import { locate } from '../../agents/locate.ts'
import { ticketWorktree } from '../../agents/worktree.ts'
import { pluginMissing } from '../../core/hub-skills.ts'
import { errorMessage } from '../../core/log.ts'
import { expandHome, tilde } from '../../core/paths.ts'
import { FOUND_WORKTREE } from '../../core/prompts/shared.ts'
import { BRANCH_LINE, FOLDER_LINE } from '../../core/prompts/ticket.ts'
import { updateStateFile } from '../../core/state-file.ts'
import { steadyClock } from '../../core/steady.ts'
import { t } from '../../core/text.ts'
import { workSet } from '../../core/work.ts'
import type { Settings } from '../../settings/catalog.ts'
import { JIRA_NEEDED } from '../../settings/env.ts'
import { defaultFolder } from '../../settings/settings.ts'
import { type BgStarted, BgWhatKind } from '../../agents/start.ts'
import { type Result, Tone, bad, ok, warn } from '../../core/result.ts'
import { type Link, type Links, type TicketsModel, CheckState, FetchState, agentsOf, isLinked, linksOf, mergeLinks, missing, relinked, rolesLinkedTo, takeBoard, ticketOf, waitLeft } from './board.ts'
import { ticketMoves } from './claim.ts'
import { type ContextChip, contextChips, contextLine } from './context.ts'
import { type Cache, readCache, readLinks } from './files.ts'
import type { TicketIcon } from '../../clients/jira/icons.ts'
import { isByPlace, leftSite, rulesByColumn, withColumnIds } from '../../clients/jira/columns.ts'
import { browseUrl, configOf, siteUrl } from '../../clients/jira/jira.ts'
import { siteHost } from '../../clients/jira/site.ts'
import { agentName, moveRefused } from './roles.ts'
import { CALLED_OFF, ruleStarts } from './rule-starts.ts'
import { type JiraTracker, type World, LINK_DAYS, isRepo, log, prefsOf, setupOf, writeJson } from './ticket-world.ts'
import { type Board, type BoardChoice, type Result as TrackerResult, type Ticket, type TicketWriter, type Tracker, Why, factLines, handoffFacts, scoutText } from '../../clients/jira/tracker.ts'
import { pickEnvironment, roleSettings, roleSkill } from '../settings/public.ts'

const DAY = 24 * 3600 * 1000
const ATLASSIAN_MCP = ['atlassian', 'plugin:atlassian:atlassian'] as const

export type TicketsService = {
  load: () => void
  agents: () => void
  check: () => Promise<Result>
  refresh: (o?: { fresh?: boolean; reconcile?: string[] }) => Promise<Result>
  boards: (query: string) => Promise<TrackerResult<BoardChoice[]>>
  pick: (board: BoardChoice) => Promise<Result>
  move: (key: string, columnId: string) => Promise<Result>
  start: (ticket: Ticket, role: Role, fix: boolean, context?: string, environmentId?: string, scope?: TicketSpec['scope']) => Promise<Result>
  chips: (key: string, role: Role) => ContextChip[]
  setLinks: (links: Record<string, Links>) => void
  relink: (key: string, role: Role, jobId: string) => void
  reopened: (from: string, jobId: string) => void
  checkMcp: (force?: boolean) => Promise<void>
  url: (key: string) => string
  icon: (path: string) => Promise<TrackerResult<TicketIcon>>
  writer: (board?: string) => TicketWriter | null
  tracker: () => Tracker
  site: () => string
  isStarting: (key: string, role: Role) => boolean
  busy: () => boolean
  settled: () => Promise<void>
}

export function ticketsService(s: TicketsModel, io: World): TicketsService {
  const passed = steadyClock(io.now)
  let client: { key: string; login: string; tracker: JiraTracker } | null = null
  let cloudFor = ''
  let meFor = ''
  let boardSite = ''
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
    const login = JSON.stringify([who, config.kind, createHash('sha256').update(config.token).digest('hex')])
    const key = JSON.stringify({ ...config, token: login })
    if (!client || client.key !== key)
      client = {
        key,
        login,
        tracker: io.tracker(config, () => {
          cloudFor = config.site
          saveCache()
        }),
      }
    return client.tracker
  }
  const siteNow = (): string => siteHost(configOf(io.env(), io.settings()).site)
  let mcp: Cache['mcp'] = null
  let writing: { tracker: JiraTracker; writers: Map<string, TicketWriter> } | null = null

  function writer(board = ''): TicketWriter | null {
    if (missing(s.setup).length || !io.writer) return null
    const tr = tracker()
    const config = configOf(io.env(), io.settings())
    const boardId = board || config.boardId
    if (writing?.tracker !== tr) writing = { tracker: tr, writers: new Map() }
    const made = writing.writers.get(boardId) ?? io.writer({ ...config, boardId }, () => tr.base())
    writing.writers.set(boardId, made)
    return made
  }

  function saveCache(): void {
    try {
      writeJson(io.cacheFile, { boardId: s.setup.board, board: s.board, fetchedAt: s.fetchedAt, me: s.me, mcp, cloudFor, meFor, boardSite } satisfies Cache)
    } catch (err) {
      log.warn('cache not written', { path: io.cacheFile, err: errorMessage(err) })
    }
  }

  function saveLinks(): void {
    const keep = io.now() - LINK_DAYS * DAY
    const listed = (io.isListed?.() ?? true) ? io.agents() : null
    const isListed = (link: Link) => !listed || listed.some(a => isLinked(a, link))
    try {
      s.links = updateStateFile({ file: io.linksFile, parse: linksOf, log }, onDisk => mergeLinks(onDisk, s.links, keep, isListed, io.now()))
    } catch (err) {
      log.warn('links not written', { path: io.linksFile, err: errorMessage(err) })
    }
  }

  function carryRules(cached: Board): void {
    try {
      const rules = rulesByColumn(io.settings().automations, cached)
      if (!rules) return
      io.setRules?.(rules)
      log.info('column rules carried over', { id: cached.id })
    } catch (err) {
      log.error('column rules not carried over', { id: cached.id, err: errorMessage(err) })
    }
  }

  function keptBoard(board: Board | null | undefined): Board | null {
    if (!board || !isByPlace(board)) return board ?? null
    carryRules(board)
    return withColumnIds(board)
  }

  function leaveSite(): void {
    const site = siteNow()
    if (!site || !boardSite || site === boardSite) return
    const id = io.settings()['jira.board']
    try {
      const rules = leftSite(io.settings().automations, boardSite)
      if (rules) io.setRules?.(rules)
      io.setSetting('jira.board', '')
      io.setSetting('jira.boardName', '')
    } catch (err) {
      log.error('board choice not cleared', { id, err: errorMessage(err) })
      return
    }
    boardSite = ''
    s.board = null
    s.fetchedAt = 0
    saveCache()
    log.info('board choice cleared', { id, why: 'another site' })
  }

  function load(): void {
    const c = readCache(io.cacheFile)
    const board = keptBoard(c?.board)
    boardSite = c?.boardSite || siteHost(c?.meFor?.split(' ')[0] ?? '')
    cloudFor = c?.cloudFor ?? ''
    meFor = c?.meFor ?? ''
    s.links = readLinks(io.linksFile)
    s.agents = io.agents() ?? []
    if (c?.mcp && io.now() - c.mcp.at < DAY) {
      mcp = c.mcp
      s.setup.mcp = c.mcp.ok
    }
    leaveSite()
    if (!io.settings()['jira.board']) s.setup = setupOf(io, s.setup.mcp)
    if (c && c.boardId === s.setup.board && board) {
      s.me = c.me
      takeBoard(s, board, c.fetchedAt)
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
    leaveSite()
    const fresh = setupOf(io, s.setup.mcp)
    const boardChanged = fresh.board !== s.setup.board
    s.setup = { ...fresh, check: boardChanged ? { state: CheckState.Idle } : s.setup.check }
    s.prefs = prefsOf(io.settings())
    if (boardChanged) {
      s.board = null
      s.fetchedAt = 0
    }
  }

  async function check(): Promise<Result> {
    reread()
    void checkMcp(true)
    const lacking = missing(s.setup)
    if (JIRA_NEEDED.some(k => !s.setup.env[k])) return warn(t('desktop.api.ticketsSetup', { missing: lacking.join(', ') }))
    s.setup.check = { state: CheckState.Running }
    const r = await tracker().me()
    if (!r.ok) {
      s.setup.check = { state: CheckState.Failed, why: r.why, err: r.err }
      log.warn('setup check failed', { why: r.why, err: r.err })
      return bad(r.err, r.why)
    }
    s.me = r.value
    s.setup.check = { state: CheckState.Ok, name: r.value.name }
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
    const wait = waitLeft(s.fetch, passed())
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
    const checking = !s.board && s.setup.check.state !== CheckState.Ok
    if (checking) s.setup.check = { state: CheckState.Running }
    if (checking || (fresh && !s.board)) void checkMcp(fresh)
    s.fetch = { ...s.fetch, state: FetchState.Loading }
    const keys = [...owed]
    owed.clear()
    for (let tries = 0; ; tries++) {
      if (tries && !s.setup.board) {
        s.fetch = { state: FetchState.Idle, at: io.now() }
        return ok('')
      }
      const tr = tracker()
      const login = client?.login
      let me: Awaited<ReturnType<JiraTracker['me']>> | null
      let r: Awaited<ReturnType<JiraTracker['board']>>
      try {
        ;[me, r] = await Promise.all([s.me ? null : tr.me(), tr.board({ fresh: fresh || tries > 0, reconcile: keys })])
      } catch (err) {
        log.error('board not read', { err: errorMessage(err) })
        r = { ok: false, why: Why.Failed, err: errorMessage(err) }
        me = null
      }
      tracker()
      if (client?.login !== login && tries < 3) {
        log.info('board read dropped', { id: s.setup.board, why: 'another login' })
        continue
      }
      if (me?.ok) s.me = me.value
      if (r.ok && s.setup.board && r.value.id !== s.setup.board && tries < 3) {
        log.info('board read dropped', { id: r.value.id, board: s.setup.board })
        continue
      }
      if (r.ok) {
        takeBoard(s, r.value, io.now())
        boardSite = siteNow() || boardSite
        rememberName(r.value.name)
        if (s.setup.check.state !== CheckState.Ok) s.setup.check = { state: CheckState.Ok, name: s.me?.name ?? '' }
        saveCache()
        return ok('')
      }
      s.fetch = { state: FetchState.Failed, why: r.why, err: r.err, retryAfter: r.retryAfter, at: passed() }
      if (!s.board && (checking || r.why === Why.Auth)) s.setup.check = { state: CheckState.Failed, why: r.why, err: r.err }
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
    boardSite = siteNow()
    log.info('board picked', { id: board.id, project: board.project })
    s.setup = { ...setupOf(io, s.setup.mcp), check: s.setup.check }
    rememberName(board.name)
    s.board = null
    s.fetchedAt = 0
    const joined = current
    let read = await (joined ?? refresh({ fresh: true }))
    if (joined && (s.board as Board | null)?.id !== board.id && read.tone === Tone.Bad) read = await refresh({ fresh: true })
    return read.tone === Tone.Bad ? read : ok(t('tickets.notes.boardPicked', { name: board.name }))
  }

  const moves = ticketMoves({ tracker, board: () => s.board, moving: s.moving, now: io.now, saved: saveCache, reread: key => void refresh({ reconcile: [key] }), log })

  async function move(key: string, columnId: string): Promise<Result> {
    const b = s.board
    const ticket = ticketOf(b, key)
    if (!b || !ticket) return bad(t('desktop.api.ticketGone'), 'not-found')
    const to = b.columns.find(c => c.id === columnId)
    if (!to) return bad(t('tickets.notes.noColumn', { key }), 'not-found')
    if (s.moving[key]) return warn(t('tickets.notes.moving', { key }))
    if (ticket.column === to.id) return ok('')
    const r = await moves.shift(ticket, to, b)
    if (r.ok) {
      void refresh({ reconcile: [key] })
      fire(key, to.id)
      return ok(t('tickets.notes.moved', { key, column: to.name }))
    }
    if (r.isUnsure || r.why === Why.Failed) void refresh({ reconcile: [key] })
    return bad(moveRefused(key, to.name, r), r.refused ?? r.why)
  }

  function spawnBg(spec: TicketSpec, key: string, title: string, isAuto: boolean, again: Again): Promise<BgStarted> {
    const what = { id: `${key}:${spec.role ?? Role.Work}`, kind: BgWhatKind.Agent, title, isAuto, again, fields: { model: spec.model, effort: spec.effort } }
    return io.start(launch(spec), spec.cwd, what)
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

  const { fire } = ruleStarts(s, io, { site: siteNow, standing: moves.standing, track: work.track, start: (ticket, rule, isWanted) => start(ticket, rule.role, rule.isFix, '', rule.env, rule.scope, true, isWanted) })

  function start(ticket: Ticket, role: Role, fix: boolean, context = '', environmentId = '', scope?: TicketSpec['scope'], isAuto = false, isWanted?: () => Promise<boolean>): Promise<Result> {
    const id = `${ticket.key}:${role}`
    const under = starting.get(id)
    if (under) return Promise.resolve({ ...warn(t('tickets.notes.starting', { key: ticket.key, role: t(`tickets.roles.${role}`) }), true), code: 'starting' })
    const p = work.track(startOnce(ticket, role, fix, context, environmentId, scope ?? io.settings()['tickets.review.scope'], isAuto, isWanted)).finally(() => starting.delete(id))
    starting.set(id, p)
    return p
  }

  async function startOnce(ticket: Ticket, role: Role, fix: boolean, context: string, environmentId: string, scope: NonNullable<TicketSpec['scope']>, isAuto: boolean, isWanted?: () => Promise<boolean>): Promise<Result> {
    if (!io.plugin()) return bad(pluginMissing())
    const picked = environmentId ? pickEnvironment(ticket.key, role, scope, environmentId, io) : null
    if (picked && 'isOk' in picked) return picked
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
    const run = roleSettings(v, role)
    const folder = v['tickets.folder'] ? expandHome(v['tickets.folder']) : defaultFolder(v)
    const repo = v['tickets.findRepo'] ? await findRepo(tr, ticket, folder, v) : null
    let cwd = repo ?? folder
    const where = [repo ? `Repo: ${tilde(repo)}` : `Folder: ${tilde(folder)}`]
    const hub: string[] = []
    if (isRepo(cwd)) {
      const tree = await ticketWorktree({ run: io.run, log, fetch: v['worktree.fetch'] }, cwd, ticket.key)
      if (tree && 'err' in tree) {
        if (role !== Role.Work) return bad(t('tickets.notes.startFailed', { key: ticket.key, err: t('agents.worktreeFailed', { path: tilde(cwd), err: tree.err }) }))
        log.warn('ticket worktree lookup failed', { id: ticket.key, role, path: cwd, err: tree.err })
      } else if (tree) {
        where.push(`Worktree: ${tilde(tree.path)} (existing branch ${tree.branch})`)
        if (tree.path !== realpathSync(cwd)) hub.push(FOUND_WORKTREE)
        cwd = tree.path
      }
    }
    if (!where.some(w => w.startsWith('Worktree:')) && (!repo || role === Role.Work)) hub.unshift(repo ? BRANCH_LINE : FOLDER_LINE)
    if (isWanted && !(await isWanted())) return bad('', CALLED_OFF)
    const now = s.board?.id === b.id ? s.board : b
    const live = ticketOf(now, ticket.key)
    const { notes, left } = role === Role.Work && live ? await moves.claim(live, s.me, now) : { notes: [], left: '' }
    if (picked) hub.push(picked.line)
    const lines = factLines(handoffFacts(tr.id, configOf(io.env(), v).site, live ?? ticket, now))
    const unopened = picked?.open()
    if (unopened) return unopened
    const spec: TicketSpec = {
      kind: 'ticket',
      key: ticket.key,
      ...(role === Role.Review ? { role, scope } : { role }),
      fix,
      coder: v['general.coder'],
      cwd,
      model: run.model,
      mode: run.mode,
      effort: run.effort,
      ...(run.skill === roleSkill(role) ? {} : { skill: run.skill }),
      url: ticket.url,
      lines: [...lines, roleFact(role), ...where, ...notes.map(n => `Note: ${n}`), ...[contextLine(context)].filter((x): x is string => !!x)],
      hub,
      env: picked?.env(),
      name: agentName(ticket),
    }
    const { err, name, jobId, refused } = await spawnBg(spec, ticket.key, `${ticket.key} ${t(`tickets.roles.${role}`)}: ${ticket.title}`, isAuto, () => start(ticket, role, fix, context, environmentId, scope, isAuto))
    if (err) {
      picked?.failed()
      return bad(refused ?? t('tickets.notes.startFailed', { key: ticket.key, err }))
    }
    picked?.started(jobId)
    s.links[ticket.key] = { ...s.links[ticket.key], [role]: { ...s.links[ticket.key]?.[role], name, at: io.now(), jobId: jobId || undefined } }
    if (s.failed[ticket.key]?.role === role) delete s.failed[ticket.key]
    saveLinks()
    s.agents = io.agents() ?? s.agents
    if (role === Role.Work) for (const ms of [30_000, 120_000]) io.later(() => void refresh({ reconcile: [ticket.key] }), ms)
    const what = { key: ticket.key, role: t(`tickets.roles.${role}`) }
    return { ...(left ? warn(t('tickets.notes.startedLeft', { ...what, why: left }), true) : ok(t('tickets.notes.started', what))), data: { name } }
  }

  function setLinks(links: Record<string, Links>): void {
    s.links = links
    saveLinks()
    s.agents = io.agents() ?? s.agents
  }

  function relink(key: string, role: Role, jobId: string): void {
    const links = relinked(s.links, key, role, jobId, io.now())
    if (!links) return
    if (s.failed[key]?.role === role) delete s.failed[key]
    setLinks(links)
  }

  return {
    load,
    agents(): void {
      s.agents = io.agents() ?? s.agents
    },
    check,
    refresh,
    boards: (query: string) => tracker().boards(query),
    pick,
    move,
    start,
    chips: (key, role) => contextChips(role, { agents: agentsOf(s, key), transcript: a => io.transcript?.(a) ?? null }),
    setLinks,
    relink,
    reopened(from, jobId): void {
      for (const { key, role } of rolesLinkedTo(s.links, from)) relink(key, role, jobId)
    },
    checkMcp,
    url(key: string): string {
      const site = configOf(io.env(), io.settings()).site
      return site ? browseUrl(site, key) : ''
    },
    icon: async path => (await io.icon?.(siteUrl(configOf(io.env(), io.settings()).site), path)) ?? { ok: false, why: Why.Missing, err: 'no icons here' },
    writer,
    tracker,
    site: siteNow,
    isStarting: (key, role) => starting.has(`${key}:${role}`),
    busy: work.busy,
    settled: work.settled,
  }
}
