import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type { Again, AgainResult } from '../../agents/holds.ts'
import { ROLES, Role, SpecKind, type TicketSpec, slug } from '../../agents/launch.ts'
import { isRecord } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import { prRef } from '../../core/pr-label.ts'
import { MADE_WORKTREE } from '../../core/prompts/shared.ts'
import type { Runner } from '../../core/proc.ts'
import { SAFE_GIT } from '../proposals/forge.ts'
import { readStateFile, updateStateFile } from '../../core/state-file.ts'
import { t } from '../../core/text.ts'
import { type Rule, appOf, live } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import type { Result } from '../result.ts'
import { type EnvironmentWorld, pickEnvironment } from '../tickets/environment.ts'
import { roleSettings } from '../tickets/roles.ts'
import { monitorsDir } from './attach.ts'
import { remoteKey, repoKey } from './checkout.ts'
import type { HostResult, Pr } from './forge.ts'
import { DueAct, isDue } from './autostart.ts'
import { ForgeId } from '../../core/forge.ts'

export const reviewAgentsFile = (): string => join(monitorsDir(), 'review-agents.json')

export const RETRY_MS = 10 * 60_000
const KEEP_MS = 90 * 24 * 3600 * 1000

export type Started = Record<string, { at: number; job: string }>

export type PrRole = typeof Role.Review | typeof Role.Test
export type Due = { pr: Pr; role: PrRole; env: string }

const PR_ROLES = ROLES.filter((r): r is PrRole => r !== Role.Work)
const WORDS = { review: 'monitors.reviewAgents', test: 'monitors.testAgents' } as const
const WORST = ['failed', 'no-clone', 'started'] as const

const keyOf = (url: string, role: PrRole): string => (role === Role.Review ? url : `${url}#${role}`)

const ReviewAgentState = { Started: 'started', NoClone: 'no-clone', Failed: 'failed' } as const
type ReviewAgentState = (typeof ReviewAgentState)[keyof typeof ReviewAgentState]
export type ReviewState = { state: ReviewAgentState; note: string }

const startedOf = (raw: unknown): Started =>
  isRecord(raw)
    ? Object.fromEntries(
        Object.entries(raw).flatMap(([url, r]) => (isRecord(r) && typeof r.at === 'number' ? [[url, { at: r.at, job: typeof r.job === 'string' ? r.job : '' }]] : [])),
      )
    : {}

export const readStarted = (file: string, log?: Pick<Logger, 'warn'>): Started => readStateFile({ file, parse: startedOf, log, unreadable: 'review agent records unreadable' })

export const MOST_STARTS = 5

const askedRule = (pr: Pr, role: PrRole, rules: readonly Rule[]): Rule | undefined => (pr.asked && !pr.mine ? live(rules, appOf(pr.forge), 'asked').find(r => r.act === role) : undefined)
const wants = (pr: Pr, role: PrRole, rules: readonly Rule[], now: number): boolean => !!askedRule(pr, role, rules) || (role === Role.Review && isDue(pr, rules, DueAct.Review, now))

export function reviewsDue(hosts: readonly HostResult[], rules: readonly Rule[], now: number, started: Started, busy: (key: string) => boolean): Due[] {
  return hosts
    .filter(h => h.ok)
    .flatMap(h => h.prs.flatMap(pr => PR_ROLES.map(role => ({ pr, role, env: role === Role.Test ? (askedRule(pr, role, rules)?.env ?? '') : '' }))))
    .filter(({ pr, role }) => !started[keyOf(pr.url, role)] && !busy(keyOf(pr.url, role)) && wants(pr, role, rules, now))
}

export const headRef = (pr: Pick<Pr, 'forge' | 'number'>): string => (pr.forge === ForgeId.Gh ? `refs/pull/${pr.number}/head` : `refs/merge-requests/${pr.number}/head`)

export const prWorktree = (clone: string, pr: Pick<Pr, 'forge' | 'number' | 'head'>, role: PrRole): string =>
  join(clone, '.claude', 'worktrees', `${role}-${pr.forge === ForgeId.Gh ? 'pr' : 'mr'}-${pr.number}-${slug(pr.head)}`.slice(0, 60))

export const refOf = (pr: Pick<Pr, 'forge' | 'repo' | 'number'>): string => `${pr.repo} ${prRef(pr.forge, pr.number)}`

const prSpec = (pr: Pr, clone: string, worktree: string, sha: string) => ({
  kind: SpecKind.Ticket,
  fix: false,
  url: pr.url,
  lines: [`Repo: ${clone}`, `Worktree: ${worktree} (detached at the PR's head, ${sha.slice(0, 12)})`],
  hub: [MADE_WORKTREE],
  cwd: worktree,
})

export function reviewSpec(pr: Pr, clone: string, worktree: string, sha: string, v: Settings): TicketSpec {
  const { model, mode, effort } = roleSettings(v, Role.Review)
  return { ...prSpec(pr, clone, worktree, sha), role: Role.Review, name: `review ${refOf(pr)}`, model, mode, effort, readOnly: [clone, worktree] }
}

export type TestEnv = { line: string; env: Record<string, string> }

export function testSpec(pr: Pr, clone: string, worktree: string, sha: string, v: Settings, testEnv?: TestEnv): TicketSpec {
  const { model, mode, effort, sandbox } = roleSettings(v, Role.Test)
  const base = prSpec(pr, clone, worktree, sha)
  if (!testEnv) return { ...base, role: Role.Test, name: `test ${refOf(pr)}`, model, mode, effort, sandbox }
  return { ...base, hub: [...base.hub, testEnv.line], env: testEnv.env, role: Role.Test, name: `test ${refOf(pr)}`, model, mode, effort, sandbox: false }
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
  const starting = new Set<string>()
  const missed = new Map<string, ReviewState & { at: number }>()
  const turns = new Map<string, Promise<unknown>>()
  let started = readStarted(w.file, w.log)

  const git = async (args: string[]): Promise<string> => {
    const r = await w.run(['git', ...args], { timeout: 120_000 })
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

  async function prepare(clone: string, pr: Pr, role: PrRole): Promise<{ worktree: string; sha: string }> {
    const remote = await remoteOf(clone, pr)
    await git([...SAFE_GIT, '-C', clone, 'fetch', '--quiet', '--upload-pack=git-upload-pack', '--end-of-options', remote, headRef(pr)])
    const sha = await git(['-C', clone, 'rev-parse', '--verify', 'FETCH_HEAD^{commit}'])
    const worktree = prWorktree(clone, pr, role)
    if (existsSync(worktree)) await git(['-C', worktree, 'checkout', '--quiet', '--detach', sha])
    else await git(['-C', clone, 'worktree', 'add', '--quiet', '--detach', worktree, sha])
    return { worktree, sha }
  }

  async function startOne(due: Due, clone: string): Promise<void> {
    const { pr, role } = due
    const key = keyOf(pr.url, role)
    const began = w.now()
    w.log.debug('review agent starting', { id: pr.url, role, cwd: clone, ...(due.env ? { env: due.env } : {}) })
    let err = ''
    let job = ''
    const picked = due.env ? pickEnvironment(refOf(pr), Role.Test, due.env, w.settings(), w) : null
    if (picked && 'isOk' in picked) err = picked.message
    const testEnv = picked && !('isOk' in picked) ? picked : null
    if (!err)
      try {
        const { worktree, sha } = await inTurn(clone, () => prepare(clone, pr, role))
        const unopened: Result | null = testEnv ? testEnv.open() : null
        if (unopened) throw new Error(unopened.message)
        const v = w.settings()
        const spec = role === Role.Test ? testSpec(pr, clone, worktree, sha, v, testEnv ? { line: testEnv.line, env: testEnv.env() } : undefined) : reviewSpec(pr, clone, worktree, sha, v)
        const r = await w.start(spec, pr.url, () => startAgain(due, clone))
        err = r.err
        job = r.jobId
      } catch (e) {
        err = e instanceof Error ? e.message : String(e)
      }
    if (err) {
      testEnv?.failed()
      missed.set(key, { state: ReviewAgentState.Failed, note: t(`${WORDS[role]}.failed`, { err }), at: w.now() })
      w.log.error('review agent not started', { id: pr.url, role, err, ms: w.now() - began })
      return
    }
    testEnv?.started(job)
    missed.delete(key)
    const at = w.now()
    started = updateStateFile(
      { file: w.file, parse: startedOf },
      onDisk => Object.fromEntries([...Object.entries(onDisk).filter(([, r]) => at - r.at < KEEP_MS), [key, { at, job }]]),
      true,
    )
    w.log.info('review agent started', { id: pr.url, role, job, ms: at - began })
  }

  async function startAgain(due: Due, clone: string): Promise<AgainResult> {
    const key = keyOf(due.pr.url, due.role)
    if (starting.has(key)) return { isOk: true, message: t(`${WORDS[due.role]}.started`) }
    starting.add(key)
    try {
      await startOne(due, clone)
    } finally {
      starting.delete(key)
    }
    const why = missed.get(key)
    return why ? { isOk: false, message: why.note } : { isOk: true, message: t(`${WORDS[due.role]}.started`) }
  }

  async function check(hosts: readonly HostResult[], checkouts: ReadonlyMap<string, string>): Promise<void> {
    const now = w.now()
    const recent = (key: string) => {
      const m = missed.get(key)
      return m?.state === ReviewAgentState.Failed && now - m.at < RETRY_MS
    }
    const due = reviewsDue(hosts, w.settings().automations, now, started, key => starting.has(key) || recent(key))
    const go: Promise<void>[] = []
    for (const one of due) {
      const { pr, role } = one
      const key = keyOf(pr.url, role)
      const clone = checkouts.get(repoKey(pr.host, pr.repo))
      if (!clone) {
        if (missed.get(key)?.state !== ReviewAgentState.NoClone) w.log.info('review agent skipped', { id: pr.url, role, why: 'no clone' })
        missed.set(key, { state: ReviewAgentState.NoClone, note: t(`${WORDS[role]}.noClone`, { repo: pr.repo }), at: now })
        continue
      }
      if (starting.size >= MOST_STARTS) break
      starting.add(key)
      go.push(startOne(one, clone).finally(() => starting.delete(key)))
    }
    await Promise.all(go)
  }

  function stateOf(url: string): ReviewState {
    const each = PR_ROLES.flatMap((role): ReviewState[] => {
      const key = keyOf(url, role)
      const m = missed.get(key)
      return started[key] ? [{ state: ReviewAgentState.Started, note: t(`${WORDS[role]}.started`) }] : m ? [{ state: m.state, note: m.note }] : []
    })
    return { state: WORST.find(s => each.some(e => e.state === s)) ?? ReviewAgentState.Started, note: each.map(e => e.note).join(' · ') }
  }

  function states(): Map<string, ReviewState> {
    const urls = new Set([...missed.keys(), ...Object.keys(started)].map(key => key.replace(/#test$/, '')))
    return new Map([...urls].map(url => [url, stateOf(url)]))
  }

  return { check, states }
}
