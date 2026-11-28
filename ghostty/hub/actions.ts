// What the hub's keys do to the world: answer a permission prompt, close an
// agent, stop a monitor, and New agent (the form in a popup, then starting
// what it returns). Everything they touch comes in as deps, so tests can run
// them with a fake tmux and claude (actions.test.ts).

import { spawn as spawnProc } from 'node:child_process'
import { readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { type CloseHow, type Monitored, closeQuestion } from './board.ts'
import type { HubLog, Say } from './peek.ts'
import type { Tmux } from '../core/tmux.ts'
import type { Agent } from '../agents/classify.ts'
import { type LaunchSpec, launch } from '../agents/launch.ts'
import type { Proc } from '../core/procfs.ts'
import { monitorsOf, watches } from '../agents/board.ts'
import { permissionTool } from '../agents/permission.ts'
import { processes } from '../core/procfs.ts'
import { describeStop, stopMonitor as stopMonitorProcess } from '../agents/stop.ts'
import { markStopped as markStoppedIn } from '../agents/client.ts'
import { readJsonFile } from '../core/json.ts'
import { type Fields, errCode, errorMessage } from '../core/log.ts'
import { CLAUDE_DIR, RUN, conf } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { type RunResult, type Runner, run as runProc, shq } from '../core/proc.ts'
import { load as settings, set as setSettingIn } from '../settings/settings.ts'
import { P, clean } from '../tui/term.ts'
import { brief } from '../core/plain.ts'
import { startBg } from '../agents/launch.ts'
import { answerKey, promptShown, sessionWaiting } from '../agents/permission.ts'

// The setting that turns a question off, when it can be ("don't ask again").
export type AskSetting = 'hub.askStopMonitor'
// A question for the footer: pressing its key again runs `yes`.
export type Question = { text: string; yes: () => unknown; skip?: AskSetting }
// A question as the hub holds it: `key` is the key that asked it.
export type Asked = Question & { key: string }

// What start reads of a spawned claude --bg.
export type Child = {
  stdout: Readable
  stderr: Readable
  on(event: 'error', listener: (err: Error) => void): unknown
  on(event: 'close', listener: (code: number | null) => void): unknown
  unref(): void
}
export type SpawnOptions = { cwd: string; detached: boolean; stdio: ['ignore', 'pipe', 'pipe'] }
export type Spawn = (cmd: string, args: string[], opts: SpawnOptions) => Child

export type ActionsDeps = {
  outer: Tmux
  tabs: Tmux
  say: Say
  noteMs: () => number
  openSession: (a: Agent) => Promise<void>
  // The latest agents from agentd, for checking a question still holds when
  // it's answered.
  agents: () => Agent[]
  // The selected agent's folder, where New agent starts.
  focusedFolder: () => string
  recents: () => string[]
  remember: (dir: string) => void
  // HUB_WIN, the Ghostty window; 0 outside a layout.
  win: number
  CONF: string
  claude: string
  log: HubLog
}
// What the actions touch beyond the hub: programs, processes, settings and
// files. actionsOf fills in the real ones; a test passes fakes.
export type ActionsWorld = {
  run: Runner
  spawn: Spawn
  processes: () => Proc[]
  kill: (pid: number, signal: NodeJS.Signals) => unknown
  markStopped: (id: string, task: string, command: string) => void
  setSetting: (key: AskSetting, value: boolean) => unknown
  askStopMonitor: () => boolean
  // Settings › New agent › Run in the sandbox.
  sandbox: () => boolean
  claudeDir: string
  resultFile: string
  env: Record<string, string | undefined>
  now: () => number
}
// `answered`: the screen each agent's last permission answer went to.
type State = {
  answering: Set<string>
  answered: Map<string, { screen: string; at: number }>
  asking: boolean
}
type Ctx = ActionsDeps & ActionsWorld & { state: State }

export type Actions = {
  answer(a: Agent | null, allow: boolean): Promise<void>
  closeAgent(a: Agent | null, place: string | null, before?: () => unknown): Question | null
  restart(a: Agent | null): Promise<void>
  restartAll(): Question | null
  stopMonitor(m: Monitored): Question | null
  dontAsk(key: AskSetting): void
  newAgent(): Promise<void>
  start(spec: LaunchSpec): Promise<void>
  adoptResult(): Promise<void>
}


const missing = (err: unknown) => errCode(err) === 'ENOENT'
// An error's code (EPERM) when it has one, for a footer note.
const codeOf = (err: unknown) => String(errCode(err) ?? errorMessage(err))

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

// ------------------------------------------------------------ answer

// a and d answer a permission prompt by pressing its keys in the agent's
// pane: 1 for Yes, Esc for No. Only while Claude says it's waiting right now
// and the dialog at the bottom of its screen is for the card's tool call
// (showsPermission), so a key never lands in Claude's input box, cancels a
// running turn or answers another dialog because the board was a second old.
async function answer(ctx: Ctx, a: Agent | null, allow: boolean): Promise<void> {
  const answered = (fields: Fields) => ctx.log.info('permission answered', { id: a?.id, allow, ...fields })
  if (a?.need !== 'permission') {
    answered({ ok: false, reason: 'not a permission prompt' })
    return ctx.say(t('hub.notes.answerKeys'), P.sub)
  }
  if (!a.pane) {
    answered({ ok: false, reason: 'background agent' })
    return ctx.say(t('hub.notes.openToAnswer', { key: '↵' }), P.peach)
  }
  // A double tap, or key repeat, sends a second press while the first is
  // still checking: both would see the prompt and both press, and the
  // second key answers the next prompt unseen or lands in the input box.
  const { answering } = ctx.state
  if (answering.has(a.id)) return answered({ ok: false, reason: 'already answering' })
  answering.add(a.id)
  try {
    await press(ctx, a, a.pane.pane, allow, answered)
  } finally {
    answering.delete(a.id)
  }
}

// How long a prompt that was answered still counts as answered while its
// screen hasn't changed: Claude redraws well within it once it takes the
// key, so a screen the same after that means the key was lost, and a press
// then may try again.
const ANSWER_SETTLE_MS = 2000

async function press(ctx: Ctx, a: Agent, pane: string, allow: boolean, answered: (fields: Fields) => void): Promise<void> {
  const { screen, why } = await promptShown(ctx.tabs, pane, a.cmd, sessionWaiting(ctx.claudeDir, a, ctx.log))
  if (why) {
    answered({ ok: false, reason: why })
    return ctx.say(t('hub.notes.noPrompt', { title: a.title }), P.peach)
  }
  // The prompt just answered, not yet redrawn away; the session file lags
  // the screen too, so it can't tell.
  const last = ctx.state.answered.get(a.id)
  if (last && last.screen === screen && ctx.now() - last.at < ANSWER_SETTLE_MS) return answered({ ok: false, reason: 'already answered' })
  const sent = await ctx.tabs('send-keys', '-t', pane, answerKey(allow))
  if (sent.ok) ctx.state.answered.set(a.id, { screen, at: ctx.now() })
  answered({ ok: sent.ok, ...(sent.ok ? {} : { err: sent.err }) })
  const what = permissionTool(a.cmd)
  if (!sent.ok) return ctx.say(t(allow ? 'hub.notes.allowFailed' : 'hub.notes.denyFailed', { what, err: brief(sent.err) }), P.red, ctx.noteMs())
  ctx.say(t(allow ? 'hub.notes.allowed' : 'hub.notes.denied', { what }), allow ? P.green : P.peach)
}

// ------------------------------------------------------------ close

// x closes a done or idle agent, stopped with its conversation kept
// (`claude attach <id>` resumes it). A tab parked on a background job loses
// the job first, so the tab isn't left showing a job that's still running.
// The card leaves once agentd sees it gone. `before` runs once y is sure to
// close, ahead of the close itself.
function closeAgent(ctx: Ctx, a: Agent | null, place: string | null, before?: () => unknown): Question | null {
  if (!a) return null
  const q = closeQuestion(a, place ?? '')
  if (q.refuse !== undefined) {
    ctx.say(q.refuse, P.sub)
    return null
  }
  const done = (r: RunResult, what = '') => {
    ctx.log.info('agent closed', { id: a.id, how: q.how, ok: r.ok, ...(r.ok ? {} : { err: r.err }) })
    ctx.say(r.ok ? what : t('hub.notes.closeFailed', { title: a.title, err: brief(r.err) }), r.ok ? P.green : P.red, ctx.noteMs())
  }
  const words = { place: place ?? '', title: a.title, resume: `claude attach ${a.jobId}` }
  // closeQuestion only offers a way the agent has: a tab its pane, a job its id.
  const stopJob = () => ctx.run([ctx.claude, 'stop', a.jobId!])
  // Through ghostty-tabs (close_tab in bin/lib/tabs.sh) rather than a bare
  // kill-window: a workspace whose only tab this was gets a fresh one first
  // (`keep`), so closing a Claude tab from the hub never closes the window.
  const killTab = () => ctx.run([join(ctx.CONF, 'bin', 'ghostty-tabs'), '--close', a.pane!.session, a.pane!.window, 'keep'])
  const yes = {
    'tab+job': async () => {
      const stop = await stopJob()
      if (!stop.ok) return done(stop)
      done(await killTab(), t('hub.notes.closedTabJob', words))
    },
    tab: async () => done(await killTab(), t('hub.notes.closedTab', words)),
    job: async () => done(await stopJob(), t('hub.notes.stoppedJob', words)),
  }[q.how]
  return {
    text: q.text,
    yes: async () => {
      if (!stillCloses(ctx, a, q.how, place)) return
      await before?.()
      await yes()
    },
  }
}

// A stopped background agent (agents/stopped.ts) comes back from its saved
// conversation; agentd's next scan finds its process and moves its card on.
async function restartJob(ctx: Ctx, a: Agent): Promise<RunResult> {
  const r = await ctx.run([ctx.claude, 'respawn', a.jobId!])
  ctx.log.info('agent restarted', { id: a.jobId, title: a.title, ok: r.ok, ...(r.ok ? {} : { err: r.err }) })
  return r
}

async function restart(ctx: Ctx, a: Agent | null): Promise<void> {
  if (!a) return
  if (!a.stopped || !a.jobId) return ctx.say(t('hub.notes.notStopped', { title: a.title }), P.sub)
  ctx.say(t('hub.notes.restarting', { title: a.title }), P.sub)
  const r = await restartJob(ctx, a)
  if (r.ok) ctx.say(t('hub.notes.restarted', { title: a.title }), P.green, ctx.noteMs())
  else ctx.say(t('hub.notes.restartFailed', { title: a.title, err: brief(r.err) }), P.red, ctx.noteMs())
}

// One at a time, so the note can say how many came back.
function restartAll(ctx: Ctx): Question | null {
  // As the board shows them: a monitor's session is in no lane.
  const stopped = ctx.agents().filter(a => a.stopped && a.jobId && !watches(a))
  if (!stopped.length) {
    ctx.say(t('hub.notes.noneStopped'), P.sub)
    return null
  }
  const yes = async () => {
    // Only those still stopped when you answer.
    const still = ctx.agents().filter(a => a.stopped && a.jobId && stopped.some(s => s.id === a.id))
    let ok = 0
    for (const a of still) if ((await restartJob(ctx, a)).ok) ok++
    ctx.say(t('hub.notes.restartedAll', { ok, n: still.length }), ok === still.length ? P.green : P.red, ctx.noteMs())
  }
  return { text: t('hub.notes.restartAllAsk', { n: stopped.length }), yes }
}

// The question waits in the footer for the next key, which can be minutes:
// meanwhile a monitor's event can start a new turn, or the agent can go. So
// y closes only an agent that would still be asked the same: there, Done or
// Idle, and on the same tab and job the question named.
function stillCloses(ctx: Ctx, a: Agent, how: CloseHow, place: string | null): boolean {
  const now = ctx.agents().find(x => x.id === a.id)
  const again = now ? closeQuestion(now, place ?? '') : null
  if (now && again?.how === how && now.pane?.window === a.pane?.window && now.jobId === a.jobId) return true
  const reason = !now ? 'gone' : again?.refuse !== undefined ? 'busy' : 'changed'
  ctx.log.info('agent closed', { id: a.id, how, ok: false, reason })
  // One that's gone has left the board already, which says enough.
  if (again?.refuse !== undefined) ctx.say(again.refuse, P.sub)
  return false
}

// ------------------------------------------------------------ stop monitor

// x on a monitor stops only that monitor: it ends the monitor's own process
// group, which leaves the session and its other monitors running. The
// session sees only that its watcher died and re-arms it, so markStopped
// leaves word for the re-armed watcher to say the user stopped it.
function stopMonitor(ctx: Ctx, m: Monitored): Question | null {
  const words = { name: clean(m.description), title: m.agent.title }
  if (m.state === 'ended') {
    ctx.say(t('hub.notes.monitorEnded', words), P.sub)
    return null
  }
  // The monitor as agentd has it when y comes, which can be minutes after
  // x: it may have ended, or its session restarted under a new pid, which
  // finding its process goes by. One no longer listed is left to that
  // search, which says when it finds nothing.
  const stop = () => {
    const now = monitorsOf(ctx.agents()).find(x => x.key === m.key) ?? m
    if (now.state === 'ended') {
      ctx.log.info('monitor stopped', { id: m.agent.id, task: m.task, ok: false, reason: 'ended' })
      return ctx.say(t('hub.notes.monitorEnded', words), P.sub)
    }
    killMonitor(ctx, now, words)
  }
  if (!ctx.askStopMonitor()) {
    stop()
    return null
  }
  return { text: t('hub.notes.stopMonitorAsk', words), yes: stop, skip: 'hub.askStopMonitor' }
}

function killMonitor(ctx: Ctx, m: Monitored, words: { name: string; title: string }) {
  const r = stopMonitorProcess(m, ctx)
  if (r.unreadable !== undefined) ctx.log.warn('processes unreadable', { err: r.unreadable })
  const told = describeStop(r, m, words)
  ctx.log[told.level](told.message, told.fields)
  ctx.say(told.text, { ok: P.green, gone: P.peach, failed: P.red }[told.tone], ctx.noteMs())
}

// "Don't ask again" turns the question's setting off, which Settings can
// turn back on.
function dontAsk(ctx: Ctx, key: AskSetting): void {
  try {
    ctx.setSetting(key, false)
  } catch (err) {
    ctx.log.warn('setting not saved', { key, err })
    ctx.say(t('hub.notes.choiceNotSaved', { err: codeOf(err) }), P.red, ctx.noteMs())
  }
}

// ------------------------------------------------------------ new agent

// The form runs as an overlay over the whole window (newagent.ts,
// tui/overlay.ts), so it has room beside an open session as well as over the
// board. It writes what you chose to a file; the hub starts the agent from
// that.
async function askForm(ctx: Ctx): Promise<LaunchSpec | null> {
  const result = ctx.resultFile
  drop(result, ctx.log)
  const under = await windowOf(ctx)
  const opts = JSON.stringify({ folder: ctx.focusedFolder(), recents: ctx.recents() })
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

// The hub's window, which the form's overlay dims behind its frame; none
// when tmux won't say, and the overlay is then drawn on a blank screen.
async function windowOf(ctx: Ctx): Promise<string> {
  const r = await ctx.outer('display', '-p', '-t', ctx.env.TMUX_PANE ?? '', '#{window_id}')
  return r.ok ? r.out.trim() : ''
}

// No file is Esc: nothing chosen. The runtime folder is one a sandboxed
// agent may write, so what the form never sets is dropped: a file planted
// there mustn't open the sandbox's Unix sockets (localSockets), which only
// in-process callers and Settings decide.
function readResult(ctx: Ctx, path: string): LaunchSpec | null {
  const spec = readJsonFile(path, ctx.log, 'new agent result unreadable')
  if (spec === undefined) return null
  if (isLaunchSpec(spec)) {
    const { localSockets: _, ...rest } = spec
    return rest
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
export const resultPath = (env: Record<string, string | undefined>, dir = RUN): string =>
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

// claude --bg prints the job's id and returns; the footer says it's starting
// until then.
async function start(ctx: Ctx, spec: LaunchSpec): Promise<void> {
  const plan = launch(spec.kind === 'task' ? { ...spec, sandbox: ctx.sandbox() } : spec)
  ctx.remember(spec.cwd)
  const started = (fields: Fields) => ctx.log.info('agent started', { kind: spec.kind, name: plan.name, ...fields })
  ctx.say(t('hub.notes.startingBg', { name: plan.name }), P.sub, 30000)
  const argv = plan.argv.slice(1)
  // The prompt can be pages long; the log has the rest of the command.
  const cmd = [ctx.claude, ...argv.slice(0, -1), '<prompt>']
  // Not awaited: the footer says it's starting until claude returns.
  startBg(ctx.spawn, ctx.claude, plan, spec.cwd)
    .then(({ exit, out: said, error }) => {
      if (error) {
        started({ ok: false, cmd, err: error.message })
        return ctx.say(t('hub.notes.startFailed', { err: brief(error.message) }), P.red, ctx.noteMs())
      }
      const out = clean(said).trim()
      started({ ok: exit === 0, exit, ...(exit === 0 ? {} : { cmd, err: brief(out, 200) }) })
      if (exit === 0) ctx.say(t('hub.notes.startedBg', { name: plan.name, out: brief(out, 60) }), P.green, ctx.noteMs())
      else ctx.say(t('hub.notes.bgFailed', { err: brief(out) }), P.red, ctx.noteMs())
    })
    .catch(err => {
      // Only the footer's own drawing could throw here; said, so the hub
      // doesn't crash on it.
      ctx.log.error('agent start not reported', { name: plan.name, err })
    })
}

export function actionsOf(deps: ActionsDeps, world: Partial<ActionsWorld> = {}): Actions {
  const ctx: Ctx = {
    run: runProc,
    spawn: (cmd, args, opts) => spawnProc(cmd, args, opts),
    processes,
    kill: (pid, signal) => process.kill(pid, signal),
    markStopped: markStoppedIn,
    setSetting: setSettingIn,
    askStopMonitor: () => settings()['hub.askStopMonitor'],
    sandbox: () => settings()['newAgent.task.sandbox'],
    claudeDir: CLAUDE_DIR,
    resultFile: resultPath(world.env ?? process.env),
    env: process.env,
    now: Date.now,
    ...world,
    ...deps,
    // `asking`: whether the form is up, so a second n while it is does nothing.
    state: { answering: new Set(), answered: new Map(), asking: false },
  }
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
