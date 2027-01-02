import { basename, relative } from 'node:path'
import { text as asText } from '../core/coerce.ts'
import { CoderId, SESSION_WATCH } from './coders/coder.ts'
import * as text from '../core/text.ts'
import { load as settings } from '../settings/settings.ts'
import type { Proc } from '../core/procfs.ts'
import { isAfter } from '../core/steady.ts'
import type { Session } from './sessions.ts'
import type { Pane } from './panes.ts'
import type { Subagent } from './tail.ts'
import { typedPart } from '../settings/prompts.ts'
import { firstLine, gist, plain, promptLine, short } from './text.ts'
import { type Ended, type MonitorEvent, type Names, type ToolCall, type ToolInput, type Transcript, type TranscriptMonitor, Turn, runsOf } from './transcript.ts'
import { startedToDraft, startedToWatch } from './board.ts'
import { type AgentRole, roleOf } from './roles.ts'
import type { HookedId } from './coders/coder.ts'

export const AgentState = { Needs: 'needs', Working: 'working', Done: 'done', Idle: 'idle' } as const
export type AgentState = (typeof AgentState)[keyof typeof AgentState]
const Need = { Question: 'question', Permission: 'permission', Input: 'input' } as const
type Need = (typeof Need)[keyof typeof Need]
export const AgentKind = { Tab: 'tab', Bg: 'bg', Term: 'term' } as const
export type AgentKind = (typeof AgentKind)[keyof typeof AgentKind]
export const MonitorState = { Action: 'action', Watching: 'watching', Stale: 'stale', Ended: 'ended' } as const
export type MonitorState = (typeof MonitorState)[keyof typeof MonitorState]

export type Monitor = {
  key: string
  task: string
  description: string
  kind: string
  command: string
  state: MonitorState
  busy: boolean
  event: MonitorEvent | null
  startedAt: number
  ended: Ended | null
  history: MonitorRun[]
}

type MonitorRun = { task: string; startedAt: number; ended: Ended | null; events: MonitorEvent[] }

export type Review = { left: number; at: number }
export type ToReview = { id: string; formerIds?: readonly string[]; cwd: string; since: number; isMoving?: boolean }
export type ReviewChecker = {
  get(id: string): Review | null
  refresh(agents: readonly ToReview[], at: number): void
  settled(): Promise<void>
}

type LastWatch = { kind: string; command: string; event: MonitorEvent | null; endedAt: number; reason?: string }

export type Agent = {
  id: string
  formerIds?: readonly string[]
  pid: number
  kind: AgentKind
  title: string
  repo: string
  worktree: string
  cwd: string
  branch: string
  state: AgentState
  need: Need | null
  via: string
  cmd: string
  since: number
  stateSince: number
  startedAt?: number
  prompt: string
  ctx: number
  model: string
  jobId: string | null
  pane: Pane | null
  monitor: boolean
  watcher?: boolean
  draftWriter?: boolean
  role?: AgentRole
  monitors: Monitor[]
  lastWatch?: LastWatch
  stopped?: boolean
  isStarting?: boolean
  isFree?: boolean
  failed?: boolean
  cut?: boolean
  toReview?: number
  last?: Last
  recap?: string
  coder?: HookedId
}

export type Last = { who: 'you' | 'agent'; text: string }

export type Alive = (command: string, since: number) => boolean | null

const MORE_LINES = '⏎+'
const ARG_MOST = 120

const ARGS: Record<string, (i: ToolInput, path: (p: unknown) => string) => unknown> = {
  Bash: i => {
    const lines = asText(i.command).split('\n').filter(l => l.trim()).length
    if (lines < 2) return firstLine(i.command)
    const more = ` ${MORE_LINES}${lines - 1}`
    return `${short(firstLine(i.command), ARG_MOST - more.length)}${more}`
  },
  Read: (i, path) => path(i.file_path),
  Write: (i, path) => path(i.file_path),
  Edit: (i, path) => path(i.file_path),
  NotebookEdit: (i, path) => path(i.notebook_path),
  Grep: i => i.pattern,
  Glob: i => i.pattern,
  WebFetch: i => i.url,
  WebSearch: i => i.query,
  Agent: i => i.description,
  Task: i => i.description,
  Skill: i => i.skill,
  Monitor: i => i.description,
}

const ASK = 'AskUserQuestion'

export function toolParts(tool: Pick<ToolCall, 'name' | 'input'>, cwd = ''): { name: string; arg: string } {
  const i = tool.input
  if (tool.name === ASK) {
    const first: unknown = Array.isArray(i.questions) ? i.questions[0] : undefined
    return { name: ASK, arg: firstLine(typeof first === 'object' && first !== null && 'question' in first ? first.question : undefined) }
  }
  const path = (p: unknown): string => {
    if (!p || typeof p !== 'string') return ''
    const r = cwd ? relative(cwd, p) : p
    return r.startsWith('..') ? p : r
  }
  const name = tool.name.startsWith('mcp__') ? `${tool.name.split('__').pop()} (MCP)` : tool.name
  const arg = Object.hasOwn(ARGS, tool.name) ? ARGS[tool.name](i, path) : ''
  return { name, arg: arg ? short(firstLine(arg), ARG_MOST) : '' }
}

export function describeTool(tool: Pick<ToolCall, 'name' | 'input'> | null, cwd = ''): string {
  if (!tool) return ''
  const { name, arg } = toolParts(tool, cwd)
  return name === ASK ? `? ${arg}` : arg ? `${name}(${arg})` : name
}

const NEEDS_YOU = new Set(['failed', 'manual', 'stuck', 'conflict', 'conflicts', 'error', 'crash', 'auth', 'setup', 'blocked'])

export function monitorKind(command: string): string {
  if (/watch_pr\.py|dominus-watch-pr\b/.test(command)) return 'pr-babysit'
  if (/watch_logs\.py|dominus-watch-logs\b/.test(command)) return 'log-watcher'
  return basename(command.trim().split(/\s+/).find(w => !/^(python3?|node|bash|sh|-u)$/.test(w)) ?? 'monitor')
}

export function monitorProcess(procs: Proc[], sessionPid: number, command: string | null | undefined): Proc | null {
  const cmd = command ?? ''
  if (!sessionPid || !cmd) return null
  const evald = `eval '${cmd.replaceAll("'", `'"'"'`)}'`
  const runs = (line: string) => line.includes(evald) || line.trimEnd().endsWith(` -c ${cmd}`)
  const mine = procs.filter(p => p.ppid === sessionPid && runs(p.cmdline))
  return mine.sort((a, b) => b.start - a.start)[0] ?? null
}

export type Paired = { session: Session; viewer: Session | null }

export function pairParked(list: Session[]): Paired[] {
  const jobs = new Set(list.flatMap(s => (s.jobId ? [s.jobId] : [])))
  const viewers = new Map<string, Session>()
  for (const s of list) if (s.parkedJobId && jobs.has(s.parkedJobId)) viewers.set(s.parkedJobId, s)
  return list.flatMap((s): Paired[] => {
    if (!s.parkedJobId) return [{ session: s, viewer: (s.jobId && viewers.get(s.jobId)) || null }]
    if (jobs.has(s.parkedJobId)) return []
    return [{ session: { ...s, status: 'idle' }, viewer: null }]
  })
}

export function repoOf(cwd: string): { repo: string; worktree: string } {
  const m = cwd.match(/^(.*)\/\.claude\/worktrees\/([^/]+)/)
  return m ? { repo: basename(m[1]), worktree: m[2] } : { repo: basename(cwd), worktree: '' }
}

export const titleOf = (names: Names, prompt: string, given = ''): string =>
  names.custom || names.agent || given || names.ai || short(prompt, 60) || text.t('agents.cmd.newSession')

export const namedBy = (source: string | undefined): boolean => !!source && source !== 'derived' && source !== 'auto'

export type Named = { names: Names; prompt: string }

function nameOf(session: Session, t: Transcript, resumed: Named | null): string {
  const given = namedBy(session.nameSource) ? session.name : ''
  if (resumed) return titleOf(resumed.names, resumed.prompt, given)
  return titleOf(t.names, promptLine(t.prompt?.text), given)
}

type Asked = { tool: ToolCall; via: string }

const isAgentCall = (c: ToolCall): boolean => c.name === 'Agent' || c.name === 'Task'

function askingAbout(t: Transcript, subs: Subagent[] = [], started = 0): Asked | null {
  const live = (c: ToolCall): boolean => c.at >= started
  const calls: Asked[] = [
    ...t.tools.filter(c => live(c) && !isAgentCall(c)).map(tool => ({ tool, via: '' })),
    ...subs.flatMap(s => s.t.tools.filter(live).map(tool => ({ tool, via: s.description }))),
  ]
  if (calls.length) return calls.length === 1 ? calls[0] : null
  const agents = t.tools.filter(c => live(c) && isAgentCall(c))
  return agents.length === 1 ? { tool: agents[0], via: '' } : null
}

const Status = { Waiting: 'waiting', Busy: 'busy', Idle: 'idle' } as const
type Status = (typeof Status)[keyof typeof Status]
const statusOf = (session: Session): Status => (session.status === 'waiting' ? Status.Waiting : session.status === 'busy' ? Status.Busy : Status.Idle)

type Activity = { state: AgentState; need: Need | null; via: string; cmd: string; since: number; isFree?: boolean }

function waiting(session: Session, t: Transcript, subs: Subagent[], since: number): Activity {
  const asked = askingAbout(t, subs, session.startedAt)
  if (!asked) {
    const what = session.waitingFor ?? text.t('agents.cmd.inputNeeded')
    return { state: AgentState.Needs, need: Need.Input, via: '', cmd: text.t('agents.cmd.waiting', { what }), since }
  }
  if (asked.tool.name === ASK) return { state: AgentState.Needs, need: Need.Question, via: asked.via, cmd: describeTool(asked.tool), since }
  const cmd = text.t('agents.cmd.allow', { tool: describeTool(asked.tool, session.cwd) })
  return { state: AgentState.Needs, need: Need.Permission, via: asked.via, cmd, since }
}

const isAtWork = (s: Subagent, started: number): boolean => (s.pausedAt !== undefined && s.pausedAt >= started) || (s.t.turn.is !== Turn.Closed && s.t.turn.at >= started)

function working(session: Session, t: Transcript, subs: Subagent[], since: number): Activity {
  const started = session.startedAt ?? 0
  if (t.own.isOver && subs.some(s => isAtWork(s, started))) return { state: AgentState.Working, need: null, via: '', cmd: text.t('agents.cmd.subagents'), since: t.own.at, isFree: true }
  const tool = t.tools.find(c => c.at >= started)
  if (!tool) return { state: AgentState.Working, need: null, via: '', cmd: text.t('agents.cmd.thinking'), since }
  return { state: AgentState.Working, need: null, via: '', cmd: describeTool(tool, session.cwd), since: tool.at }
}

function resting(t: Transcript, reviewedAt: number, since: number, review: Review | null, now: number): Activity {
  const isNewer = (than: number): boolean => isAfter(t.turnEndAt, than, now)
  const finished = t.turnEndAt !== 0 && !isAfter(t.prompt?.at ?? 0, t.turnEndAt, now)
  const cmd = plain(t.reply?.text) || (t.prompt ? `> ${promptLine(t.prompt.text)}` : text.t('agents.cmd.newSession'))
  const done = finished && (review ? review.left > 0 || (isNewer(reviewedAt) && isNewer(review.at)) : isNewer(reviewedAt))
  return { state: done ? AgentState.Done : AgentState.Idle, need: null, via: '', cmd, since: finished ? t.turnEndAt : since }
}

type Shown = { m: TranscriptMonitor; ended: Ended | null }

function latestMonitors(monitors: Shown[], now: number): Shown[] {
  const latest = new Map<string, Shown>()
  const better = (a: Shown, b: Shown): boolean => (!a.ended && Boolean(b.ended)) || (!a.ended === !b.ended && isAfter(a.m.at, b.m.at, now))
  for (const s of monitors) {
    const prev = latest.get(s.m.description)
    if (!prev || better(s, prev)) latest.set(s.m.description, s)
  }
  return [...latest.values()]
}

type MonitorContext = { session: Session; status: Status; state: AgentState; reviewedAt: number; alive: Alive; stopped: Set<string>; now: number }

function monitorState(m: TranscriptMonitor, event: MonitorEvent | null, ended: Ended | null, context: MonitorContext): MonitorState {
  if (ended) return MonitorState.Ended
  if (context.state === AgentState.Needs) return MonitorState.Action
  if (context.status === Status.Idle && event && NEEDS_YOU.has(event.tag) && isAfter(event.at, context.reviewedAt, context.now)) return MonitorState.Action
  return context.alive(m.command, m.runningAt) === false ? MonitorState.Stale : MonitorState.Watching
}

function sessionMonitors(t: Transcript, context: MonitorContext): Monitor[] {
  const started = context.session.startedAt ?? 0
  const endedFor = settings()['hub.endedFor'] * 60 * 1000
  const endedOf = (m: TranscriptMonitor): Ended | null => m.ended ?? (m.at < started ? { reason: 'restarted', at: started } : null)
  const shown = Object.values(t.monitors).flatMap((m): Shown[] => {
    const ended = endedOf(m)
    if (context.stopped.has(m.task) || ended?.reason === 'stopped') return []
    if (ended && context.now - ended.at > endedFor) return []
    return [{ m, ended }]
  })
  const out: Monitor[] = []
  for (const { m, ended } of latestMonitors(shown, context.now)) {
    const event = m.events.at(-1) ?? null
    out.push({
      key: `${context.session.sessionId}:${m.task}`,
      task: m.task,
      description: m.description,
      kind: monitorKind(m.command),
      command: m.command,
      state: monitorState(m, event, ended, context),
      busy: context.status === Status.Busy,
      event,
      startedAt: m.at,
      ended,
      history: historyOf(runsOf(t, m.description), endedOf),
    })
  }
  return out
}

function lastWatchOf(t: Transcript, now: number): LastWatch | null {
  const last = Object.values(t.monitors).reduce<TranscriptMonitor | null>((m, x) => (!m || !isAfter(m.at, x.at, now) ? x : m), null)
  return last && { kind: monitorKind(last.command), command: last.command, event: last.events.at(-1) ?? null, endedAt: last.ended?.at ?? last.at, ...(last.ended ? { reason: last.ended.reason } : {}) }
}

function historyOf(runs: TranscriptMonitor[], endedOf: (m: TranscriptMonitor) => Ended | null): MonitorRun[] {
  let room = settings()['hub.maxEvents']
  const out: MonitorRun[] = []
  for (const m of [...runs].reverse()) {
    if (room <= 0) break
    const events = m.events.slice(-room)
    room -= events.length
    out.unshift({ task: m.task, startedAt: m.at, ended: endedOf(m), events })
  }
  return out
}

export const wasCut = (t: Pick<Transcript, 'turn'>, startedAt: number, now: number): boolean => t.turn.is === Turn.Lost || (t.turn.is === Turn.Open && isAfter(startedAt, t.turn.at, now))

export type ClassifyInput = {
  session: Session
  t: Transcript
  launched?: string
  resumed?: Named | null
  recorded?: AgentRole | null
  subs?: Subagent[]
  pane?: Pane | null
  reviewedAt?: number
  review?: Review | null
  alive?: Alive
  stopped?: Set<string>
  now?: number
}

export function classify({ session, t, launched = '', resumed = null, recorded = null, subs = [], pane = null, reviewedAt = 0, review = null, alive = () => null, stopped = new Set(), now = Date.now() }: ClassifyInput): Agent {
  const { repo, worktree } = repoOf(session.cwd)
  const status = statusOf(session)
  const statusSince = session.statusUpdatedAt ?? session.startedAt ?? 0
  const stateSince = status === Status.Busy ? Math.max(statusSince, t.own.at) : statusSince
  const act =
    status === Status.Waiting ? waiting(session, t, subs, stateSince) : status === Status.Busy ? working(session, t, subs, stateSince) : resting(t, reviewedAt, stateSince, review, now)
  const monitors = sessionMonitors(t, { session, status, state: act.state, reviewedAt, alive, stopped, now })
  const bg = session.kind === 'bg' || session.kind === 'background'
  const start = t.startPrompt?.text ?? launched
  const watcher = startedToWatch(start)
  if (watcher && !monitors.length && session.coder === CoderId.Antigravity && !stopped.has(SESSION_WATCH)) {
    const kind = start.includes('log-watcher') || start.startsWith('Dominus log watcher') ? 'log-watcher' : 'pr-babysit'
    const first = start.split('\n')[0] ?? ''
    const target = first.match(/^\/\S+\s+(.+)/)?.[1] ?? first
    monitors.push({
      key: `${session.sessionId}:${SESSION_WATCH}`,
      task: SESSION_WATCH,
      description: target || session.name || kind,
      kind,
      command: '',
      state: act.state === AgentState.Needs ? MonitorState.Action : MonitorState.Watching,
      busy: status === Status.Busy,
      event: null,
      startedAt: session.startedAt ?? now,
      ended: null,
      history: [],
    })
  }
  const role = roleOf(recorded, start)
  const lastWatch = watcher ? lastWatchOf(t, now) : null
  return {
    id: session.sessionId,
    pid: session.pid,
    kind: pane ? AgentKind.Tab : bg ? AgentKind.Bg : AgentKind.Term,
    title: nameOf(session, t, resumed),
    repo,
    worktree,
    cwd: session.cwd,
    branch: t.branch,
    state: act.state,
    need: act.need,
    via: act.via,
    cmd: act.cmd,
    since: act.since,
    stateSince,
    ...(session.startedAt ? { startedAt: session.startedAt } : {}),
    prompt: promptLine(watcher ? start : t.prompt?.text),
    ctx: t.ctx,
    model: t.model,
    jobId: session.jobId ?? null,
    pane,
    monitor: monitors.some(m => m.state !== MonitorState.Ended),
    watcher,
    draftWriter: startedToDraft(t.startPrompt?.text),
    ...(role ? { role } : {}),
    ...(session.coder ? { coder: session.coder } : {}),
    ...(session.isStarting ? { isStarting: true } : {}),
    ...(act.isFree ? { isFree: true } : {}),
    monitors,
    ...(lastWatch ? { lastWatch } : {}),
    ...(status === Status.Idle && wasCut(t, session.processStartedAt ?? session.startedAt ?? 0, now) ? { cut: true } : {}),
    ...(act.state === AgentState.Done && review?.left ? { toReview: review.left } : {}),
    ...lastOf(t, now),
  }
}

export function lastSaid({ prompt, reply }: Transcript, now = Date.now()): Last | null {
  if (reply && (!prompt || !isAfter(prompt.at, reply.at, now))) return { who: 'agent', text: reply.text }
  return prompt && { who: 'you', text: typedPart(prompt.text).trim() || prompt.text }
}

function lastOf(t: Transcript, now: number): { last?: Last; recap?: string } {
  const { prompt, reply, recap } = t
  const said = lastSaid(t, now)
  const text = gist(said?.text)
  const fresh = recap && recap.at >= Math.max(prompt?.at ?? 0, reply?.at ?? 0) ? gist(recap.text) : ''
  return { ...(said && text ? { last: { who: said.who, text } } : {}), ...(fresh ? { recap: fresh } : {}) }
}
