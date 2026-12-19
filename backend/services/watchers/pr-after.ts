import { errorMessage } from '../../core/log.ts'
import type { Logger } from '../../core/log.ts'
import { type ForgeApp, FollowUntil, Gate, find } from '../../settings/automations.ts'
import { sharedEngine } from '../proposals/kinds.ts'
import { loadProposal, removeProposal } from './babysit.ts'
import type { Job } from './forge.ts'
import { blockingOf, reportChecks } from './pr-checks.ts'
import { filled, isDict, show } from './reply.ts'
import { type Emit, type State, settings } from './shared.ts'

const Phase = { Ask: 'ask', Follow: 'follow', Over: 'over' } as const
type Phase = (typeof Phase)[keyof typeof Phase]

const HOUR_MS = 3600_000
export const ASK_MS = 2 * HOUR_MS
export const START_MS = 10 * 60_000
export const MOST_MS = 24 * HOUR_MS

export type After = { sha: string; base: string; until: FollowUntil; phase: Phase; at: number; isSeen: boolean; proposal: string }
export type Merged = { url: string; branch: string; base: string; sha: string }
export type MergeRun = { checks: Job[]; runs_open: boolean; url: string }
export type Ask = (req: Record<string, unknown>, session: string) => Promise<string>

export type AfterCx = { state: State; emit: Emit; log: Pick<Logger, 'info' | 'warn' | 'error'>; now: () => number; stuckAfter: number }

export const askToFollow: Ask = async (req, session) => {
  const made = await sharedEngine().propose(req, { session, pane: process.env.TMUX_PANE ?? '', tmux: process.env.TMUX ?? '' })
  return made.p.id
}

const isPhase = (v: unknown): v is Phase => Object.values(Phase).some(p => p === v)
const isUntil = (v: unknown): v is FollowUntil => Object.values(FollowUntil).some(u => u === v)

export function afterOf(state: State): After | null {
  const a = state.after
  if (!isDict(a) || typeof a.sha !== 'string' || typeof a.base !== 'string' || typeof a.at !== 'number' || !isPhase(a.phase) || !isUntil(a.until)) return null
  return { sha: a.sha, base: a.base, until: a.until, phase: a.phase, at: a.at, isSeen: a.isSeen === true, proposal: typeof a.proposal === 'string' ? a.proposal : '' }
}

const WORDS: Record<FollowUntil, string> = { finishes: 'until it finishes', passes: 'until it passes', fails: 'until it fails or finishes' }

const following = (a: After): string => `following ${a.base} for ${a.sha.slice(0, 8)} ${WORDS[a.until]}`

export async function startAfter(cx: AfterCx, pr: Merged, app: ForgeApp, session: string, ask: Ask): Promise<boolean> {
  const rule = find(settings().automations, app, 'after', 'monitored')
  if (!rule || !pr.sha) return false
  const until = isUntil(rule.opt) ? rule.opt : FollowUntil.Finishes
  const a: After = { sha: pr.sha, base: pr.base, until, phase: Phase.Follow, at: cx.now(), isSeen: false, proposal: '' }
  if (rule.gate !== Gate.Auto) {
    try {
      a.proposal = await ask({ kind: 'follow', prUrl: pr.url, branch: pr.branch, base: pr.base, sha: pr.sha, until }, session)
      a.phase = Phase.Ask
    } catch (err) {
      cx.log.error('follow not proposed', { id: pr.url, err: errorMessage(err) })
      cx.emit('error', `couldn't ask whether to watch ${pr.base} after the merge, so the watch ends: ${errorMessage(err)}`)
      return false
    }
  }
  cx.state.after = a
  cx.log.info('after merge', { id: pr.url, base: a.base, sha: a.sha, until, phase: a.phase })
  cx.emit('after', a.phase === Phase.Ask ? `waiting for the user in Approvals: watch ${a.base} for ${a.sha.slice(0, 8)} ${WORDS[until]}?` : following(a))
  return true
}

export function answerAfter(cx: Pick<AfterCx, 'state' | 'emit' | 'now'>, isYes: boolean): void {
  const a = afterOf(cx.state)
  if (a?.phase !== Phase.Ask) return
  cx.state.after = { ...a, phase: isYes ? Phase.Follow : Phase.Over, at: cx.now() }
  if (isYes) cx.emit('after', following(a))
}

function over(cx: AfterCx, a: After, why: string): true {
  cx.state.after = { ...a, phase: Phase.Over }
  cx.emit('done', `${why}, so the watch ends`)
  cx.log.info('watch ended', { why: 'after', base: a.base, sha: a.sha })
  return true
}

function waitForAnswer(cx: AfterCx, a: After): boolean {
  if (!loadProposal(a.proposal)) return over(cx, a, `the question about watching ${a.base} was withdrawn`)
  if (cx.now() - a.at <= ASK_MS || !removeProposal(a.proposal)) return false
  return over(cx, a, `nobody answered about watching ${a.base} in ${ASK_MS / HOUR_MS} hours`)
}

export async function stepAfter(cx: AfterCx, read: (sha: string, base: string) => Promise<MergeRun>): Promise<boolean> {
  const a = afterOf(cx.state)
  if (!a || a.phase === Phase.Over) return over(cx, a ?? { sha: '', base: '', until: FollowUntil.Finishes, phase: Phase.Over, at: 0, isSeen: false, proposal: '' }, 'nothing is left to watch')
  if (a.phase === Phase.Ask) return waitForAnswer(cx, a)
  const run = await read(a.sha, a.base)
  const waited = cx.now() - a.at
  const sh = a.sha.slice(0, 8)
  if (!run.checks.length) return !filled(run.runs_open) && waited > START_MS && over(cx, a, `no pipeline started on ${a.base} for ${sh} in ${START_MS / 60_000} minutes`)
  if (!a.isSeen) {
    cx.state.after = { ...a, isSeen: true }
    if (run.url) cx.emit('after', `its pipeline ${show(run.url)}`)
  }
  const result = reportChecks({ sha: a.sha, checks: run.checks, runs_open: run.runs_open, isFresh: !a.isSeen }, cx.state, cx.stuckAfter, cx.emit)
  const now = { ...a, isSeen: true }
  const failed = blockingOf(run.checks).find(c => c.status === 'failed')
  if (a.until === FollowUntil.Fails && failed) return over(cx, now, `${failed.name} failed on ${a.base}`)
  if (result && !(a.until === FollowUntil.Passes && result === 'failed')) return over(cx, now, `the pipeline on ${a.base} ${result} for ${sh}`)
  return waited > MOST_MS && over(cx, now, `the pipeline on ${a.base} is still not done ${MOST_MS / HOUR_MS} hours on`)
}
