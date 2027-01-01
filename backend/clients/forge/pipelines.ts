import { own } from '../../core/own.ts'
import type { Logger } from '../../core/log.ts'
import type { Runner } from '../../core/proc.ts'
import { CLI, CallFailed, ForgeId, Why, failure, isUnanswered, jsonCall, keepsData, listOf } from '../../core/forge.ts'
import { LONGEST_LINK, isNumbered, isProject } from '../../core/pr-label.ts'
import { time } from '../../core/coerce.ts'
import { type JsonRecord as Json, num, rec, records as list, str } from '../../core/json.ts'
import { errorMessage } from '../../core/log.ts'
import { pool } from '../../core/proc.ts'
import { PipeFrom } from '../../settings/pipe-from.ts'
import { restPages, withPage } from './pages.ts'
import { type Tally, tallyOf } from './tally.ts'
import { type Found, branchKey, githubBranches, gitlabBranches, keptFrom, merged, newestPerPr, onOpenPr, onPr, startedIn } from './pipe-sources.ts'

const Trigger = { Push: 'push', Tag: 'tag', Schedule: 'schedule', Mr: 'mr', Pr: 'pr', Manual: 'manual', Other: 'other' } as const
type Trigger = (typeof Trigger)[keyof typeof Trigger]
const StageState = { Passed: 'passed', Failed: 'failed', Running: 'running', Manual: 'manual', Waiting: 'waiting', Canceled: 'canceled', Skipped: 'skipped' } as const
type StageState = (typeof StageState)[keyof typeof StageState]
type Stage = { name: string; state: StageState; done: number; total: number }
const PipeState = { Running: 'running', Failed: 'failed', Manual: 'manual', Passed: 'passed', Pending: 'pending', Canceled: 'canceled', Skipped: 'skipped' } as const
type PipeState = (typeof PipeState)[keyof typeof PipeState]

export const GateKind = { Job: 'job', Deployment: 'deployment' } as const
export type GateKind = (typeof GateKind)[keyof typeof GateKind]
export type Gate = { id: string; kind: GateKind; name: string; stage: string; env: string; sha: string; url: string }

type BrokenJob = { id: string; name: string; stage: string }

export type Pipe = {
  forge: ForgeId
  host: string
  project: string
  id: number
  name: string
  number: number
  url: string
  ref: string
  sha: string
  trigger: Trigger
  state: PipeState
  stages: Stage[]
  gates: Gate[]
  tally?: Tally
  broken?: BrokenJob[]
  failed: string
  at: number
  settledAt?: number
  pr: string
  prRef: string
  from: PipeFrom[]
  updated?: string
}

export type PipeHost = {
  forge: ForgeId;
  host: string;
  at: number;
  ms: number;
  pipes: Pipe[];
  missed?: string[]
} & ({ ok: true } | { ok: false; why: Why; err: string })

type ProjectRef = { forge: ForgeId; host: string; project: string }
export type PrSource = ProjectRef & { number: number; url: string; from: PipeFrom[]; sha?: string }

export type OpenPr = { project: string; branch: string; url: string; prRef: string }
export type PipeQuery = { forge: ForgeId; host: string; me: string; projects: string[]; refs: string[]; prs: PrSource[]; started: string[]; open?: OpenPr[] }

export const GateResultWhy = { Changed: 'changed', Failed: 'failed' } as const
export type GateResultWhy = (typeof GateResultWhy)[keyof typeof GateResultWhy]
type GateResult = { ok: true } | { ok: false; why: GateResultWhy; err: string; isUnsure?: true }

export type PipelinesClient = {
  fetch: (q: PipeQuery, before?: PipeHost) => Promise<PipeHost>
  run: (pipe: Pipe, gate: Gate) => Promise<GateResult>
}

export const pipeKey = (p: Pick<Pipe, 'forge' | 'host' | 'project' | 'id'>): string => `${p.forge}:${p.host}:${p.project}:${p.id}`.toLowerCase()
export const gateKey = (p: Pick<Pipe, 'forge' | 'host' | 'project' | 'id'>, g: Pick<Gate, 'kind' | 'id'>): string => `${pipeKey(p)}:${g.kind}:${g.id}`
export const gateSig = (g: Gate): string => `${g.id}@${g.sha}`

export type Showing = { skipped: Readonly<Record<string, string>>; dismissed?: ReadonlySet<string>; keepMs?: number; now?: number }

const AGES: ReadonlySet<PipeState> = new Set([StageState.Passed, StageState.Canceled, StageState.Skipped])

export const shownGates = (pipe: Pipe, skipped: Readonly<Record<string, string>>): Gate[] => pipe.gates.filter(g => skipped[gateKey(pipe, g)] !== gateSig(g))

export function shownPipe(pipe: Pipe, v: Showing): boolean {
  if (v.dismissed?.has(pipeKey(pipe))) return false
  if (!v.keepMs || !AGES.has(pipe.state) || shownGates(pipe, v.skipped).length) return true
  return (v.now ?? Date.now()) - (pipe.settledAt || pipe.at) <= v.keepMs
}

export const keepMsOf = (mins: number): number => Math.max(0, mins) * 60_000

export type PipeTarget = { url: string; forge: ForgeId | ''; host: string; project: string; ref: string; id: number }

export function parsePipeTarget(text: string): PipeTarget | null {
  if (text.length > LONGEST_LINK) return null
  const s = text.trim()
  const gl = /^https?:\/\/([^/]+)\/([^?#]+?)\/-\/pipelines\/(\d+)/i.exec(s)
  if (gl) return !isNumbered(gl[2], gl[3]) ? null : { url: s, forge: 'gl', host: gl[1].toLowerCase(), project: gl[2], ref: '', id: Number(gl[3]) }
  const gh = /^https?:\/\/([^/]+)\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)/i.exec(s)
  if (gh) return !isNumbered(gh[2], gh[3]) ? null : { url: s, forge: 'gh', host: gh[1].toLowerCase(), project: gh[2], ref: '', id: Number(gh[3]) }
  if (/^https?:\/\//i.test(s)) return null
  const at = /^([\w.:-]+\/)?([\w.-]+(?:\/[\w.-]+)+)@(\S+)$/.exec(s)
  if (!at) return null
  const [first, ...rest] = `${at[1] ?? ''}${at[2]}`.split('/')
  const host = first.includes('.') && rest.length >= 2 ? first.toLowerCase() : ''
  const project = host ? rest.join('/') : [first, ...rest].join('/')
  if (!isProject(project)) return null
  return { url: '', forge: host === 'github.com' ? 'gh' : '', host, project, ref: at[3], id: 0 }
}

export function targetLabel(t: PipeTarget): string {
  const project = t.project.split('/').slice(-2).join('/')
  return t.ref ? `${project} ${t.ref}` : `${project} #${t.id}`
}

export const JobState = { Running: 'running', Success: 'success', Failed: 'failed', Canceled: 'canceled', Skipped: 'skipped', Manual: 'manual', Pending: 'pending', Waiting: 'waiting' } as const
export type JobState = (typeof JobState)[keyof typeof JobState]

const GL_JOB: Record<string, JobState> = {
  running: JobState.Running,
  success: JobState.Success,
  failed: JobState.Failed,
  canceled: JobState.Canceled,
  canceling: JobState.Canceled,
  skipped: JobState.Skipped,
  manual: JobState.Manual,
  pending: JobState.Pending,
}
export const gitlabJobState = (status: string): JobState => own(GL_JOB, status) ?? JobState.Waiting

const GH_DONE: Record<string, JobState> = {
  success: JobState.Success,
  neutral: JobState.Success,
  skipped: JobState.Skipped,
  cancelled: JobState.Canceled,
  stale: JobState.Canceled,
  action_required: JobState.Manual,
}
export function githubJobState(status: string, conclusion: string): JobState {
  if (status === 'in_progress') return JobState.Running
  if (status === 'waiting') return JobState.Manual
  if (status !== 'completed') return JobState.Pending
  return own(GH_DONE, conclusion) ?? JobState.Failed
}

export function stageOf(jobs: readonly { state: JobState; optional: boolean }[]): StageState {
  const required = jobs.filter(j => !j.optional)
  const counted = required.length ? required : jobs
  const has = (...s: JobState[]) => counted.some(j => s.includes(j.state))
  if (counted.every(j => j.state === JobState.Skipped)) return StageState.Skipped
  if (has(JobState.Failed)) return StageState.Failed
  if (has(JobState.Running, JobState.Pending)) return StageState.Running
  if (has(JobState.Manual)) return StageState.Manual
  if (has(JobState.Waiting)) return StageState.Waiting
  if (has(JobState.Canceled)) return StageState.Canceled
  return StageState.Passed
}

const GL_STATE: Record<string, PipeState> = {
  success: PipeState.Passed,
  failed: PipeState.Failed,
  running: PipeState.Running,
  pending: PipeState.Pending,
  created: PipeState.Pending,
  preparing: PipeState.Pending,
  waiting_for_resource: PipeState.Pending,
  waiting_for_callback: PipeState.Pending,
  scheduled: PipeState.Pending,
  manual: PipeState.Manual,
  canceled: PipeState.Canceled,
  canceling: PipeState.Canceled,
  skipped: PipeState.Skipped,
}

const gitlabLabel = (p: Json) => ({ name: str(p.name), number: num(p.id) })
const githubLabel = (r: Json) => ({ name: str(r.name), number: num(r.run_number) })

const GL_TRIGGER: Record<string, Trigger> = { push: Trigger.Push, schedule: Trigger.Schedule, merge_request_event: Trigger.Mr, web: Trigger.Manual, api: Trigger.Manual, trigger: Trigger.Manual }

export function gitlabPipe(pipeline: unknown, jobs: unknown, host: string, project: string, { tag = false, pr = '', prRef = '', from = [] as PipeFrom[], order = [] as string[] } = {}): Pipe | null {
  const p = rec(pipeline)
  const id = num(p.id)
  if (!id) return null
  const all = list(jobs)
    .map(j => {
      const status = str(j.status)
      const job = { id: num(j.id), name: str(j.name), stage: str(j.stage), status, state: gitlabJobState(status) }
      return { ...job, optional: j.allow_failure === true, url: str(j.web_url), sha: str(rec(j.commit).id) }
    })
    .sort((a, b) => a.id - b.id)
  const names: string[] = order.filter(name => all.some(j => j.stage === name))
  for (const j of all) if (!names.includes(j.stage)) names.push(j.stage)
  const stages = names.map(name => {
    const js = all.filter(j => j.stage === name)
    return { name, state: stageOf(js), done: js.filter(j => ['success', 'failed', 'skipped', 'canceled'].includes(j.status)).length, total: js.length }
  })
  const sha = str(p.sha)
  const gates: Gate[] = all
    .filter(j => j.status === 'manual')
    .map(j => ({ id: String(j.id), kind: 'job', name: j.name, stage: j.stage, env: '', sha: j.sha || sha, url: j.url }))
  const source = str(p.source)
  const trigger: Trigger = pr ? Trigger.Mr : tag || p.tag === true ? Trigger.Tag : (own(GL_TRIGGER, source) ?? Trigger.Other)
  return {
    forge: ForgeId.Gl,
    host,
    project,
    id,
    ...gitlabLabel(p),
    url: str(p.web_url),
    ref: str(p.ref),
    sha,
    trigger,
    state: own(GL_STATE, str(p.status)) ?? PipeState.Pending,
    stages,
    gates,
    tally: tallyOf(all),
    broken: all.filter(j => j.state === JobState.Failed && !j.optional).map(j => ({ id: String(j.id), name: j.name, stage: j.stage })),
    failed: (all.find(j => j.status === 'failed' && !j.optional) ?? all.find(j => j.status === 'failed'))?.name ?? '',
    at: time(p.created_at) || time(p.updated_at),
    ...(AGES.has(own(GL_STATE, str(p.status)) ?? PipeState.Pending) ? { settledAt: time(p.finished_at) || time(p.updated_at) } : {}),
    pr,
    prRef,
    from,
    updated: str(p.updated_at),
  }
}

const GH_TRIGGER: Record<string, Trigger> = {
  push: Trigger.Push,
  schedule: Trigger.Schedule,
  pull_request: Trigger.Pr,
  pull_request_target: Trigger.Pr,
  workflow_dispatch: Trigger.Manual,
  release: Trigger.Tag,
}

const githubStateOf = (j: Json): JobState => githubJobState(str(j.status), str(j.conclusion))

function githubStage(j: Json): Stage {
  const state = stageOf([{ state: githubStateOf(j), optional: false }])
  return { name: str(j.name), state, done: str(j.status) === 'completed' ? 1 : 0, total: 1 }
}

function githubState(run: Json): PipeState {
  const status = str(run.status)
  if (status === 'waiting') return PipeState.Manual
  if (status === 'in_progress') return PipeState.Running
  if (status !== 'completed') return PipeState.Pending
  const c = str(run.conclusion)
  if (c === 'success') return PipeState.Passed
  if (c === 'cancelled') return PipeState.Canceled
  if (c === 'skipped' || c === 'neutral') return PipeState.Skipped
  return PipeState.Failed
}

export function githubPipe(
  run: unknown,
  jobs: unknown,
  pending: unknown,
  host: string,
  project: string,
  { pr = '', prRef = '', tag = false, from = [] as PipeFrom[] } = {},
): Pipe | null {
  const r = rec(run)
  const id = num(r.id)
  if (!id) return null
  const js = list(rec(jobs).jobs)
  const sha = str(r.head_sha)
  const url = str(r.html_url)
  const gates: Gate[] = list(pending)
    .filter(d => d.current_user_can_approve !== false)
    .map((d): Gate => {
      const env = rec(d.environment)
      return { id: String(num(env.id)), kind: GateKind.Deployment, name: str(env.name), stage: '', env: str(env.name), sha, url }
    })
    .filter(g => g.id !== '0')
  const failed = js.find(j => ['failure', 'timed_out', 'startup_failure'].includes(str(j.conclusion)))
  return {
    forge: ForgeId.Gh,
    host,
    project,
    id,
    ...githubLabel(r),
    url,
    ref: str(r.head_branch),
    sha,
    trigger: pr ? Trigger.Pr : tag ? Trigger.Tag : (own(GH_TRIGGER, str(r.event)) ?? Trigger.Other),
    state: githubState(r),
    stages: js.map(githubStage),
    gates,
    tally: tallyOf(js.map(j => ({ name: str(j.name), state: githubStateOf(j) }))),
    broken: js.filter(j => githubStateOf(j) === JobState.Failed).map(j => ({ id: String(num(j.id)), name: str(j.name), stage: '' })),
    failed: failed ? str(failed.name) : '',
    at: time(r.run_started_at) || time(r.created_at),
    ...(AGES.has(githubState(r)) ? { settledAt: time(r.updated_at) } : {}),
    pr,
    prRef,
    from,
    updated: str(r.updated_at),
  }
}

export type PipelinesClientOptions = {
  run: Runner
  log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>
  timeoutMs?: number
  now?: () => number
}

const enc = encodeURIComponent
const PER = 100
const JOB_PAGES = 5
const READS = 6

export type Client = {
  call: (forge: ForgeId, host: string, path: string, post?: string[]) => Promise<unknown>
  log: PipelinesClientOptions['log']
  now: () => number
}

async function part<T>(c: Client, what: Json, project: string, missed: string[], fn: () => Promise<T[]>, had: () => T[] = () => []): Promise<T[]> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof CallFailed && err.why !== Why.Failed) throw err
    c.log.warn('pipelines part not fetched', { ...what, err: errorMessage(err), ...failure(err).fields })
    missed.push(project)
    return had()
  }
}

function jobPages(c: Client, forge: ForgeId, host: string, path: string, id: number, pick: (page: unknown) => unknown[]): Promise<unknown[]> {
  const truncated = (pages: number) => c.log.debug('pages truncated', { forge, host, what: 'jobs', id, pages })
  return restPages(async page => pick(await c.call(forge, host, withPage(path, PER, page))), PER, JOB_PAGES, truncated)
}

export const gitlabJobs = (c: Client, host: string, p: string, id: number) =>
  jobPages(c, ForgeId.Gl, host, `${p}/pipelines/${id}/jobs`, id, page => listOf(page, 'jobs'))

export async function githubJobs(c: Client, host: string, r: string, id: number): Promise<{ jobs: unknown[] }> {
  return { jobs: await jobPages(c, ForgeId.Gh, host, `${r}/actions/runs/${id}/jobs`, id, page => listOf(rec(page).jobs, 'jobs')) }
}

type Reading = { forge: ForgeId; host: string; before?: PipeHost; missed: string[] }

const SETTLED = new Set<PipeState>([PipeState.Passed, PipeState.Failed, PipeState.Canceled, PipeState.Skipped, PipeState.Manual])
function isUnchanged(forge: ForgeId, had: Pipe, f: Found): boolean {
  const x = f.raw
  if (!x) return true
  if (!had.tally || had.pr !== f.pr || !had.updated || had.updated !== str(x.updated_at) || !SETTLED.has(had.state)) return false
  if (forge === ForgeId.Gl) return str(x.status) !== 'canceling' && own(GL_STATE, str(x.status)) === had.state
  return str(x.status) === 'completed' && githubState(x) === had.state
}

async function readPipe(c: Client, forge: ForgeId, host: string, f: Found, order: string[]): Promise<Pipe | null> {
  const x = f.raw ?? {}
  const o = { pr: f.pr, prRef: f.prRef, tag: f.isTag, from: f.from }
  if (forge === ForgeId.Gl) {
    const p = `projects/${enc(f.project)}`
    const full = f.isBrief ? rec(await c.call(ForgeId.Gl, host, `${p}/pipelines/${f.id}`)) : x
    return gitlabPipe(full.id ? full : x, await gitlabJobs(c, host, p, f.id), host, f.project, { ...o, order })
  }
  const r = `repos/${f.project}`
  const jobs = await githubJobs(c, host, r, f.id)
  const pending = str(x.status) === 'waiting' ? await c.call(ForgeId.Gh, host, `${r}/actions/runs/${f.id}/pending_deployments`) : []
  return githubPipe(x, jobs, pending, host, f.project, o)
}

async function loaded(c: Client, at: Reading, f: Found): Promise<Pipe[]> {
  const had = f.had ?? at.before?.pipes.find(p => p.id === f.id && p.project.toLowerCase() === f.project.toLowerCase())
  if (had && isUnchanged(at.forge, had, f)) return [{ ...had, from: f.from, ...(f.raw && !f.isBrief ? (at.forge === ForgeId.Gl ? gitlabLabel(f.raw) : githubLabel(f.raw)) : {}) }]
  const read = async () => {
    const pipe = await readPipe(c, at.forge, at.host, f, had?.stages.map(s => s.name) ?? [])
    return pipe ? [pipe] : []
  }
  return part(c, { forge: at.forge, host: at.host, project: f.project, id: f.id }, f.project, at.missed, read, () => (had ? [{ ...had, from: f.from }] : []))
}

async function fetchHost(c: Client, q: PipeQuery, before?: PipeHost): Promise<PipeHost> {
  const { log, now } = c
  const { forge, host } = q
  const began = now()
  log.debug('pipelines fetch started', { forge, host, projects: q.projects.length, prs: q.prs.length, started: q.started.length })
  const at: Reading = { forge, host, before, missed: [] }
  const source = (what: Json, project: string, from: readonly PipeFrom[], read: () => Promise<Found[]>, isIts: (p: Pipe) => boolean) => () =>
    part(c, { forge, host, ...what }, project, at.missed, read, () => keptFrom(before, from, isIts))
  const branches = forge === ForgeId.Gl ? gitlabBranches : githubBranches
  const sources = [
    ...q.projects.map(name => source({ project: name }, name, [PipeFrom.Branches], () => branches(c, host, name, q.refs), p => p.project === name)),
    ...q.prs.map(pr => source({ id: pr.url }, pr.project, pr.from, () => onPr(c, host, pr), p => p.pr === pr.url)),
    ...q.started.map(name => source({ project: name, what: PipeFrom.Started }, name, [PipeFrom.Started], () => startedIn(c, forge, host, name, q.me), p => p.project === name)),
  ]
  try {
    const all = (await pool(sources, READS, read => read())).flat()
    const open = new Map((q.open ?? []).map(pr => [branchKey(pr.project, pr.branch), pr]))
    const newest = newestPerPr(merged(all).map(f => onOpenPr(f, open)), forge)
    const pipes = (await pool(newest, READS, f => loaded(c, at, f))).flat()
    const missed = [...new Set(at.missed)]
    const ms = now() - began
    log.debug('pipelines fetched', { forge, host, ms, pipes: pipes.length, gates: pipes.reduce((n, p) => n + p.gates.length, 0) })
    return { forge, host, at: now(), ms, pipes, ok: true, ...(missed.length ? { missed } : {}) }
  } catch (err) {
    const ms = now() - began
    const { why, err: message, fields } = failure(err)
    log.warn('pipelines not fetched', { forge, host, ms, why, err: message, ...fields })
    const pipes = keepsData(why) ? (before?.pipes ?? []) : []
    return { forge, host, at: before?.at ?? 0, ms, pipes, ok: false, why, err: message }
  }
}

async function runGate(c: Client, pipe: Pipe, gate: Gate): Promise<GateResult> {
  const { call, log, now } = c
  const ids = { id: gate.id, kind: gate.kind, pipeline: pipe.id, project: pipe.project, host: pipe.host }
  const started = now()
  log.debug('gate run started', ids)
  let isSent = false
  try {
    if (pipe.forge === ForgeId.Gl) {
      const p = `projects/${enc(pipe.project)}`
      const job = rec(await call(ForgeId.Gl, pipe.host, `${p}/jobs/${gate.id}`))
      const sha = str(rec(job.commit).id)
      if (str(job.status) !== 'manual' || (sha && sha !== gate.sha)) {
        log.info('gate refused', { ...ids, why: 'changed', status: str(job.status), sha: sha.slice(0, 12) })
        return { ok: false, why: GateResultWhy.Changed, err: str(job.status) || 'gone' }
      }
      isSent = true
      await call(ForgeId.Gl, pipe.host, `${p}/jobs/${gate.id}/play`, [])
    } else {
      const r = `repos/${pipe.project}/actions/runs/${pipe.id}`
      const runNow = rec(await call(ForgeId.Gh, pipe.host, r))
      const pending = list(await call(ForgeId.Gh, pipe.host, `${r}/pending_deployments`))
      const waiting = pending.some(d => String(num(rec(d.environment).id)) === gate.id)
      if (str(runNow.status) !== 'waiting' || str(runNow.head_sha) !== gate.sha || !waiting) {
        log.info('gate refused', { ...ids, why: 'changed', status: str(runNow.status), sha: str(runNow.head_sha).slice(0, 12) })
        return { ok: false, why: GateResultWhy.Changed, err: str(runNow.status) || 'gone' }
      }
      const approve = ['-F', `environment_ids[]=${gate.id}`, '-f', 'state=approved', '-f', 'comment=Approved from Dominus']
      isSent = true
      await call(ForgeId.Gh, pipe.host, `${r}/pending_deployments`, approve)
    }
    log.info('gate ran', { ...ids, ok: true, ms: now() - started })
    return { ok: true }
  } catch (err) {
    const message = errorMessage(err)
    const failed = err instanceof CallFailed ? { cmd: err.cmd.slice(0, 6), exit: err.exit } : {}
    log.error('gate not run', { ...ids, ms: now() - started, err: message, ...failed })
    return { ok: false, why: GateResultWhy.Failed, err: message, ...(isSent && isUnanswered(err) ? { isUnsure: true } : {}) }
  }
}

export function forgeClient({ run, log, timeoutMs = 30000, now = Date.now }: PipelinesClientOptions): Client {
  const json = jsonCall(run, timeoutMs)
  return { call: (forge, host, path, post) => json([CLI[forge], 'api', '--hostname', host, ...(post ? ['-X', 'POST', ...post] : []), path]), log, now }
}

export function pipelinesClient(o: PipelinesClientOptions): PipelinesClient {
  const c = forgeClient(o)
  return { fetch: (q, before) => fetchHost(c, q, before), run: (pipe, gate) => runGate(c, pipe, gate) }
}

function unseen(hosts: readonly PipeHost[]): (key: string) => boolean {
  const prefixes = hosts.flatMap(h => {
    const host = `${h.forge}:${h.host}:`.toLowerCase()
    return h.ok ? (h.missed ?? []).map(project => `${host}${project.toLowerCase()}:`) : [host]
  })
  return key => prefixes.some(p => key.startsWith(p))
}

export function keptSkips(hosts: readonly PipeHost[], skipped: Readonly<Record<string, string>>): Record<string, string> {
  const live = new Map(hosts.flatMap(h => h.pipes.flatMap(pipe => pipe.gates.map(g => [gateKey(pipe, g), gateSig(g)] as const))))
  const unsure = unseen(hosts)
  return Object.fromEntries(Object.entries(skipped).filter(([k, sig]) => live.get(k) === sig || (!live.has(k) && unsure(k))))
}

export function keptDismissed(hosts: readonly PipeHost[], dismissed: ReadonlySet<string>): Set<string> {
  const live = new Set(hosts.flatMap(h => h.pipes.map(pipeKey)))
  const unsure = unseen(hosts)
  return new Set([...dismissed].filter(k => live.has(k) || unsure(k)))
}
