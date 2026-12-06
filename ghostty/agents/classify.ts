// One agent per Claude session, from its session file
// (~/.claude/sessions/<pid>.json) and its folded transcript (transcript.ts).
// Nothing here touches the world but Settings; the caller passes in the pane,
// the clock and whether a command still runs.

import { basename, relative } from 'node:path'
import * as text from '../core/text.ts'
import { load as settings } from '../settings/settings.ts'
import type { SettingKey } from '../settings/catalog.ts'
import type { Proc } from '../core/procfs.ts'
import type { Session } from './sessions.ts'
import type { Pane } from './panes.ts'
import type { Subagent } from './tail.ts'
import { firstLine, plain, promptLine, short } from './text.ts'
import type { Ended, MonitorEvent, Names, ToolCall, ToolInput, Transcript, TranscriptMonitor } from './transcript.ts'
import { startedToWatch } from './board.ts'

// tui/palette.ts STATE has a glyph for each.
export type AgentState = 'needs' | 'working' | 'done' | 'idle'
export type Need = 'question' | 'permission' | 'input' | 'monitor'
// term: a session in some other terminal.
export type AgentKind = 'tab' | 'bg' | 'term'
// tui/palette.ts MONITOR has a glyph for each.
export type MonitorState = 'action' | 'watching' | 'stale' | 'ended'

export type Monitor = {
  // <session id>:<task id>
  key: string
  task: string
  description: string
  // pr-babysit, pipeline-watch, log-watcher, or the command's program
  kind: string
  command: string
  state: MonitorState
  // whether its session is busy
  busy: boolean
  event: MonitorEvent | null
  startedAt: number
  ended: Ended | null
}

// How many of the files an agent changed aren't marked Viewed as they are
// now, and when its marks last changed (services/review.ts reads them).
export type Review = { left: number; at: number }
// A finished agent to read, with when its turn ended.
export type ToReview = { id: string; cwd: string; since: number }
export type ReviewChecker = {
  // The last answer, null before the first or when its folder couldn't be read.
  get(id: string): Review | null
  // Reads the ones due, in the background; a pass still running is let finish.
  refresh(agents: readonly ToReview[], at: number): void
  // The pass in flight, if any, for a test to wait on.
  settled(): Promise<void>
}

export type Agent = {
  id: string
  pid: number
  kind: AgentKind
  title: string
  repo: string
  worktree: string
  cwd: string
  branch: string
  state: AgentState
  need: Need | null
  // The subagent asking, by its description, when it isn't the session.
  via: string
  cmd: string
  // When the current tool started, or the state did.
  since: number
  stateSince: number
  prompt: string
  ctx: number
  model: string
  jobId: string | null
  pane: Pane | null
  // Watching something, so it lives in the monitors strip.
  // A monitor of its own is running now.
  monitor: boolean
  // Started to watch something (a pr-babysit, a pipeline-watch), whatever
  // it's doing now.
  watcher?: boolean
  monitors: Monitor[]
  // A background agent with no process (agents/stopped.ts), in Idle until
  // it's restarted.
  stopped?: boolean
  // Stopped because it died mid-turn: `claude stop` leaves such a job as it
  // is, so closing it takes `claude rm` (services/agents.ts close).
  failed?: boolean
  // In Done with this many changed files not yet marked Viewed.
  toReview?: number
}

// null when unknown: a process list from before `since` can't have seen it.
export type Alive = (command: string, since: number) => boolean | null

// What a Bash command of several lines ends in: "Bash(cd x ⏎+2)".
export const MORE_LINES = '⏎+'
// The most of a tool call's argument a card shows.
const ARG_MOST = 120

// A tool call as one line, the way Claude Code prints it: Bash(npm test).
const ARGS: Record<string, (i: ToolInput, path: (p: unknown) => string) => unknown> = {
  // More lines than the first say so (MORE_LINES): the card shows the
  // first, and a and d won't answer what it doesn't show (permission.ts).
  Bash: i => {
    const lines = String(i.command ?? '').split('\n').filter(l => l.trim()).length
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

export function describeTool(tool: Pick<ToolCall, 'name' | 'input'> | null, cwd = ''): string {
  if (!tool) return ''
  const i = tool.input
  if (tool.name === 'AskUserQuestion') {
    const first: unknown = Array.isArray(i.questions) ? i.questions[0] : undefined
    return `? ${firstLine(typeof first === 'object' && first !== null && 'question' in first ? first.question : undefined)}`
  }
  const path = (p: unknown): string => {
    if (!p || typeof p !== 'string') return ''
    const r = cwd ? relative(cwd, p) : p
    return r.startsWith('..') ? p : r
  }
  const name = tool.name.startsWith('mcp__') ? `${tool.name.split('__').pop()} (MCP)` : tool.name
  const arg = Object.hasOwn(ARGS, tool.name) ? ARGS[tool.name](i, path) : ''
  return arg ? `${name}(${short(firstLine(arg), ARG_MOST)})` : name
}

// conflicts, GitLab's word, goes with conflict.
const tagSet = (key: Extract<SettingKey, 'hub.attention' | 'hub.broke'>): Set<string> => {
  const tags = new Set(settings()[key])
  if (tags.has('conflict')) tags.add('conflicts')
  return tags
}
export const attentionTags = (): Set<string> => tagSet('hub.attention')
export const brokeTags = (): Set<string> => tagSet('hub.broke')

export function monitorKind(command: string): string {
  if (/watch_pr\.py|dominus-watch-pr\b/.test(command)) return 'pr-babysit'
  if (/watch_logs\.py|dominus-watch-logs\b/.test(command)) return 'log-watcher'
  // pipeline-watch's watcher; the Monitors popup also knows it by the
  // /pipeline-watch its session started with (services/monitors/rows.ts).
  if (/watch_pipelines?\.py|dominus-watch-pipeline\b/.test(command)) return 'pipeline-watch'
  return basename(command.trim().split(/\s+/).find(w => !/^(python3?|node|bash|sh|-u)$/.test(w)) ?? 'monitor')
}

// Claude runs each monitor as a shell of its own, a child of the session's
// claude process that leads its own process group, as `eval '<command>'` (or
// `-c <command>` at the end, for other shells). The whole command must match:
// a Bash call that only mentions it mustn't be taken for it. The newest wins,
// as the strip shows only the latest monitor of a name.
export function monitorProcess(procs: Proc[], sessionPid: number, command: string | null | undefined): Proc | null {
  const cmd = command ?? ''
  if (!sessionPid || !cmd) return null
  const evald = `eval '${cmd.replaceAll("'", `'"'"'`)}'`
  const runs = (line: string) => line.includes(evald) || line.trimEnd().endsWith(` -c ${cmd}`)
  const mine = procs.filter(p => p.ppid === sessionPid && runs(p.cmdline))
  return mine.sort((a, b) => b.start - a.start)[0] ?? null
}

// A session and the tab it shows in, when that's another session's.
export type Paired = { session: Session; viewer: Session | null }

// A tab can park its conversation in a background job (parkedJobId) and
// then only shows it: its own session file and transcript stop where it
// parked. So the two are one agent: the job's session, with the tab's as
// `viewer`. A tab parked on a job that's gone is idle, not stuck where it
// stopped.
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

// A worktree session runs in <repo>/.claude/worktrees/<name>.
export function repoOf(cwd: string): { repo: string; worktree: string } {
  const m = cwd.match(/^(.*)\/\.claude\/worktrees\/([^/]+)/)
  return m ? { repo: basename(m[1]), worktree: m[2] } : { repo: basename(cwd), worktree: '' }
}

// `given` is a name from outside the transcript: the session file's.
export const titleOf = (names: Names, prompt: string, given = ''): string =>
  names.custom || names.agent || given || names.ai || short(prompt, 60) || text.t('agents.cmd.newSession')

// The session file's name counts only when something named it: Claude Code
// derives one from the folder (nameSource derived), gives a background
// session started with no --name its whole prompt, with no nameSource, and
// later a slug of that prompt (nameSource auto, Names.auto).
export const namedBy = (source: string | undefined): boolean => !!source && source !== 'derived' && source !== 'auto'

function nameOf(session: Session, t: Transcript): string {
  const given = namedBy(session.nameSource) ? session.name : ''
  return titleOf(t.names, promptLine(t.prompt?.text), given)
}

// via: the subagent that made the call, '' for the session.
export type Asked = { tool: ToolCall; via: string }

const isAgentCall = (c: ToolCall): boolean => c.name === 'Agent' || c.name === 'Task'

// The tool call a waiting session is asking about, or null when it can't be
// told. A transcript doesn't say which pending call the dialog is for: a call
// that runs without asking (another subagent's, or one made beside it) is
// pending just the same. Naming the wrong one would let a/d answer a dialog
// for a call the card never showed, so only a call pending alone is taken;
// with more, the session reads as waiting for input. A pending Agent call
// counts only when nothing else is pending. A call made before `started`
// went with the last process (a subagent killed mid-call never gets its
// result), so it mustn't make every later prompt unclear.
export function askingAbout(t: Transcript, subs: Subagent[] = [], started = 0): Asked | null {
  const live = (c: ToolCall): boolean => c.at >= started
  const calls: Asked[] = [
    ...t.tools.filter(c => live(c) && !isAgentCall(c)).map(tool => ({ tool, via: '' })),
    ...subs.flatMap(s => s.t.tools.filter(live).map(tool => ({ tool, via: s.description }))),
  ]
  if (calls.length) return calls.length === 1 ? calls[0] : null
  const agents = t.tools.filter(c => live(c) && isAgentCall(c))
  return agents.length === 1 ? { tool: agents[0], via: '' } : null
}

type Status = 'waiting' | 'busy' | 'idle'
const statusOf = (session: Session): Status => (session.status === 'waiting' ? 'waiting' : session.status === 'busy' ? 'busy' : 'idle')

// What the session itself is doing, before its monitors have a say.
type Activity = { state: AgentState; need: Need | null; via: string; cmd: string; since: number }

function waiting(session: Session, t: Transcript, subs: Subagent[], since: number): Activity {
  const asked = askingAbout(t, subs, session.startedAt)
  if (!asked) {
    const what = session.waitingFor ?? text.t('agents.cmd.inputNeeded')
    return { state: 'needs', need: 'input', via: '', cmd: text.t('agents.cmd.waiting', { what }), since }
  }
  if (asked.tool.name === 'AskUserQuestion') return { state: 'needs', need: 'question', via: asked.via, cmd: describeTool(asked.tool), since }
  const cmd = text.t('agents.cmd.allow', { tool: describeTool(asked.tool, session.cwd) })
  return { state: 'needs', need: 'permission', via: asked.via, cmd, since }
}

// Calls made together that change things run one at a time, in order, so
// the oldest still pending is the one running. One made before this process
// started went with the last process, its result never written.
function working(session: Session, t: Transcript, since: number): Activity {
  const started = session.startedAt ?? 0
  const tool = t.tools.find(c => c.at >= started)
  if (!tool) return { state: 'working', need: null, via: '', cmd: text.t('agents.cmd.thinking'), since }
  return { state: 'working', need: null, via: '', cmd: describeTool(tool, session.cwd), since: tool.at }
}

// A finished turn is done until you read its reply, then idle. With its
// changes to review (Settings' hub.doneUntil on `reviewed`), it's done while
// any file it changed isn't marked Viewed as it is now, and once all are,
// idle when the last was marked after the turn ended; a turn that changed
// nothing left to view (or none at all) still waits for its reply to be read.
// No review yet (not read so far, or the setting is `opened`) is reading the
// reply alone.
function resting(t: Transcript, reviewedAt: number, since: number, review: Review | null): Activity {
  const finished = t.turnEndAt !== 0 && t.turnEndAt >= (t.prompt?.at ?? 0)
  const cmd = plain(t.reply?.text) || (t.prompt ? `> ${promptLine(t.prompt.text)}` : text.t('agents.cmd.newSession'))
  const done = finished && (review ? review.left > 0 || t.turnEndAt > Math.max(reviewedAt, review.at) : t.turnEndAt > reviewedAt)
  return { state: done ? 'done' : 'idle', need: null, via: '', cmd, since: finished ? t.turnEndAt : since }
}

type Shown = { m: TranscriptMonitor; ended: Ended | null }

// One monitor of each description. A running one wins over one that ended,
// newer or not: Claude can arm a monitor again without stopping the first,
// and once the newer one ends, the older one, still running, must show.
function latestMonitors(monitors: Shown[]): Shown[] {
  const latest = new Map<string, Shown>()
  const better = (a: Shown, b: Shown): boolean => (!a.ended && Boolean(b.ended)) || (!a.ended === !b.ended && a.m.at > b.m.at)
  for (const s of monitors) {
    const prev = latest.get(s.m.description)
    if (!prev || better(s, prev)) latest.set(s.m.description, s)
  }
  return [...latest.values()]
}

type MonitorContext = { session: Session; status: Status; state: AgentState; reviewedAt: number; alive: Alive; stopped: Set<string>; now: number }

function monitorState(m: TranscriptMonitor, event: MonitorEvent | null, ended: Ended | null, context: MonitorContext): MonitorState {
  if (ended) return 'ended'
  if (context.state === 'needs') return 'action'
  if (context.status === 'idle' && event && attentionTags().has(event.tag) && event.at > context.reviewedAt) return 'action'
  return context.alive(m.command, m.runningAt) === false ? 'stale' : 'watching'
}

function sessionMonitors(t: Transcript, context: MonitorContext): Monitor[] {
  // A monitor runs inside its session's process, so one armed before this
  // process started went with the last one, even when no notification said
  // so.
  const started = context.session.startedAt ?? 0
  const endedFor = settings()['hub.endedFor'] * 60 * 1000
  // One you stopped leaves at once; one that ended on its own stays for
  // hub.endedFor minutes, so you see it went. Those that left are dropped
  // before one of each description is picked, so they can't hide another.
  const shown = Object.values(t.monitors).flatMap((m): Shown[] => {
    const ended = m.ended ?? (m.at < started ? { reason: 'restarted', at: started } : null)
    if (context.stopped.has(m.task) || ended?.reason === 'stopped') return []
    if (ended && context.now - ended.at > endedFor) return []
    return [{ m, ended }]
  })
  const out: Monitor[] = []
  for (const { m, ended } of latestMonitors(shown)) {
    const event = m.events.at(-1) ?? null
    out.push({
      key: `${context.session.sessionId}:${m.task}`,
      task: m.task,
      description: m.description,
      kind: monitorKind(m.command),
      command: m.command,
      state: monitorState(m, event, ended, context),
      busy: context.status === 'busy',
      event,
      startedAt: m.at,
      ended,
    })
  }
  return out
}

export type ClassifyInput = {
  session: Session
  t: Transcript
  // Unfinished subagents, read only while it waits.
  subs?: Subagent[]
  pane?: Pane | null
  // When you last looked at the session's result.
  reviewedAt?: number
  // Its changed files left to view, when Done waits for them.
  review?: Review | null
  alive?: Alive
  // Tasks the hub stopped.
  stopped?: Set<string>
  now?: number
}

export function classify({ session, t, subs = [], pane = null, reviewedAt = 0, review = null, alive = () => null, stopped = new Set(), now = Date.now() }: ClassifyInput): Agent {
  const { repo, worktree } = repoOf(session.cwd)
  const status = statusOf(session)
  const stateSince = session.statusUpdatedAt ?? session.startedAt ?? 0
  let act =
    status === 'waiting' ? waiting(session, t, subs, stateSince) : status === 'busy' ? working(session, t, stateSince) : resting(t, reviewedAt, stateSince, review)
  const monitors = sessionMonitors(t, { session, status, state: act.state, reviewedAt, alive, stopped, now })
  // A watching session lives in the monitors strip and shows in a lane only
  // when it needs you, as a monitor needing action makes it.
  const action = monitors.find(m => m.state === 'action')
  if (action && act.state !== 'needs')
    act = { state: 'needs', need: 'monitor', via: act.via, cmd: action.event ? action.event.line : action.description, since: action.event?.at ?? act.since }
  const bg = session.kind === 'bg' || session.kind === 'background'
  return {
    id: session.sessionId,
    pid: session.pid,
    kind: pane ? 'tab' : bg ? 'bg' : 'term',
    title: nameOf(session, t),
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
    prompt: promptLine(t.prompt?.text),
    ctx: t.ctx,
    model: t.model,
    jobId: session.jobId ?? null,
    pane,
    monitor: monitors.some(m => m.state !== 'ended'),
    // A watcher by what it started with, not only while a monitor runs: a
    // re-arm, or a question typed into it, would make it a task for a tick.
    watcher: startedToWatch(t.startPrompt?.text),
    monitors,
    ...(act.state === 'done' && review?.left ? { toReview: review.left } : {}),
  }
}
