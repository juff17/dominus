// What the hub's keys do to the world: answer a permission prompt, close an
// agent, stop a monitor, and New agent (the form in a popup, then starting
// what it returns). dominusd does each through its API
// (services/agents-client.ts); the hub asks the questions and says the
// answers. Everything they touch comes in as deps, so tests can run them
// with a fake tmux and dominusd (actions.test.ts).

import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { HubLog, Say } from './peek.ts'
import type { Tmux } from '../core/tmux.ts'
import type { Agent } from '../agents/classify.ts'
import { type LaunchSpec, launch } from '../agents/launch.ts'
import { readJsonFile } from '../core/json.ts'
import { errCode } from '../core/log.ts'
import { FORMS, conf } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { shq } from '../core/proc.ts'
import { load as settings } from '../settings/settings.ts'
import { changeSettings } from '../services/settings-client.ts'
import { P } from '../tui/term.ts'
import { brief } from '../core/plain.ts'
import { type AgentServices, type Monitored, closeQuestion } from '../services/agents.ts'
import { agentsOverApi } from '../services/agents-client.ts'
import { type Caller, apiCaller, request } from '../services/remote.ts'
import type { Result } from '../services/result.ts'
import { sandboxed } from '../agents/sandbox-policy.ts'

// The setting that turns a question off, when it can be ("don't ask again").
export type AskSetting = 'hub.askStopMonitor' | 'hub.askStopAgent'
// A question for the footer: pressing its key again runs `yes`.
export type Question = { text: string; yes: () => unknown; skip?: AskSetting }
// A question as the hub holds it: `key` is the key that asked it.
export type Asked = Question & { key: string }

export type ActionsDeps = {
  outer: Tmux
  say: Say
  noteMs: () => number
  // The latest agents from dominusd, for checking a question still holds
  // when it's answered.
  agents: () => Agent[]
  // The selected agent's folder, where New agent starts.
  focusedFolder: () => string
  log: HubLog
}
// What the actions touch beyond the hub: dominusd, settings and files.
// actionsOf fills in the real ones; a test passes fakes.
export type ActionsWorld = {
  api: Caller
  setSetting: (key: AskSetting, value: boolean) => Promise<Result>
  askStopMonitor: () => boolean
  askStopAgent: () => boolean
  // Settings › New agent › Run in the sandbox.
  sandbox: () => boolean
  resultFile: string
  env: Record<string, string | undefined>
  now: () => number
}
type Ctx = ActionsDeps & ActionsWorld & { state: { asking: boolean }; services: AgentServices }

export type Actions = {
  answer(a: Agent | null, allow: boolean): Promise<void>
  closeAgent(a: Agent | null, place: string | null, before?: () => unknown): Question | null
  restart(a: Agent | null): Promise<void>
  restartAll(): Question | null
  stopMonitor(m: Monitored): Question | null
  dontAsk(key: AskSetting): Promise<void>
  newAgent(): Promise<void>
  start(spec: LaunchSpec): Promise<void>
  adoptResult(): Promise<void>
}


const missing = (err: unknown) => errCode(err) === 'ENOENT'

// Whether the file went; one that was never there counts.
function drop(path: string, log: Pick<HubLog, 'warn'>): boolean {
  try {
    unlinkSync(path)
    return true
  } catch (err) {
    if (!missing(err)) log.warn('new agent result not removed', { path, err })
    return missing(err)
  }
}

// A result older than this was left by a hub long gone, its pane closed,
// and is no choice made now.
const RESULT_STALE_MS = 10 * 60_000

// A hub's New agent form writes its result named after the hub's pane
// (resultPath), which the next hub in that pane picks up (adoptResult). A
// result exists only from the form's write to that read, so one long left
// in `dir` has no hub to read it, and a hub starting removes those.
export function pruneResults(dir: string, now: number, log: Pick<HubLog, 'info' | 'warn'>): void {
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch (err) {
    if (!missing(err)) log.warn('run folder unreadable', { path: dir, err })
    return
  }
  for (const name of names) {
    if (!/^new-agent-\d+\.json$/.test(name)) continue
    const path = join(dir, name)
    let age: number
    try {
      age = now - statSync(path).mtimeMs
    } catch (err) {
      if (!missing(err)) log.warn('new agent result unreadable', { path, err })
      continue
    }
    if (age >= RESULT_STALE_MS && drop(path, log)) log.info('stale new agent result removed', { path, ageMs: Math.round(age) })
  }
}

// ------------------------------------------------------------ the agent actions

// services/agents.ts does them; the hub turns what each returns into a
// footer note. A note that says something went or failed stays up longer.
const COLOR = { ok: P.green, warn: P.peach, bad: P.red, info: P.sub } as const
function tell(ctx: Ctx, r: Result, long = r.tone !== 'info'): void {
  if (r.message) ctx.say(r.message, COLOR[r.tone], long ? ctx.noteMs() : undefined)
}

// a and d answer a permission prompt by pressing its keys in the agent's
// pane. A note that it went goes quickly; one that it failed stays.
async function answer(ctx: Ctx, a: Agent | null, allow: boolean): Promise<void> {
  if (!a) {
    ctx.log.info('permission answered', { allow, ok: false, reason: 'not a permission prompt' })
    return ctx.say(t('hub.notes.answerKeys'), P.sub)
  }
  const r = await ctx.services.answer(a, allow)
  tell(ctx, r, r.tone === 'bad')
}

// x closes a done or idle agent, stopped with its conversation kept
// (`claude attach <id>` resumes it). The card leaves once the watch sees it
// gone. `before` runs once y is sure to close, ahead of the close itself.
// Settings can turn the question off for a background agent only: a tab
// that closes takes its scrollback with it, so that one always asks.
// One close or stop of an agent or a monitor at a time: x twice before the
// next snapshot would stop it twice, and the second's "already gone" would
// replace the first's answer.
const underWay = new Set<string>()
async function onlyOnce(key: string, f: () => Promise<unknown>): Promise<void> {
  if (underWay.has(key)) return
  underWay.add(key)
  try {
    await f()
  } finally {
    underWay.delete(key)
  }
}

function closeAgent(ctx: Ctx, a: Agent | null, place: string | null, before?: () => unknown): Question | null {
  if (!a) return null
  const q = closeQuestion(a, place ?? '')
  if (q.refuse !== undefined) {
    ctx.say(q.refuse, P.sub)
    return null
  }
  const yes = () => onlyOnce(`close:${a.id}`, async () => tell(ctx, await ctx.services.close(a, place ?? '', before), true))
  if (q.how !== 'job') return { text: q.text, yes }
  if (!ctx.askStopAgent()) {
    void yes()
    return null
  }
  return { text: q.text, yes, skip: 'hub.askStopAgent' }
}

async function restart(ctx: Ctx, a: Agent | null): Promise<void> {
  if (!a) return
  if (a.stopped && a.jobId) ctx.say(t('hub.notes.restarting', { title: a.title }), P.sub)
  tell(ctx, await ctx.services.restart(a))
}

function restartAll(ctx: Ctx): Question | null {
  const c = ctx.services.restartAllCheck()
  if (c.refuse !== undefined) {
    ctx.say(c.refuse, P.sub)
    return null
  }
  return { text: c.question, yes: async () => tell(ctx, await ctx.services.restartAll(c.ids)) }
}

// x on a monitor stops only that monitor; Settings can turn its question off.
function stopMonitor(ctx: Ctx, m: Monitored): Question | null {
  const c = ctx.services.stopMonitorCheck(m)
  if (c.refuse !== undefined) {
    ctx.say(c.refuse, P.sub)
    return null
  }
  const stop = () => onlyOnce(`stop:${m.key}`, async () => tell(ctx, await ctx.services.stopMonitor(m)))
  if (!ctx.askStopMonitor()) {
    void stop()
    return null
  }
  return { text: c.question, yes: stop, skip: 'hub.askStopMonitor' }
}

// "Don't ask again" turns the question's setting off, which Settings can
// turn back on.
async function dontAsk(ctx: Ctx, key: AskSetting): Promise<void> {
  const r = await ctx.setSetting(key, false)
  if (r.isOk) return
  ctx.log.warn('setting not saved', { key, err: r.message })
  ctx.say(t('hub.notes.choiceNotSaved', { err: r.message }), P.red, ctx.noteMs())
}

// ------------------------------------------------------------ new agent

// The form runs as an overlay over the whole window (newagent.ts,
// tui/overlay.ts), so it has room beside an open session as well as over the
// board. It writes what you chose to a file; the hub starts the agent from
// that.
async function askForm(ctx: Ctx): Promise<LaunchSpec | null> {
  const result = ctx.resultFile
  try {
    mkdirSync(dirname(result), { recursive: true, mode: 0o700 })
  } catch (err) {
    ctx.log.warn('forms folder not made', { path: dirname(result), err })
  }
  drop(result, ctx.log)
  // A dominusd that's down or slow mustn't hold the form back.
  const recents = Promise.race([recentFolders(ctx), new Promise<string[]>(r => setTimeout(() => r([]), RECENTS_MS).unref())])
  const [under, folders] = await Promise.all([windowOf(ctx), recents])
  const opts = JSON.stringify({ folder: ctx.focusedFolder(), recents: folders })
  // ghostty-backdrop draws the window dimmed while Node loads the form, and
  // the popup's own background is the dimmed window's until it does.
  const cmd = [conf('bin/ghostty-backdrop'), process.execPath, conf('hub/newagent/newagent.ts'), result, opts].map(shq).join(' ')
  // display-popup returns once the popup closes.
  const shown = await ctx.outer(
    'display-popup', '-E', '-B', '-t', ctx.env.TMUX_PANE ?? '', '-w', '100%', '-h', '100%',
    '-s', `bg=${P.crust}`, '-e', `OV_UNDER=${under}`, cmd,
  )
  if (!shown.ok) {
    ctx.log.info('new agent form closed', { ok: false, err: shown.err })
    ctx.say(t('hub.notes.newAgentFailed', { err: brief(shown.err) }), P.red)
    return null
  }
  const spec = readResult(ctx, result)
  drop(result, ctx.log)
  ctx.log.info('new agent form closed', { ok: true, chose: Boolean(spec) })
  return spec
}

// The folders agents started in lately, which dominusd keeps; none when it
// won't say, and the form then offers only the focused one.
const RECENTS_MS = 400
async function recentFolders(ctx: Ctx): Promise<string[]> {
  const r = await request<{ folders: { path: string }[] }>(ctx.api, 'GET', '/v1/folders?limit=12')
  if (!r.isOk || !r.data) {
    ctx.log.warn('recent folders not read', { err: r.message })
    return []
  }
  return r.data.folders.map(f => f.path)
}

// The hub's window, which the form's overlay dims behind its frame; none
// when tmux won't say, and the overlay is then drawn on a blank screen.
async function windowOf(ctx: Ctx): Promise<string> {
  const r = await ctx.outer('display', '-p', '-t', ctx.env.TMUX_PANE ?? '', '#{window_id}')
  return r.ok ? r.out.trim() : ''
}

// No file is Esc: nothing chosen. Only what the form sets is kept (no name,
// no Unix sockets for the sandbox), so a result is never more than a choice
// the form could have made.
const FORM_FIELDS = ['kind', 'cwd', 'prompt', 'images', 'worktree', 'model', 'mode', 'effort', 'chrome'] as const
function readResult(ctx: Ctx, path: string): LaunchSpec | null {
  const spec = readJsonFile(path, ctx.log, 'new agent result unreadable')
  if (spec === undefined) return null
  if (isLaunchSpec(spec)) {
    const kept = Object.fromEntries(FORM_FIELDS.filter(k => k in spec).map(k => [k, (spec as Record<string, unknown>)[k]]))
    return kept as LaunchSpec
  }
  ctx.log.warn('new agent result unreadable', { path, err: 'not a launch spec' })
  return null
}

// The form's result is a task in a folder; launch() reads the rest as
// optional. Monitors start from Alt+M, never from here.
function isLaunchSpec(v: unknown): v is LaunchSpec {
  return typeof v === 'object' && v !== null && 'cwd' in v && typeof v.cwd === 'string' && 'kind' in v && v.kind === 'task'
}

async function newAgent(ctx: Ctx): Promise<void> {
  if (ctx.state.asking) return
  if (!ctx.env.TMUX) return ctx.say(t('hub.notes.noTmuxNewAgent'), P.red)
  ctx.state.asking = true
  try {
    const spec = await askForm(ctx)
    if (spec) await start(ctx, spec)
  } finally {
    ctx.state.asking = false
  }
}

// The form's file, named after the hub's pane rather than its process: the
// popup belongs to tmux and outlives a hub that crashes while it's up, and
// the hub the restart loop starts in the same pane is then the one to read
// it.
export const resultPath = (env: Record<string, string | undefined>, dir = FORMS): string =>
  join(dir, `new-agent-${env.TMUX_PANE?.replace(/\D/g, '') || process.pid}.json`)

// On the hub's tick: a result no form of this hub is waiting on was written
// for the hub before it, which a restart replaced while its form was up.
// It's started as that hub would have; without this the choice was lost
// with no word. The form writes it whole, through a rename, so one that's
// there can be read at once.
async function adoptResult(ctx: Ctx): Promise<void> {
  if (ctx.state.asking || !ctx.env.TMUX) return
  const path = ctx.resultFile
  let age: number
  try {
    age = ctx.now() - statSync(path).mtimeMs
  } catch (err) {
    if (!missing(err)) ctx.log.warn('new agent result unreadable', { path, err })
    return
  }
  // So n, or the next tick, waits until this one's started.
  ctx.state.asking = true
  try {
    const stale = age >= RESULT_STALE_MS
    const spec = stale ? null : readResult(ctx, path)
    drop(path, ctx.log)
    if (stale) return ctx.log.info('stale new agent result removed', { path, ageMs: Math.round(age) })
    ctx.log.info('new agent result adopted', { path, chose: Boolean(spec) })
    if (spec) await start(ctx, spec)
  } finally {
    ctx.state.asking = false
  }
}

// dominusd starts it with claude --bg, which prints the job's id and
// returns, and keeps its folder among the recent ones; the footer says it's
// starting until then. Not awaited, so the hub's keys go on meanwhile.
async function start(ctx: Ctx, spec: LaunchSpec): Promise<void> {
  const name = launch(spec).name
  ctx.say(t('hub.notes.startingBg', { name }), P.sub, 30000)
  ctx.services
    .start(spec.kind === 'task' ? { ...spec, sandbox: ctx.sandbox() } : spec)
    .then(r => tell(ctx, r))
    .catch(err => {
      // Only the footer's own drawing could throw here; said, so the hub
      // doesn't crash on it.
      ctx.log.error('agent start not reported', { name, err })
    })
}

export function actionsOf(deps: ActionsDeps, world: Partial<ActionsWorld> = {}): Actions {
  const ctx: Ctx = {
    api: world.api ?? apiCaller(),
    setSetting: (key: AskSetting, value: boolean) => changeSettings(ctx.api, { [key]: value }),
    askStopMonitor: () => settings()['hub.askStopMonitor'],
    askStopAgent: () => settings()['hub.askStopAgent'],
    sandbox: () => sandboxed('task', settings()),
    resultFile: resultPath(world.env ?? process.env),
    env: process.env,
    now: Date.now,
    ...world,
    ...deps,
    // `asking`: whether the form is up, so a second n while it is does nothing.
    state: { asking: false },
  } as Omit<Ctx, 'services'> as Ctx
  ctx.services = agentsOverApi(ctx.api, ctx.agents, { openKey: '↵', log: ctx.log })
  return {
    answer: (a, allow) => answer(ctx, a, allow),
    closeAgent: (a, place, before) => closeAgent(ctx, a, place, before),
    restart: a => restart(ctx, a),
    restartAll: () => restartAll(ctx),
    stopMonitor: m => stopMonitor(ctx, m),
    dontAsk: key => dontAsk(ctx, key),
    newAgent: () => newAgent(ctx),
    start: spec => start(ctx, spec),
    adoptResult: () => adoptResult(ctx),
  }
}
