// What can be done to an agent, for every client: answer its permission
// prompt, close it, restart it, stop one of its monitors, start a new one,
// mark it seen. dominusd's routes call these, so every client does and says
// the same thing. Each returns a Result, which dominusd turns into a
// response body.
//
// An action that asks first comes as a pure check, which returns the
// question or why it refuses, and an act, which checks again: the question
// can wait minutes for its answer, and the agent can move on meanwhile.

import type { Agent } from '../agents/classify.ts'
import { watches } from '../agents/board.ts'
import { markReviewed } from '../agents/client.ts'
import { respawnOnce } from '../agents/respawn.ts'
import { type BgSpawn, type LaunchSpec, type TaskSpec, launch } from '../agents/launch.ts'
import { isCheckout } from '../agents/sandbox.ts'
import { MADE_WORKTREE } from '../core/prompts/shared.ts'
import { answerKey, permissionTool, promptShown, sessionWaiting } from '../agents/permission.ts'
import type { StopWorld } from '../agents/stop.ts'
import { type Monitored, stopMonitor as stopOneMonitor, stopMonitorCheck } from './monitors/stop.ts'
import type { Fields, Logger } from '../core/log.ts'
import { brief, clean } from '../core/plain.ts'
import type { RunResult, Runner } from '../core/proc.ts'
import { t } from '../core/text.ts'
import type { Tmux } from '../core/tmux.ts'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { startInBackground } from './launch.ts'
import { type Check, type Result, bad, info, ok, warn } from './result.ts'

export type AgentWorld = StopWorld & {
  run: Runner
  // The tabs server, where agents' panes are.
  tabs: Tmux
  spawn: BgSpawn
  claude: string
  claudeDir: string
  // The latest agents from the watch, to check a question still holds.
  agents: () => Agent[]
  now: () => number
  log: Pick<Logger, 'enabled' | 'debug' | 'info' | 'warn' | 'error'>
  // Where a sandboxed start makes what the sandbox denies (services/launch.ts).
  home?: string
}

// ------------------------------------------------------------ close

// The agent's own terminal on the tab server is the session term-<this>
// (bin/dominus-term), which the desktop's Shell tab shows. A background
// agent's is named for its job, which stays its own whichever pane shows
// it; a tab's for its pane on the tab server.
export function termAgent(a: Pick<Agent, 'jobId' | 'pane'>): string | null {
  if (a.jobId) return a.jobId
  if (a.pane) return `tab${a.pane.pane.replace(/^%/, '')}`
  return null
}

// Closes tab `window` (@N) on the tab server. A Ghostty window's tab
// session (ghostty-N) it was the last tab of gets a fresh tab in the same
// folder first, so closing a Claude tab never closes the window.
export async function closeTab(w: Pick<AgentWorld, 'tabs' | 'log'>, window: string): Promise<RunResult> {
  const listed = await w.tabs('list-windows', '-a', '-F', '#{window_id}\t#{session_name}\t#{session_windows}\t#{pane_current_path}')
  if (!listed.ok) return listed
  for (const line of listed.out.split('\n')) {
    const [id, session, count, path] = line.split('\t')
    if (id !== window || !/^ghostty-\d+$/.test(session ?? '') || count !== '1') continue
    const kept = await w.tabs('new-window', '-d', '-t', `=${session}:`, '-c', path || homedir())
    if (!kept.ok) return kept
    w.log.info('workspace kept open', { id: window, session })
  }
  return w.tabs('kill-window', '-t', window)
}

// What closing a done or idle agent asks, or why it won't. A tab parked on
// a background job is one agent with it, so both go. Closing a session ends
// every monitor it armed, so the question says how many. `place` names the
// tab ("tab 2"); '' elsewhere.
export type CloseHow = 'tab+job' | 'tab' | 'job'
export type CloseQuestion = { refuse: string; how?: undefined; text?: undefined } | { how: CloseHow; text: string; refuse?: undefined }

export function closeQuestion(a: Pick<Agent, 'state' | 'monitors' | 'title' | 'pane' | 'jobId'>, place: string): CloseQuestion {
  if (a.state === 'working' || a.state === 'needs') return { refuse: t('hub.close.refuseBusy') }
  const live = a.monitors.filter(m => m.state !== 'ended').length
  const words = { place, title: a.title, also: live ? t('hub.close.alsoMonitors', { n: live }) : '' }
  if (a.pane && a.jobId) return { how: 'tab+job', text: t('hub.close.tabJob', words) }
  if (a.pane) return { how: 'tab', text: t('hub.close.tab', words) }
  if (a.jobId) return { how: 'job', text: t('hub.close.job', words) }
  return { refuse: t('hub.close.outside', words) }
}

// The question can wait minutes for its answer: meanwhile a monitor's
// event can start a new turn, or the agent can go. So the close goes ahead
// only for an agent that would still be asked the same: there, Done or
// Idle, and on the same tab and job the question named. `now` is the agent
// as it is at the answer, undefined once it's gone.
export function closeHolds(a: Agent, now: Agent | undefined, place: string): { how: CloseHow } | { refuse: string; reason: 'gone' | 'busy' | 'changed' } {
  const q = closeQuestion(a, place)
  if (q.refuse !== undefined) return { refuse: q.refuse, reason: 'busy' }
  const again = now ? closeQuestion(now, place) : null
  if (!now || again?.how !== q.how || now.pane?.window !== a.pane?.window || now.jobId !== a.jobId) {
    return { refuse: again?.refuse ?? '', reason: !now ? 'gone' : again?.refuse !== undefined ? 'busy' : 'changed' }
  }
  return { how: q.how }
}

// ------------------------------------------------------------ the checks

// Why Allow and Deny won't answer this agent, or null when they may: what's
// pressed reaches only a tab's pane.
export function answerRefused(a: Pick<Agent, 'need' | 'pane'>): Result | null {
  if (a.need !== 'permission') return info(t('hub.notes.answerKeys'), 'not-waiting')
  if (!a.pane) return warn(t('hub.notes.openToAnswer'))
  return null
}

// As the board shows them: a monitor's session is in no lane.
export const stoppedOf = (agents: readonly Agent[]): Agent[] => agents.filter(a => a.stopped && a.jobId && !watches(a))

export function restartAllCheck(agents: readonly Agent[]): Check & { ids: string[] } {
  const stopped = stoppedOf(agents)
  if (!stopped.length) return { refuse: t('hub.notes.noneStopped'), ids: [] }
  return { question: t('hub.notes.restartAllAsk', { n: stopped.length }), ids: stopped.map(a => a.id) }
}

export { stopMonitorCheck, type Monitored }

// ------------------------------------------------------------ the services

export type AgentServices = {
  answer(a: Agent, allow: boolean): Promise<Result>
  // `a` is the agent as it was when the question was put; the close goes
  // ahead only if it would still be asked the same. `before` runs once
  // the close is sure, ahead of it.
  close(a: Agent, place: string, before?: () => unknown): Promise<Result>
  restart(a: Agent): Promise<Result>
  restartAllCheck(): Check & { ids: string[] }
  // Restarts those of `ids` still stopped.
  restartAll(ids: readonly string[]): Promise<Result>
  stopMonitorCheck(m: Monitored): Check
  stopMonitor(m: Monitored): Promise<Result>
  // `jobId` when the start reports it: a start over the API
  // doesn't, as nothing there looks for the agent it started.
  start(spec: LaunchSpec): Promise<Result<{ name: string; jobId?: string }>>
  seen(a: Pick<Agent, 'id'>): void
}

// How long a prompt that was answered still counts as answered while its
// screen hasn't changed: Claude redraws well within it once it takes the
// key, so a screen the same after that means the key was lost, and a press
// then may try again.
const ANSWER_SETTLE_MS = 2000
// As long as the watch gives its own restarts (agents/tick.ts).
const RESPAWN_MS = 60_000

export function agentServices(w: AgentWorld): AgentServices {
  // A double tap, or key repeat, sends a second press while the first is
  // still checking: both would see the prompt and both press, and the
  // second key answers the next prompt unseen or lands in the input box.
  const answering = new Set<string>()
  // The screen each agent's last answer went to.
  const answered = new Map<string, { screen: string; at: number }>()

  // Presses 1 (Yes) or Esc (No) in the agent's pane, only while Claude says
  // it's waiting right now and the dialog at the bottom of its screen is
  // for the card's tool call, so a key never lands in Claude's input box,
  // cancels a running turn or answers another dialog.
  async function answer(a: Agent, allow: boolean): Promise<Result> {
    const said = (fields: Fields) => w.log.info('permission answered', { id: a.id, allow, ...fields })
    const refused = answerRefused(a)
    if (refused || !a.pane) {
      said({ ok: false, reason: a.need !== 'permission' ? 'not a permission prompt' : 'background agent' })
      return refused ?? info('')
    }
    if (answering.has(a.id)) {
      said({ ok: false, reason: 'already answering' })
      return info('')
    }
    answering.add(a.id)
    try {
      return await press(a, a.pane.pane, allow, said)
    } finally {
      answering.delete(a.id)
    }
  }

  async function press(a: Agent, pane: string, allow: boolean, said: (fields: Fields) => void): Promise<Result> {
    const { screen, why } = await promptShown(w.tabs, pane, a.cmd, sessionWaiting(w.claudeDir, a, w.log), allow)
    if (why) {
      said({ ok: false, reason: why })
      return warn(t(why === 'several lines' ? 'hub.notes.severalLines' : why === 'cut' ? 'hub.notes.tooLong' : 'hub.notes.noPrompt', { title: a.title }))
    }
    // The prompt just answered, not yet redrawn away; the session file
    // lags the screen too, so it can't tell.
    const last = answered.get(a.id)
    if (last && last.screen === screen && w.now() - last.at < ANSWER_SETTLE_MS) {
      said({ ok: false, reason: 'already answered' })
      return info('')
    }
    const sent = await w.tabs('send-keys', '-t', pane, answerKey(allow))
    if (sent.ok) {
      // Only the ones still settling: dominusd runs for days, and each
      // keeps a whole screen.
      for (const [id, x] of answered) if (w.now() - x.at >= ANSWER_SETTLE_MS) answered.delete(id)
      answered.set(a.id, { screen, at: w.now() })
    }
    said({ ok: sent.ok, ...(sent.ok ? {} : { err: sent.err }) })
    const what = permissionTool(a.cmd)
    if (!sent.ok) return bad(t(allow ? 'hub.notes.allowFailed' : 'hub.notes.denyFailed', { what, err: brief(sent.err) }))
    return allow ? ok(t('hub.notes.allowed', { what })) : warn(t('hub.notes.denied', { what }), true)
  }

  // Only while closeHolds: one that's gone has left the board already,
  // which says enough.
  async function close(a: Agent, place: string, before?: () => unknown): Promise<Result> {
    const q = closeHolds(a, w.agents().find(x => x.id === a.id), place)
    if ('refuse' in q) {
      w.log.info('agent closed', { id: a.id, ok: false, reason: q.reason })
      return info(q.refuse, 'cannot-close')
    }
    await before?.()
    const done = (r: RunResult, what: string): Result => {
      w.log.info('agent closed', { id: a.id, how: q.how, ok: r.ok, ...(r.ok ? {} : { err: r.err }) })
      return r.ok ? ok(what) : bad(t('hub.notes.closeFailed', { title: a.title, err: brief(r.err) }))
    }
    const words = { place, title: a.title, resume: `claude attach ${a.jobId}` }
    // closeQuestion only offers a way the agent has: a tab its pane, a job its id.
    const stopJob = () => w.run([w.claude, 'stop', a.jobId as string])
    const killTab = () => closeTab(w, a.pane?.window ?? '')
    // The agent's terminal (term-<agent>, which the desktop's Shell tab
    // shows) goes with it: nothing else would ever end its shell. One made a
    // workspace tab stays, as that tab: only its own session goes.
    const dropTerm = async () => {
      const name = `term-${termAgent(a)}`
      const r = await w.tabs('kill-session', '-t', `=${name}`)
      if (r.ok) w.log.info('agent terminal closed', { id: name })
    }
    if (q.how === 'tab+job') {
      const stop = await stopJob()
      if (!stop.ok) return done(stop, '')
      await dropTerm()
      return done(await killTab(), t('hub.notes.closedTabJob', words))
    }
    if (q.how === 'tab') {
      const r = await killTab()
      if (r.ok) await dropTerm()
      return done(r, t('hub.notes.closedTab', words))
    }
    // `claude stop` says ok to a job that died mid-turn but leaves it failed,
    // so it would stay on the board: `claude rm` takes it off the list.
    if (a.failed) {
      const rm = await w.run([w.claude, 'rm', a.jobId as string])
      if (rm.ok) await dropTerm()
      return done(rm, t('hub.notes.removedJob', words))
    }
    const stop = await stopJob()
    if (stop.ok) await dropTerm()
    return done(stop, t('hub.notes.stoppedJob', words))
  }

  // A stopped background agent (agents/stopped.ts) comes back from its
  // saved conversation; the watch's next scan finds its process and moves its
  // card on.
  async function respawn(a: Agent): Promise<RunResult> {
    // A respawn that hangs mustn't hold the restart (and its client) for good.
    const r = await respawnOnce(a.jobId as string, () => w.run([w.claude, 'respawn', a.jobId as string], { timeout: RESPAWN_MS }))
    w.log.info('agent restarted', { id: a.jobId, title: a.title, ok: r.ok, ...(r.ok ? {} : { err: r.err }) })
    return r
  }

  async function restart(a: Agent): Promise<Result> {
    if (!a.stopped || !a.jobId) return info(t('hub.notes.notStopped', { title: a.title }), 'not-stopped')
    const r = await respawn(a)
    return r.ok ? ok(t('hub.notes.restarted', { title: a.title })) : bad(t('hub.notes.restartFailed', { title: a.title, err: brief(r.err) }))
  }

  // One at a time, so the note can say how many came back.
  async function restartAll(ids: readonly string[]): Promise<Result> {
    const still = stoppedOf(w.agents()).filter(a => ids.includes(a.id))
    let n = 0
    for (const a of still) if ((await respawn(a)).ok) n++
    const message = t('hub.notes.restartedAll', { ok: n, n: still.length })
    return n === still.length ? ok(message) : bad(message)
  }

  const stopMonitor = (m: Monitored): Promise<Result> => stopOneMonitor(m, w)

  // A sandboxed agent can't start in Dominus's own checkout (sandboxRefusal),
  // but one asked to work in its own worktree needn't: its worktree is made
  // first, where EnterWorktree puts one, from what the checkout has out, and
  // it starts there. A name taken by a folder or branch gets -2, -3 and on.
  async function madeWorktree(spec: TaskSpec, name: string): Promise<{ spec: TaskSpec } | { err: string }> {
    const repo = realpathSync(spec.cwd)
    let err = ''
    for (let n = 1; n <= 9; n++) {
      const dir = n === 1 ? name : `${name}-${n}`
      const path = join(repo, '.claude', 'worktrees', dir)
      if (existsSync(path)) continue
      const branch = `worktree-${dir}`
      const r = await w.run(['git', '-C', repo, 'worktree', 'add', '-b', branch, path, 'HEAD'])
      if (r.ok) {
        w.log.info('agent worktree made', { id: name, path, branch })
        return { spec: { ...spec, cwd: path, worktree: false, hub: [...(spec.hub ?? []), MADE_WORKTREE] } }
      }
      err = (r.err || r.out).trim()
      if (!/already exists/.test(err)) break
    }
    w.log.error('agent worktree not made', { id: name, err })
    return { err: err || 'every name is taken' }
  }

  // claude --bg prints the job's id and returns. `jobId` is '' unless it ran.
  async function start(asked: LaunchSpec): Promise<Result<{ name: string; jobId: string }>> {
    let spec = asked
    let plan = launch(spec)
    if (plan.refused && spec.kind === 'task' && spec.worktree && isCheckout(spec.cwd)) {
      const made = await madeWorktree(spec, plan.name)
      if ('err' in made) return { ...bad(t('agents.sandbox.worktreeFailed', { path: spec.cwd, err: brief(made.err) })), data: { name: plan.name, jobId: '' } }
      spec = made.spec
      plan = launch(spec)
    }
    const r = await startInBackground({ spawn: w.spawn, claude: w.claude, log: w.log, now: w.now, home: w.home }, plan, spec.cwd, { id: plan.name, kind: 'agent', fields: { kind: spec.kind } })
    const data = { name: plan.name, jobId: r.jobId }
    // A sandbox refusal is said whole: its advice is its end.
    if (plan.refused) return { ...bad(plan.refused), data }
    if (!r.ran) return { ...bad(t('hub.notes.startFailed', { err: brief(r.err) })), data }
    if (r.err) return { ...bad(t('hub.notes.bgFailed', { err: brief(clean(r.out).trim()) })), data }
    return { ...ok(t('hub.notes.startedBg', { name: plan.name, out: brief(clean(r.out).trim(), 60) })), data }
  }

  return {
    answer,
    close,
    restart,
    restartAllCheck: () => restartAllCheck(w.agents()),
    restartAll,
    stopMonitorCheck,
    stopMonitor,
    start,
    seen: a => markReviewed(a.id),
  }
}
