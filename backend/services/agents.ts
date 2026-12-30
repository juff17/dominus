import { type Agent, AgentState, MonitorState, Need } from '../agents/classify.ts'
import { watches } from '../agents/board.ts'
import { markReviewed } from '../agents/client.ts'
import { respawnOnce } from '../agents/respawn.ts'
import type { Host } from '../agents/coders/host.ts'
import { type Again, holdRestart } from '../agents/holds.ts'
import { type BgSpawn, type LaunchPlan, type LaunchSpec, SpecKind, type TaskSpec, launch, slug, worktreeRepo } from '../agents/launch.ts'
import { newWorktree } from '../agents/worktree.ts'
import { MADE_WORKTREE } from '../core/prompts/shared.ts'
import { NotShown, answerKey, permissionTool, promptShown, sessionWaiting } from '../agents/permission.ts'
import type { StopWorld } from '../agents/stop.ts'
import { type Monitored, stopMonitor as stopOneMonitor, stopMonitorCheck } from './monitors/stop.ts'
import type { Fields, Logger } from '../core/log.ts'
import { brief, clean } from '../core/plain.ts'
import type { RunResult, Runner } from '../core/proc.ts'
import { t } from '../core/text.ts'
import type { Tmux } from '../core/tmux.ts'
import { homedir } from 'node:os'
import { BgWhatKind, startInBackground } from './launch.ts'
import { type Check, type Result, bad, info, ok, warn } from './result.ts'

export type AgentWorld = StopWorld & {
  run: Runner
  tabs: Tmux
  host?: Host
  spawn: BgSpawn
  claude: string
  claudeDir: string
  agents: () => Agent[]
  now: () => number
  log: Pick<Logger, 'enabled' | 'debug' | 'info' | 'warn' | 'error'>
  home?: string
  fetchFirst?: () => boolean
  sandboxHost?: (localSockets: boolean) => string | null
}

export function termAgent(a: Pick<Agent, 'jobId' | 'pane'>): string | null {
  if (a.jobId) return a.jobId
  if (a.pane) return `tab${a.pane.pane.replace(/^%/, '')}`
  return null
}

async function closeTab(w: Pick<AgentWorld, 'tabs' | 'log'>, window: string): Promise<RunResult> {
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

export const CloseHow = { TabJob: 'tab+job', Tab: 'tab', Job: 'job' } as const
export type CloseHow = (typeof CloseHow)[keyof typeof CloseHow]
export type CloseQuestion = { refuse: string; how?: undefined; text?: undefined } | { how: CloseHow; text: string; refuse?: undefined }

type CloseOptions = { before?: () => unknown; whileBusy?: boolean; isAsked?: boolean }

export function closeQuestion(a: Pick<Agent, 'state' | 'monitors' | 'title' | 'pane' | 'jobId'>, place: string, whileBusy = false): CloseQuestion {
  if (!whileBusy && (a.state === AgentState.Working || a.state === AgentState.Needs)) return { refuse: t('hub.close.refuseBusy') }
  const live = a.monitors.filter(m => m.state !== MonitorState.Ended).length
  const words = { place, title: a.title, also: live ? t('hub.close.alsoMonitors', { n: live }) : '' }
  if (a.pane && a.jobId) return { how: CloseHow.TabJob, text: t('hub.close.tabJob', words) }
  if (a.pane) return { how: CloseHow.Tab, text: t('hub.close.tab', words) }
  if (a.jobId) return { how: CloseHow.Job, text: t('hub.close.job', words) }
  return { refuse: t('hub.close.outside', words) }
}

export const Closable = { Yes: 'yes', Busy: 'busy', Never: 'never' } as const
export type Closable = (typeof Closable)[keyof typeof Closable]

export function closable(a: Agent): Closable {
  if (closeQuestion(a, '').refuse === undefined) return Closable.Yes
  return a.state === AgentState.Working || a.state === AgentState.Needs ? Closable.Busy : Closable.Never
}

const HoldReason = { Gone: 'gone', Busy: 'busy', Changed: 'changed' } as const
type HoldReason = (typeof HoldReason)[keyof typeof HoldReason]
function closeHolds(a: Agent, now: Agent | undefined, place: string, whileBusy = false): { how: CloseHow } | { refuse: string; reason: HoldReason } {
  const q = closeQuestion(a, place, whileBusy)
  if (q.refuse !== undefined) return { refuse: q.refuse, reason: HoldReason.Busy }
  const again = now ? closeQuestion(now, place, whileBusy) : null
  if (!now || again?.how !== q.how || now.pane?.window !== a.pane?.window || now.jobId !== a.jobId) {
    return { refuse: again?.refuse ?? '', reason: !now ? HoldReason.Gone : again?.refuse !== undefined ? HoldReason.Busy : HoldReason.Changed }
  }
  return { how: q.how }
}

function answerRefused(a: Pick<Agent, 'need' | 'pane' | 'jobId'>, hosted = false): Result | null {
  if (a.need !== Need.Permission) return info(t('hub.notes.answerKeys'), 'not-waiting')
  if (!a.pane && !hosted) return warn(t('hub.notes.openToAnswer'))
  return null
}

const stoppedOf = (agents: readonly Agent[]): Agent[] => agents.filter(a => a.stopped && a.jobId && !watches(a))

function restartAllCheck(agents: readonly Agent[]): Check & { ids: string[] } {
  const stopped = stoppedOf(agents)
  if (!stopped.length) return { refuse: t('hub.notes.noneStopped'), ids: [] }
  return { question: t('hub.notes.restartAllAsk', { n: stopped.length }), ids: stopped.map(a => a.id) }
}

export type AgentServices = {
  answer(a: Agent, allow: boolean): Promise<Result>
  close(a: Agent, place: string, o?: CloseOptions): Promise<Result>
  restart(a: Agent): Promise<Result>
  restartAllCheck(): Check & { ids: string[] }
  restartAll(ids: readonly string[]): Promise<Result>
  stopMonitorCheck(m: Monitored): Check
  stopMonitor(m: Monitored): Promise<Result>
  start(spec: LaunchSpec, again?: Again, key?: string): Promise<Result<{ name: string; jobId?: string; isHeld?: boolean }>>
  seen(a: Pick<Agent, 'id'>): void
}

const ANSWER_SETTLE_MS = 2000
const RESPAWN_MS = 60_000

export function agentServices(w: AgentWorld): AgentServices {
  const answering = new Set<string>()
  const answered = new Map<string, { screen: string; at: number }>()

  async function answer(a: Agent, allow: boolean): Promise<Result> {
    const said = (fields: Fields) => w.log.info('permission answered', { id: a.id, allow, ...fields })
    const hosted = Boolean(w.host && a.jobId && w.host.has(a.jobId))
    const refused = answerRefused(a, hosted)
    if (refused || (!a.pane && !hosted)) {
      said({ ok: false, reason: a.need !== Need.Permission ? 'not a permission prompt' : 'background agent' })
      return refused ?? info('')
    }
    if (answering.has(a.id)) {
      said({ ok: false, reason: 'already answering' })
      return info('')
    }
    answering.add(a.id)
    try {
      if (a.pane) return await press(a, w.tabs, a.pane.pane, allow, said)
      const host = w.host!
      const hostTabs: Tmux = (...args) => (args[0] === 'capture-pane' ? host.capture(a.jobId!) : args[0] === 'send-keys' ? host.answer(a.jobId!, args.at(-1) ?? '') : Promise.resolve({ ok: false, out: '', err: 'unsupported', exit: 1 }))
      return await press(a, hostTabs, `${a.jobId}:`, allow, said)
    } finally {
      answering.delete(a.id)
    }
  }

  async function press(a: Agent, tabs: Tmux, pane: string, allow: boolean, said: (fields: Fields) => void): Promise<Result> {
    const { screen, why } = await promptShown(tabs, pane, a.cmd, sessionWaiting(w.claudeDir, a, w.log), allow, a.coder)
    if (why) {
      said({ ok: false, reason: why })
      return warn(t(why === NotShown.SeveralLines ? 'hub.notes.severalLines' : why === NotShown.Cut ? 'hub.notes.tooLong' : 'hub.notes.noPrompt', { title: a.title }))
    }
    const last = answered.get(a.id)
    if (last && last.screen === screen && w.now() - last.at < ANSWER_SETTLE_MS) {
      said({ ok: false, reason: 'already answered' })
      return info('')
    }
    const sent = await tabs('send-keys', '-t', pane, answerKey(allow))
    if (sent.ok) {
      for (const [id, x] of answered) if (w.now() - x.at >= ANSWER_SETTLE_MS) answered.delete(id)
      answered.set(a.id, { screen, at: w.now() })
    }
    said({ ok: sent.ok, ...(sent.ok ? {} : { err: sent.err }) })
    const what = permissionTool(a.cmd)
    if (!sent.ok) return bad(t(allow ? 'hub.notes.allowFailed' : 'hub.notes.denyFailed', { what, err: brief(sent.err) }))
    return allow ? ok(t('hub.notes.allowed', { what })) : warn(t('hub.notes.denied', { what }), true)
  }

  async function close(a: Agent, place: string, o: CloseOptions = {}): Promise<Result> {
    const q = closeHolds(a, w.agents().find(x => x.id === a.id), place, o.whileBusy)
    if ('refuse' in q) {
      w.log.info('agent closed', { id: a.id, ok: false, reason: q.reason })
      return info(q.refuse, 'cannot-close')
    }
    await o.before?.()
    const done = (r: RunResult, what: string): Result => {
      w.log.info('agent closed', { id: a.id, how: q.how, ok: r.ok, ...(r.ok ? {} : { err: r.err }) })
      return r.ok ? ok(what) : bad(t('hub.notes.closeFailed', { title: a.title, err: brief(r.err) }))
    }
    const jobId = a.jobId as string
    const words = { place, title: a.title, resume: a.coder ? `agy --conversation ${a.id}` : w.host?.has(jobId) ? `claude --resume ${a.id}` : `claude attach ${jobId}` }
    const stopJob = () => (w.host?.has(jobId) ? w.host.stop(jobId) : w.run([w.claude, 'stop', jobId]))
    const killTab = () => closeTab(w, a.pane?.window ?? '')
    const dropTerm = async () => {
      const name = `term-${termAgent(a)}`
      const r = await w.tabs('kill-session', '-t', `=${name}`)
      if (r.ok) w.log.info('agent terminal closed', { id: name })
    }
    if (q.how === CloseHow.TabJob) {
      const stop = await stopJob()
      if (!stop.ok) return done(stop, '')
      await dropTerm()
      return done(await killTab(), t('hub.notes.closedTabJob', words))
    }
    if (q.how === CloseHow.Tab) {
      const r = await killTab()
      if (r.ok) await dropTerm()
      return done(r, t('hub.notes.closedTab', words))
    }
    if (a.failed) {
      const rm = await (w.host?.has(jobId) ? w.host.remove(jobId) : w.run([w.claude, 'rm', jobId]))
      if (rm.ok) await dropTerm()
      return done(rm, t(a.coder ? 'hub.notes.removedAgyJob' : 'hub.notes.removedJob', words))
    }
    const stop = await stopJob()
    if (stop.ok) await dropTerm()
    return done(stop, t('hub.notes.stoppedJob', words))
  }

  async function respawn(a: Agent): Promise<RunResult> {
    const jobId = a.jobId as string
    const r = await respawnOnce(jobId, () => (w.host?.has(jobId) ? w.host.restart(jobId) : w.run([w.claude, 'respawn', jobId], { timeout: RESPAWN_MS })))
    w.log.info('agent restarted', { id: a.jobId, title: a.title, ok: r.ok, ...(r.ok ? {} : { err: r.err }) })
    return r
  }

  async function restart(a: Agent): Promise<Result> {
    if (!a.stopped || !a.jobId) return info(t('hub.notes.notStopped', { title: a.title }), 'not-stopped')
    const r = await respawn(a)
    if (r.ok) return ok(t('hub.notes.restarted', { title: a.title }))
    const untrusted = holdRestart(a, r.err, false, () => restart(a))
    return bad(untrusted ?? t('hub.notes.restartFailed', { title: a.title, err: brief(r.err) }))
  }

  async function restartAll(ids: readonly string[]): Promise<Result> {
    const still = stoppedOf(w.agents()).filter(a => ids.includes(a.id))
    let n = 0
    for (const a of still) if ((await restart(a)).isOk) n++
    const message = t('hub.notes.restartedAll', { ok: n, n: still.length })
    return n === still.length ? ok(message) : bad(message)
  }

  const stopMonitor = (m: Monitored): Promise<Result> => stopOneMonitor(m, { ...w, close: a => close(a, '', { whileBusy: true }) })

  async function madeWorktree(spec: TaskSpec, repo: string, name: string): Promise<{ spec: TaskSpec } | { err: string }> {
    const made = await newWorktree({ run: w.run, log: w.log, fetch: w.fetchFirst?.() }, repo, name, dir => `worktree-${dir}`)
    if ('err' in made) return made
    return { spec: { ...spec, cwd: made.path, worktree: false, hub: [...(spec.hub ?? []), MADE_WORKTREE] } }
  }

  async function start(asked: LaunchSpec, again?: Again, key?: string): Promise<Result<{ name: string; jobId: string }>> {
    let spec = asked
    let plan = launch(spec)
    const repo = spec.kind === SpecKind.Task ? worktreeRepo(spec, plan) : null
    if (spec.kind === SpecKind.Task && repo) {
      const made = await madeWorktree(spec, repo, slug(plan.name))
      if ('err' in made) return { ...bad(t('agents.sandbox.worktreeFailed', { path: repo, err: brief(made.err) })), data: { name: plan.name, jobId: '' } }
      spec = made.spec
      plan = launch(spec)
    }
    return startPlan(plan, spec, again, key)
  }

  async function startPlan(plan: LaunchPlan, spec: LaunchSpec, again?: Again, key?: string): Promise<Result<{ name: string; jobId: string; isHeld?: boolean }>> {
    const r = await startInBackground({ spawn: w.spawn, claude: w.claude, host: w.host, log: w.log, now: w.now, home: w.home, sandboxHost: w.sandboxHost }, plan, spec.cwd, { id: key ?? plan.name, kind: BgWhatKind.Agent, title: spec.kind === SpecKind.Task && spec.prompt ? brief(spec.prompt.split('\n')[0], 80) : undefined, again: again ?? (() => startPlan(plan, spec)), fields: { kind: spec.kind } })
    const data = { name: plan.name, jobId: r.jobId }
    if (r.refused) return { ...bad(r.refused), data: { ...data, ...(r.isHeld ? { isHeld: true } : {}) } }
    if (!r.ran) return { ...bad(t('hub.notes.startFailed', { err: brief(r.err) })), data }
    if (r.err) return { ...bad(t('hub.notes.bgFailed', { err: brief(clean(r.out).trim()) })), data }
    return { ...ok(t('hub.notes.startedBg', { name: plan.name })), data }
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
