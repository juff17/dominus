import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type { Again, AgainResult } from '../../agents/holds.ts'
import { Role, SpecKind, type TicketSpec, coderRefusal, roleFact, slug } from '../../agents/launch.ts'
import { isRecord } from '../../core/json.ts'
import { Scope, isTesting } from '../../core/scope.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { prRef } from '../../core/pr-label.ts'
import { MADE_WORKTREE } from '../../core/prompts/shared.ts'
import type { Runner } from '../../core/proc.ts'
import { SAFE_GIT } from '../../core/git.ts'
import { readStateFile, updateStateFile } from '../../core/state-file.ts'
import { steadyClock } from '../../core/steady.ts'
import { t } from '../../core/text.ts'
import { type Rule, appOf, live } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import type { Result } from '../../core/result.ts'
import { monitorsDir } from './attach.ts'
import { remoteKey, repoKey } from '../../clients/forge/checkout.ts'
import type { HostResult, Pr } from '../../clients/forge/prs.ts'
import { DueAct, dueRule } from './autostart.ts'
import { ForgeId } from '../../core/forge.ts'
import { type EnvironmentWorld, pickEnvironment, roleSettings } from '../settings/public.ts'

export const reviewAgentsFile = (): string => join(monitorsDir(), 'review-agents.json')

export const RETRY_MS = 10 * 60_000
const KEEP_MS = 90 * 24 * 3600 * 1000

export type Started = Record<string, { at: number; job: string }>

export type Due = { pr: Pr; scope: Scope; env: string }

const WORDS = 'monitors.reviewAgents'

const ReviewAgentState = { Started: 'started', NoClone: 'no-clone', Failed: 'failed' } as const
type ReviewAgentState = (typeof ReviewAgentState)[keyof typeof ReviewAgentState]
export type ReviewState = { state: ReviewAgentState; note: string }

const startedOf = (raw: unknown): Started =>
  isRecord(raw)
    ? Object.fromEntries(
        Object.entries(raw).flatMap(([url, r]) => (isRecord(r) && typeof r.at === 'number' ? [[url, { at: r.at, job: typeof r.job === 'string' ? r.job : '' }]] : [])),
      )
    : {}

const readStarted = (file: string, log?: Pick<Logger, 'warn'>): Started => readStateFile({ file, parse: startedOf, log, unreadable: 'review agent records unreadable' })

export const MOST_STARTS = 5

const askedRule = (pr: Pr, rules: readonly Rule[]): Rule | undefined => (pr.asked && !pr.mine ? live(rules, appOf(pr.forge), 'asked').find(r => r.act === Role.Review) : undefined)

function dueOf(pr: Pr, rules: readonly Rule[], now: number): Due | null {
  const rule = askedRule(pr, rules) ?? dueRule(pr, rules, DueAct.Review, now)
  if (!rule) return null
  const scope = rule.scope ?? Scope.Review
  return { pr, scope, env: isTesting(scope) ? (rule.env ?? '') : '' }
}

export function reviewsDue(hosts: readonly HostResult[], rules: readonly Rule[], now: number, started: Started, busy: (key: string) => boolean): Due[] {
  return hosts
    .filter(h => h.ok)
    .flatMap(h => h.prs.filter(pr => !started[pr.url] && !busy(pr.url)).flatMap(pr => dueOf(pr, rules, now) ?? []))
}

export const headRef = (pr: Pick<Pr, 'forge' | 'number'>): string => (pr.forge === ForgeId.Gh ? `refs/pull/${pr.number}/head` : `refs/merge-requests/${pr.number}/head`)

export const prWorktree = (clone: string, pr: Pick<Pr, 'forge' | 'number' | 'head'>): string =>
  join(clone, '.claude', 'worktrees', `review-${pr.forge === ForgeId.Gh ? 'pr' : 'mr'}-${pr.number}-${slug(pr.head)}`.slice(0, 60))

const refOf = (pr: Pick<Pr, 'forge' | 'repo' | 'number'>): string => `${pr.repo} ${prRef(pr.forge, pr.number)}`

const prSpec = (pr: Pr, clone: string, worktree: string, sha: string) => ({
  kind: SpecKind.Ticket,
  fix: false,
  url: pr.url,
  lines: [roleFact(Role.Review), `Repo: ${clone}`, `Worktree: ${worktree} (detached at the PR's head, ${sha.slice(0, 12)})`],
  hub: [MADE_WORKTREE],
  cwd: worktree,
})

export type TestEnv = { line: string; env: Record<string, string> }

export function reviewSpec(pr: Pr, clone: string, worktree: string, sha: string, v: Settings, scope: Scope, testEnv?: TestEnv): TicketSpec {
  const { model, mode, effort } = roleSettings(v, Role.Review)
  const base = { ...prSpec(pr, clone, worktree, sha), coder: v['general.coder'], role: Role.Review, scope, proof: pr.mine && isTesting(scope), name: `review ${refOf(pr)}`, model, mode, effort }
  if (!isTesting(scope)) return { ...base, readOnly: true }
  if (!testEnv) return base
  return { ...base, hub: [...base.hub, testEnv.line], env: testEnv.env }
}

export type ReviewAgentsWorld = EnvironmentWorld & {
  run: Runner
  start: (spec: TicketSpec, id: string, again: Again) => Promise<{ err: string; jobId: string }>
  settings: () => Settings
  file: string
  now: () => number
  log: Pick<Logger, 'info' | 'warn' | 'error' | 'debug'>
}

export type ReviewAgents = {
  check: (hosts: readonly HostResult[], checkouts: ReadonlyMap<string, string>) => Promise<void>
  states: () => Map<string, ReviewState>
}

export function reviewAgents(w: ReviewAgentsWorld): ReviewAgents {
  const passed = steadyClock(w.now)
  const starting = new Set<string>()
  const missed = new Map<string, ReviewState & { at: number }>()
  const turns = new Map<string, Promise<unknown>>()
  let started = readStarted(w.file, w.log)

  const git = async (args: string[]): Promise<string> => {
    const r = await w.run(['git', ...SAFE_GIT, ...args], { timeout: 120_000 })
    if (!r.ok) throw new Error(r.err || `git ${args[0]} exited ${r.exit}`)
    return r.out.trim()
  }

  function inTurn<T>(clone: string, job: () => Promise<T>): Promise<T> {
    const mine = (turns.get(clone) ?? Promise.resolve()).then(job, job)
    turns.set(clone, mine)
    return mine
  }

  async function remoteOf(clone: string, pr: Pr): Promise<string> {
    const want = repoKey(pr.host, pr.repo)
    const lines = (await git(['-C', clone, 'remote', '-v'])).split('\n')
    const hit = lines.map(l => l.split(/\s+/)).find(([, url]) => url && remoteKey(url) === want)
    if (!hit) throw new Error(`no remote of ${clone} is ${want}`)
    return hit[0]
  }

  async function prepare(clone: string, pr: Pr): Promise<{ worktree: string; sha: string }> {
    const remote = await remoteOf(clone, pr)
    await git(['-C', clone, 'fetch', '--quiet', '--upload-pack=git-upload-pack', '--end-of-options', remote, headRef(pr)])
    const sha = await git(['-C', clone, 'rev-parse', '--verify', 'FETCH_HEAD^{commit}'])
    const worktree = prWorktree(clone, pr)
    if (existsSync(worktree)) await git(['-C', worktree, 'checkout', '--quiet', '--detach', sha])
    else await git(['-C', clone, 'worktree', 'add', '--quiet', '--detach', worktree, sha])
    return { worktree, sha }
  }

  async function startOne(due: Due, clone: string): Promise<void> {
    const { pr, scope } = due
    const key = pr.url
    const began = w.now()
    w.log.debug('review agent starting', { id: pr.url, scope, cwd: clone, ...(due.env ? { env: due.env } : {}) })
    let err = coderRefusal(reviewSpec(pr, clone, clone, '', w.settings(), scope, due.env ? { line: '', env: {} } : undefined)) ?? ''
    let job = ''
    const picked = due.env && !err ? pickEnvironment(refOf(pr), Role.Review, scope, due.env, w) : null
    if (picked && 'isOk' in picked) err = picked.message
    const testEnv = picked && !('isOk' in picked) ? picked : null
    if (!err)
      try {
        const { worktree, sha } = await inTurn(clone, () => prepare(clone, pr))
        const unopened: Result | null = testEnv ? testEnv.open() : null
        if (unopened) throw new Error(unopened.message)
        const v = w.settings()
        const spec = reviewSpec(pr, clone, worktree, sha, v, scope, testEnv ? { line: testEnv.line, env: testEnv.env() } : undefined)
        const r = await w.start(spec, pr.url, () => startAgain(due, clone))
        err = r.err
        job = r.jobId
      } catch (e) {
        err = e instanceof Error ? e.message : String(e)
      }
    if (err) {
      testEnv?.failed()
      missed.set(key, { state: ReviewAgentState.Failed, note: t(`${WORDS}.failed`, { err }), at: passed() })
      w.log.error('review agent not started', { id: pr.url, scope, err, ms: w.now() - began })
      return
    }
    testEnv?.started(job)
    missed.delete(key)
    const at = w.now()
    started = { ...started, [key]: { at, job } }
    try {
      started = updateStateFile(
        { file: w.file, parse: startedOf },
        onDisk => Object.fromEntries([...Object.entries(onDisk).filter(([, r]) => at - r.at < KEEP_MS), [key, { at, job }]]),
        true,
      )
    } catch (err) {
      w.log.error('review agent record not written', { id: pr.url, path: w.file, err: errorMessage(err) })
    }
    w.log.info('review agent started', { id: pr.url, scope, job, ms: at - began })
  }

  async function startAgain(due: Due, clone: string): Promise<AgainResult> {
    const key = due.pr.url
    if (starting.has(key)) return { isOk: true, message: t(`${WORDS}.started`) }
    starting.add(key)
    try {
      await startOne(due, clone)
    } finally {
      starting.delete(key)
    }
    const why = missed.get(key)
    return why ? { isOk: false, message: why.note } : { isOk: true, message: t(`${WORDS}.started`) }
  }

  async function check(hosts: readonly HostResult[], checkouts: ReadonlyMap<string, string>): Promise<void> {
    const now = w.now()
    const recent = (key: string) => {
      const m = missed.get(key)
      return m?.state === ReviewAgentState.Failed && passed() - m.at < RETRY_MS
    }
    const due = reviewsDue(hosts, w.settings().automations, now, started, key => starting.has(key) || recent(key))
    const go: Promise<void>[] = []
    for (const one of due) {
      const { pr } = one
      const key = pr.url
      const clone = checkouts.get(repoKey(pr.host, pr.repo))
      if (!clone) {
        if (missed.get(key)?.state !== ReviewAgentState.NoClone) w.log.info('review agent skipped', { id: pr.url, why: 'no clone' })
        missed.set(key, { state: ReviewAgentState.NoClone, note: t(`${WORDS}.noClone`, { repo: pr.repo }), at: passed() })
        continue
      }
      if (starting.size >= MOST_STARTS) break
      starting.add(key)
      go.push(startOne(one, clone).finally(() => starting.delete(key)))
    }
    await Promise.all(go)
  }

  function stateOf(url: string): ReviewState {
    const m = missed.get(url)
    return started[url] || !m ? { state: ReviewAgentState.Started, note: t(`${WORDS}.started`) } : { state: m.state, note: m.note }
  }

  function states(): Map<string, ReviewState> {
    const urls = new Set([...missed.keys(), ...Object.keys(started)])
    return new Map([...urls].map(url => [url, stateOf(url)]))
  }

  return { check, states }
}
