// Everything the Tickets popup does to the world: reading .env and Settings,
// fetching the board, the cache, opening a ticket, starting its agent and
// going to it. ticketsEffects() takes the world, so tests hand it fakes.

import { type ChildProcess, type SpawnOptions, type SpawnSyncReturns, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { readState } from '../../agents/client.ts'
import type { Agent } from '../../agents/classify.ts'
import { type TicketSpec, launch } from '../../agents/launch.ts'
import { ROLES, Role, slug } from '../../agents/launch.ts'
import { locate } from '../../agents/locate.ts'
import { pluginInstalled, pluginMissing } from '../../core/hub-skills.ts'
import { isRecord, readJsonFile } from '../../core/json.ts'
import { workSet } from '../../core/work.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { bin, claudeBin, expandHome, tilde } from '../../core/paths.ts'
import { type Runner, run } from '../../core/proc.ts'
import { t } from '../../core/text.ts'
import { defaultFolder, load as loadSettings, set as setSetting, settingsFile } from '../../settings/settings.ts'
import type { Settings } from '../../settings/catalog.ts'
import { type Reachable, type Shown, go } from '../../services/navigate.ts'
import { JIRA_NEEDED, type JiraKey, envFile, envSet, readEnv } from '../../settings/env.ts'
import { type FetchLike, type JiraConfig, jiraClient, trimSite } from './jira.ts'
import { type Act, type Link, type Links, type Prefs, type Setup, type TicketsState, mergeLinks, missing, screenFor, setBoard, waitLeft } from './state.ts'
import { type Board, type BoardChoice, type Person, type Ticket, type Tracker, factLines, handoffFacts, isBoard, scoutText } from './tracker.ts'
import { startInBackground } from '../../services/launch.ts'
import { editorCommand } from '../shared/editor.ts'
import { openLink } from '../shared/links.ts'
import { updateStateFile, writeStateFile } from '../shared/state-file.ts'

const log = logger('tickets')

export const ticketsDir = (): string => join(dirname(settingsFile()), 'tickets')

export type JiraTracker = Tracker & { base(): Promise<string> }

export type World = {
  env: () => Record<string, string>
  envSet: () => Record<JiraKey, boolean>
  envFile: string
  settings: () => Settings
  setSetting: (key: 'jira.board' | 'jira.team' | 'jira.cloudId', value: string) => void
  tracker: (config: JiraConfig) => JiraTracker
  run: Runner
  spawn: (cmd: string, args: readonly string[], opts: SpawnOptions) => ChildProcess
  agents: () => Agent[] | null
  go: (a: Reachable, layout: string) => Promise<Shown>
  claude: () => string
  plugin: () => boolean
  cacheFile: string
  linksFile: string
  now: () => number
  later: (fn: () => void, ms: number) => void
}

// outside runs a program on the whole terminal ($EDITOR on .env).
export type ViewIo = { draw: () => void; quit: () => void; outside: (cmd: string, args: string[]) => SpawnSyncReturns<Buffer> }
export type Where = { client: string; layout: string }


export const world = (runner: Runner = run): World => ({
  env: () => readEnv(),
  envSet: () => envSet(),
  envFile: envFile(),
  settings: loadSettings,
  setSetting: (key, value) => setSetting(key, value),
  tracker: config => jiraClient({ config, fetch: fetch as unknown as FetchLike, log, onCloudId: id => setSetting('jira.cloudId', id) }),
  run: runner,
  spawn,
  agents: () => readState()?.agents ?? null,
  go,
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

// What the popup keeps between openings: the last board, for the board it was,
// and when the MCP was last found.
export type Cache = { boardId: string; board: Board | null; fetchedAt: number; me: Person | null; mcp: { ok: boolean; at: number } | null }

export function readCache(file: string): Cache | null {
  const v = readJson(file)
  if (!isRecord(v) || typeof v.boardId !== 'string') return null
  const board = isBoard(v.board) ? v.board : null
  const me = isRecord(v.me) && typeof v.me.id === 'string' ? (v.me as Person) : null
  const mcp = isRecord(v.mcp) && typeof v.mcp.ok === 'boolean' && typeof v.mcp.at === 'number' ? { ok: v.mcp.ok, at: v.mcp.at } : null
  return { boardId: v.boardId, board, fetchedAt: typeof v.fetchedAt === 'number' ? v.fetchedAt : 0, me, mcp }
}

const isLink = (v: unknown): v is Link => isRecord(v) && typeof v.name === 'string' && typeof v.at === 'number'

// Each ticket's agents by role. A link on its own, as the popup kept them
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

// A ticket's link is kept 30 days after its agent started.
const LINK_DAYS = 30

// The Settings › Tickets rows each role's agent starts with.
export function roleSettings(v: Settings, role: Role): { model: string; mode: string; effort: string; sandbox: boolean } {
  const rows = role === Role.Review ? 'tickets.review' : role === Role.Test ? 'tickets.test' : 'tickets.handoff'
  return { model: v[`${rows}.model`], mode: v[`${rows}.mode`], effort: v[`${rows}.effort`], sandbox: v[`${rows}.sandbox`] }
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

// ------------------------------------------------------------ the effects

export function ticketsEffects(s: TicketsState, io: World & ViewIo, where: Where) {
  // One client while the config stays the same, so it keeps its cached
  // columns, sprint and cloud id between refreshes.
  let client: { key: string; tracker: JiraTracker } | null = null
  function tracker(): JiraTracker {
    const config = configOf(io.env(), io.settings())
    // A digest, not the length: a fixed token is often as long as the old one.
    const key = JSON.stringify({ ...config, token: createHash('sha256').update(config.token).digest('hex') })
    if (!client || client.key !== key) client = { key, tracker: io.tracker(config) }
    return client.tracker
  }
  let mcp: Cache['mcp'] = null

  function saveCache(): void {
    try {
      writeJson(io.cacheFile, { boardId: s.setup.board, board: s.board, fetchedAt: s.fetchedAt, me: s.me, mcp } satisfies Cache)
    } catch (err) {
      log.warn('cache not written', { path: io.cacheFile, err: errorMessage(err) })
    }
  }

  // Read again and merged under the file's lock: another Tickets popup may
  // have linked an agent since this one opened.
  function saveLinks(): void {
    const keep = io.now() - LINK_DAYS * DAY
    try {
      s.links = updateStateFile({ file: io.linksFile, parse: linksOf, log }, onDisk => mergeLinks(onDisk, s.links, keep))
    } catch (err) {
      log.warn('links not written', { path: io.linksFile, err: errorMessage(err) })
    }
  }

  function load(): void {
    const c = readCache(io.cacheFile)
    s.links = readLinks(io.linksFile)
    s.agents = io.agents() ?? []
    if (c?.mcp && io.now() - c.mcp.at < DAY) {
      mcp = c.mcp
      s.setup.mcp = c.mcp.ok
    }
    if (c && c.boardId === s.setup.board && c.board) {
      s.me = c.me
      setBoard(s, c.board, c.fetchedAt)
    }
    s.screen = screenFor(s)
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
    io.draw()
  }

  // Settings or .env may have changed while the popup was closed or $EDITOR
  // was open.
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

  // The setup screen's r: .env and Settings read again, then one /myself call
  // once the three .env values are there.
  async function check(): Promise<void> {
    reread()
    void checkMcp()
    const e = s.setup.env
    if (JIRA_NEEDED.some(k => !e[k])) {
      s.screen = screenFor(s)
      return io.draw()
    }
    s.setup.check = { state: 'running' }
    s.screen = screenFor(s)
    io.draw()
    const r = await tracker().me()
    if (r.ok) {
      s.me = r.value
      s.setup.check = { state: 'ok', name: r.value.name }
      log.info('setup checked', { ok: true })
    } else {
      s.setup.check = { state: 'failed', why: r.why, err: r.err }
      log.warn('setup check failed', { why: r.why, err: r.err })
    }
    s.screen = screenFor(s)
    io.draw()
    // A passed check opens the board, which would otherwise wait for the
    // next timed refresh.
    if (s.screen === 'board') await refresh()
  }

  let busy = false
  // Tickets to reconcile that were asked for while Jira said to wait or a
  // fetch ran. Dropped, a worker's own write could stay unseen until the
  // next one.
  const owed = new Set<string>()
  let owedLater = false
  async function refresh({ fresh = false, reconcile = [] as string[] } = {}): Promise<void> {
    for (const key of reconcile) owed.add(key)
    if (busy) return
    // Jira said how long to wait: nothing is asked of it until then, polled
    // or pressed for. The screen is set even so: a board just picked leaves
    // the picker for it.
    const wait = waitLeft(s.fetch, io.now())
    if (wait) {
      if (fresh) s.note = { text: t('tickets.notes.waiting', { secs: Math.ceil(wait / 1000) }), tone: 'warn' }
      s.screen = screenFor(s)
      if (owed.size && !owedLater) {
        owedLater = true
        io.later(() => {
          owedLater = false
          void refresh()
        }, wait)
      }
      return io.draw()
    }
    reread()
    if (missing(s.setup).length && !s.board) {
      s.screen = 'setup'
      return
    }
    busy = true
    // With no board yet and no check passed, this fetch is the check: the
    // board call asks who you are too, so it saves a round trip to Jira.
    const checking = !s.board && s.setup.check.state !== 'ok'
    if (checking) {
      s.setup.check = { state: 'running' }
      void checkMcp()
    }
    s.fetch = { ...s.fetch, state: 'loading' }
    s.screen = screenFor(s)
    io.draw()
    const keys = [...owed]
    owed.clear()
    let failed = false
    try {
      const tr = tracker()
      const [me, r] = await Promise.all([s.me ? null : tr.me(), tr.board({ fresh, reconcile: keys })])
      if (me?.ok) s.me = me.value
      if (r.ok) {
        setBoard(s, r.value, io.now())
        if (s.setup.check.state !== 'ok') s.setup.check = { state: 'ok', name: s.me?.name ?? '' }
        saveCache()
      } else {
        failed = true
        s.fetch = { state: 'failed', why: r.why, err: r.err, retryAfter: r.retryAfter, at: io.now() }
        if (!s.board && (checking || r.why === 'auth')) s.setup.check = { state: 'failed', why: r.why, err: r.err }
      }
    } finally {
      busy = false
      s.screen = screenFor(s)
      io.draw()
    }
    // Asked for during the fetch: one more goes now. A failed fetch's keys
    // wait for the next one, rather than asking again at once.
    const again = owed.size > 0
    if (failed) for (const key of keys) owed.add(key)
    if (again) await refresh()
  }

  async function search(query: string): Promise<void> {
    const r = await tracker().boards(query)
    const p = s.picker
    if (!p || p.searched !== query) return
    if (r.ok) Object.assign(p, { state: 'ok', boards: r.value, sel: 0, err: undefined, why: undefined })
    else Object.assign(p, { state: 'failed', boards: [], err: r.err, why: r.why })
    io.draw()
  }

  function pick(board: BoardChoice, query: string): void {
    try {
      io.setSetting('jira.board', board.id)
      if (!s.setup.team) io.setSetting('jira.team', query || board.name)
    } catch (err) {
      log.error('board not saved', { id: board.id, err: errorMessage(err) })
      s.note = { text: t('tickets.notes.notSaved', { err: errorMessage(err) }), tone: 'bad' }
      return
    }
    log.info('board picked', { id: board.id, project: board.project })
    // Taken in now, so refresh doesn't read the pick as a board changed
    // behind its back, reset the check and leave the board unfetched.
    s.setup = { ...setupOf(io, s.setup.mcp), check: s.setup.check }
    s.picker = null
    s.board = null
    s.fetchedAt = 0
    s.firstCol = 0
    s.note = { text: t('tickets.notes.boardPicked', { name: board.name }), tone: 'ok' }
    void refresh({ fresh: true })
  }

  function open(url: string, key: string): void {
    const opened = () => {
      s.note = { text: t('tickets.notes.opened', { key }), tone: 'ok' }
    }
    const failed = () => {
      s.note = { text: t('tickets.notes.noOpener'), tone: 'bad' }
      io.draw()
    }
    openLink({ spawn: io.spawn, log, opened, failed }, url, { id: key })
  }

  // '' once the agent runs, or what went wrong.
  function spawnBg(spec: TicketSpec, key: string): Promise<{ err: string; name: string }> {
    const what = { id: key, kind: 'agent' as const, fields: { model: spec.model, effort: spec.effort } }
    return startInBackground({ spawn: io.spawn, claude: io.claude(), log, now: io.now }, launch(spec), spec.cwd, what)
  }

  // The repo the ticket belongs in, so its agent's sandbox covers that repo
  // alone. null when the finder isn't sure: the agent then starts in the
  // folder and looks itself.
  async function findRepo(tr: Tracker, ticket: Ticket, folder: string, v: Settings): Promise<string | null> {
    s.note = { text: t('tickets.notes.findingRepo', { key: ticket.key }), tone: 'working' }
    io.draw()
    const more = await tr.details(ticket.key)
    const opts = { model: v['locate.model'], effort: v['locate.effort'], timeoutSecs: v['locate.timeoutSecs'], depth: v['locate.depth'] }
    const found = await locate({ id: ticket.key, work: scoutText(ticket, more.ok ? more.value : null), root: folder }, opts, io.claude(), io.run, io.now)
    return found.ok && found.sure ? found.repo : null
  }

  // A role on a ticket being started: finding its repo and starting Claude
  // take a while, and pressing its key again meanwhile must not start another.
  const starting = new Set<string>()
  // Starting agents, which closing the popup waits for.
  const work = workSet()

  async function startAgent(ticket: Ticket, role: Role, fix: boolean): Promise<void> {
    const id = `${ticket.key}:${role}`
    if (starting.has(id)) {
      s.note = { text: t('tickets.notes.starting', { key: ticket.key, role: t(`tickets.roles.${role}`) }), tone: 'working' }
      return io.draw()
    }
    starting.add(id)
    try {
      await work.track(startOnce(ticket, role, fix))
    } finally {
      starting.delete(id)
    }
  }

  async function startOnce(ticket: Ticket, role: Role, fix: boolean): Promise<void> {
    if (!io.plugin()) {
      s.note = { text: pluginMissing(), tone: 'bad' }
      return
    }
    const b = s.board
    if (!b) return
    const tr = tracker()
    if (!s.me) {
      const me = await tr.me()
      if (!me.ok) {
        s.note = { text: t('tickets.notes.noMe', { err: me.err }), tone: 'bad' }
        return io.draw()
      }
      s.me = me.value
    }
    const v = io.settings()
    const folder = v['tickets.folder'] ? expandHome(v['tickets.folder']) : defaultFolder(v)
    const facts = handoffFacts(tr.id, configOf(io.env(), v).site, ticket, s.me, b)
    const repo = v['tickets.findRepo'] ? await findRepo(tr, ticket, folder, v) : null
    const cwd = repo ?? folder
    const run = roleSettings(v, role)
    const lines = factLines(facts, role !== Role.Work)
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
      lines: [...lines, repo ? `Repo: ${tilde(repo)}` : `Folder: ${tilde(folder)}`],
      // The worker keeps the name it always had, so its card finds it.
      name: `${ticket.key}-${role === Role.Work ? '' : `${role}-`}${slug(ticket.title)}`.slice(0, 60),
    }
    s.note = { text: t('tickets.notes.starting', { key: ticket.key, role: t(`tickets.roles.${role}`) }), tone: 'working' }
    io.draw()
    const { err, name } = await spawnBg(spec, ticket.key)
    if (err) {
      // Trusting a folder doesn't cover the git repos inside it, so the
      // first agent in a repo the finder picked can meet this.
      const untrusted = /Workspace not trusted/i.test(err)
      const why = untrusted ? t('tickets.notes.untrusted', { key: ticket.key, dir: tilde(cwd) }) : t('tickets.notes.startFailed', { key: ticket.key, err })
      s.note = { text: why, tone: 'bad' }
      return io.draw()
    }
    s.links[ticket.key] = { ...s.links[ticket.key], [role]: { name, at: io.now() } }
    saveLinks()
    s.agents = io.agents() ?? s.agents
    s.note = { text: t('tickets.notes.started', { key: ticket.key, role: t(`tickets.roles.${role}`) }), tone: 'working' }
    io.draw()
    // A worker assigns and moves the ticket through the MCP; search lags a
    // write, so these ask Jira to reconcile it. The others write nothing.
    if (role !== Role.Work) return
    const key = ticket.key
    for (const ms of [30_000, 120_000]) io.later(() => void refresh({ reconcile: [key] }), ms)
  }

  async function goTo(agent: Agent, key: string): Promise<void> {
    const shown = await io.go(agent, where.layout)
    log.info('agent opened', { id: key, ok: shown.ok })
    if (shown.ok) return io.quit()
    s.note = { text: shown.message || t('tickets.notes.notOpened'), tone: 'bad' }
    io.draw()
  }

  // Settings can't open over this popup (tmux has one popup a client), so it
  // opens once this one has closed.
  function settings(): void {
    const script = bin('ghostty-settings')
    const child = io.spawn('sh', ['-c', 'sleep 0.3; exec "$0" "$1" tickets', script, where.client], { detached: true, stdio: 'ignore' })
    child.on('error', err => log.warn('settings not opened', { err: err.message }))
    child.unref()
    log.info('settings asked', { client: where.client })
    io.quit()
  }

  // .env from its example when there's none yet, kept to you alone.
  function editEnv(): void {
    const file = io.envFile
    try {
      const example = join(dirname(file), '.env.example')
      if (!existsSync(file) && existsSync(example)) {
        copyFileSync(example, file)
        chmodSync(file, 0o600)
      }
    } catch (err) {
      log.warn('env not copied', { path: file, err: errorMessage(err) })
    }
    const { editor, cmd, args } = editorCommand(file)
    const r = io.outside(cmd, args)
    if (r.error || r.status !== 0) {
      log.warn('editor not run', { cmd: [editor], exit: r.status, err: r.error?.message })
      s.note = { text: t('tickets.notes.noEditor', { editor }), tone: 'bad' }
    }
    void check()
  }

  return {
    load,
    check,
    refresh,
    checkMcp,
    busy: work.busy,
    settled: work.settled,
    agents(): void {
      const a = io.agents()
      if (a) s.agents = a
    },
    async run(act: Act | null): Promise<void> {
      if (!act) return
      switch (act.do) {
        case 'open':
          return open(act.url, act.key)
        case 'start':
          return startAgent(act.ticket, act.role, act.fix)
        case 'go':
          return goTo(act.agent, act.key)
        case 'refresh':
          return refresh({ fresh: true })
        case 'settings':
          return settings()
        case 'env':
          return editEnv()
        case 'check':
          return check()
        case 'search':
          return search(act.query)
        case 'pick':
          return pick(act.board, act.query)
        case 'quit':
          return io.quit()
      }
    },
  }
}
