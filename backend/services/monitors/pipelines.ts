import type { Logger } from '../../core/log.ts'
import type { Runner } from '../../core/proc.ts'
import { CLI, CallFailed, ForgeId, Why, failure, jsonCall, keepsData } from '../../core/forge.ts'
import { time } from '../../core/coerce.ts'
import { type JsonRecord as Json, isRecord, num, rec, records as list, str } from '../../core/json.ts'
import { errorMessage } from '../../core/log.ts'
import { pool } from '../../core/proc.ts'
import { restPages, withPage } from './pages.ts'

const Trigger = { Push: 'push', Tag: 'tag', Schedule: 'schedule', Mr: 'mr', Pr: 'pr', Manual: 'manual', Other: 'other' } as const
type Trigger = (typeof Trigger)[keyof typeof Trigger]
const StageState = { Passed: 'passed', Failed: 'failed', Running: 'running', Manual: 'manual', Waiting: 'waiting', Canceled: 'canceled', Skipped: 'skipped' } as const
type StageState = (typeof StageState)[keyof typeof StageState]
export type Stage = { name: string; state: StageState; done: number; total: number }
const PipeState = { Running: 'running', Failed: 'failed', Manual: 'manual', Passed: 'passed', Pending: 'pending', Canceled: 'canceled', Skipped: 'skipped' } as const
type PipeState = (typeof PipeState)[keyof typeof PipeState]

export const GateKind = { Job: 'job', Deployment: 'deployment' } as const
export type GateKind = (typeof GateKind)[keyof typeof GateKind]
export type Gate = { id: string; kind: GateKind; name: string; stage: string; env: string; sha: string; url: string }

export type Pipe = {
  forge: ForgeId
  host: string
  project: string
  id: number
  url: string
  ref: string
  sha: string
  trigger: Trigger
  state: PipeState
  stages: Stage[]
  gates: Gate[]
  failed: string
  at: number
  settledAt?: number
  pr: string
  prRef: string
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

export type ProjectRef = { forge: ForgeId; host: string; project: string }
export type PrSource = ProjectRef & { number: number; url: string }

export type PipeQuery = { forge: ForgeId; host: string; projects: string[]; refs: string[]; prs: PrSource[] }

export const GateResultWhy = { Changed: 'changed', Failed: 'failed' } as const
export type GateResultWhy = (typeof GateResultWhy)[keyof typeof GateResultWhy]
export type GateResult = { ok: true } | { ok: false; why: GateResultWhy; err: string }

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

export function refMatches(ref: string, patterns: readonly string[], defaultBranch: string): boolean {
  return patterns.some(p => {
    if (p === 'default branch') return ref === defaultBranch
    const re = new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`)
    return re.test(ref)
  })
}

export type PipeTarget = { url: string; forge: ForgeId | ''; host: string; project: string; ref: string; id: number }

export function parsePipeTarget(text: string): PipeTarget | null {
  const s = text.trim()
  const gl = /^https?:\/\/([^/]+)\/([^?#]+?)\/-\/pipelines\/(\d+)/i.exec(s)
  if (gl) return { url: s, forge: 'gl', host: gl[1].toLowerCase(), project: gl[2], ref: '', id: Number(gl[3]) }
  const gh = /^https?:\/\/([^/]+)\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)/i.exec(s)
  if (gh) return { url: s, forge: 'gh', host: gh[1].toLowerCase(), project: gh[2], ref: '', id: Number(gh[3]) }
  if (/^https?:\/\//i.test(s)) return null
  const at = /^([\w.:-]+\/)?([\w.-]+(?:\/[\w.-]+)+)@(\S+)$/.exec(s)
  if (!at) return null
  const [first, ...rest] = `${at[1] ?? ''}${at[2]}`.split('/')
  const host = first.includes('.') && rest.length >= 2 ? first.toLowerCase() : ''
  const project = host ? rest.join('/') : [first, ...rest].join('/')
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
export const gitlabJobState = (status: string): JobState => GL_JOB[status] ?? JobState.Waiting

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
  return GH_DONE[conclusion] ?? JobState.Failed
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
  scheduled: PipeState.Pending,
  manual: PipeState.Manual,
  canceled: PipeState.Canceled,
  skipped: PipeState.Skipped,
}

const GL_TRIGGER: Record<string, Trigger> = { push: Trigger.Push, schedule: Trigger.Schedule, merge_request_event: Trigger.Mr, web: Trigger.Manual, api: Trigger.Manual, trigger: Trigger.Manual }

export function gitlabPipe(pipeline: unknown, jobs: unknown, host: string, project: string, { tag = false, pr = '', prRef = '' } = {}): Pipe | null {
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
  const names: string[] = []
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
  const trigger: Trigger = pr ? Trigger.Mr : tag || p.tag === true ? Trigger.Tag : (GL_TRIGGER[source] ?? Trigger.Other)
  return {
    forge: ForgeId.Gl,
    host,
    project,
    id,
    url: str(p.web_url),
    ref: str(p.ref),
    sha,
    trigger,
    state: GL_STATE[str(p.status)] ?? PipeState.Pending,
    stages,
    gates,
    failed: (all.find(j => j.status === 'failed' && !j.optional) ?? all.find(j => j.status === 'failed'))?.name ?? '',
    at: time(p.created_at) || time(p.updated_at),
    ...(AGES.has(GL_STATE[str(p.status)] ?? PipeState.Pending) ? { settledAt: time(p.finished_at) || time(p.updated_at) } : {}),
    pr,
    prRef,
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

function githubStage(j: Json): Stage {
  const status = str(j.status)
  const state = stageOf([{ state: githubJobState(status, str(j.conclusion)), optional: false }])
  return { name: str(j.name), state, done: status === 'completed' ? 1 : 0, total: 1 }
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
  { pr = '', prRef = '', tag = false } = {},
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
    url,
    ref: str(r.head_branch),
    sha,
    trigger: pr ? Trigger.Pr : tag ? Trigger.Tag : (GH_TRIGGER[str(r.event)] ?? Trigger.Other),
    state: githubState(r),
    stages: js.map(githubStage),
    gates,
    failed: failed ? str(failed.name) : '',
    at: time(r.run_started_at) || time(r.created_at),
    ...(AGES.has(githubState(r)) ? { settledAt: time(r.updated_at) } : {}),
    pr,
    prRef,
  }
}

export function latestPerRef<T extends Json>(
  items: readonly T[],
  refOf: (x: T) => string,
  keyOf: (x: T) => string,
  keep: (ref: string) => boolean,
  most = 5,
): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const x of items) {
    const ref = refOf(x)
    if (!ref || !keep(ref) || seen.has(keyOf(x))) continue
    seen.add(keyOf(x))
    out.push(x)
    if (out.length >= most) break
  }
  return out
}

export type PipelinesClientOptions = {
  run: Runner
  log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>
  timeoutMs?: number
  now?: () => number
}

const enc = encodeURIComponent
const PER = 100
export const JOB_PAGES = 5

type Client = {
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

const gitlabJobs = (c: Client, host: string, p: string, id: number) =>
  jobPages(c, ForgeId.Gl, host, `${p}/pipelines/${id}/jobs`, id, page => (Array.isArray(page) ? page : []))

async function githubJobs(c: Client, host: string, r: string, id: number): Promise<{ jobs: unknown[] }> {
  return { jobs: await jobPages(c, ForgeId.Gh, host, `${r}/actions/runs/${id}/jobs`, id, page => list(rec(page).jobs)) }
}

function newestFirst(lists: readonly Json[][]): Json[] {
  const byId = new Map<number, Json>()
  for (const l of lists) for (const x of l) if (!byId.has(num(x.id))) byId.set(num(x.id), x)
  return [...byId.values()].sort((a, b) => num(b.id) - num(a.id))
}

async function gitlabProject(c: Client, host: string, project: string, refs: readonly string[], before?: PipeHost): Promise<Pipe[]> {
  const p = `projects/${enc(project)}`
  const info = rec(await c.call(ForgeId.Gl, host, p))
  const main = str(info.default_branch)
  const recent = list(await c.call(ForgeId.Gl, host, `${p}/pipelines?per_page=30`))
  const onMain = main && refs.includes('default branch') ? list(await c.call(ForgeId.Gl, host, `${p}/pipelines?ref=${enc(main)}&per_page=5`)) : []
  const tagged = refs.some(r => r !== 'default branch') ? list(await c.call(ForgeId.Gl, host, `${p}/pipelines?scope=tags&per_page=30`)) : []
  const tags = new Set(tagged.map(x => num(x.id)))
  const kept = latestPerRef(newestFirst([recent, onMain, tagged]), x => str(x.ref), x => str(x.ref), ref => refMatches(ref, refs, main))
  const pipes = await pool(
    kept,
    4,
    async x => unchanged(before, project, '', x) ?? gitlabPipe(x, await gitlabJobs(c, host, p, num(x.id)), host, project, { tag: tags.has(num(x.id)) }),
  )
  return pipes.filter((x): x is Pipe => x !== null)
}

const SETTLED = new Set<PipeState>([PipeState.Passed, PipeState.Failed, PipeState.Canceled, PipeState.Skipped, PipeState.Manual])
function unchanged(before: PipeHost | undefined, project: string, pr: string, x: Json): Pipe | null {
  const id = num(x.id)
  const had = before?.pipes.find(p => p.forge === ForgeId.Gl && p.project === project && p.pr === pr && p.id === id)
  const same = !!had?.updated && had.updated === str(x.updated_at)
  return had && same && SETTLED.has(had.state) && GL_STATE[str(x.status)] === had.state ? had : null
}

async function gitlabPr(c: Client, host: string, pr: PrSource, before?: PipeHost): Promise<Pipe[]> {
  const p = `projects/${enc(pr.project)}`
  const [latest] = list(await c.call(ForgeId.Gl, host, `${p}/merge_requests/${pr.number}/pipelines?per_page=1`))
  if (!latest) return []
  const kept = unchanged(before, pr.project, pr.url, latest)
  if (kept) return [kept]
  const full = await c.call(ForgeId.Gl, host, `${p}/pipelines/${num(latest.id)}`)
  const jobs = await gitlabJobs(c, host, p, num(latest.id))
  const pipe = gitlabPipe(isRecord(full) && full.id ? full : latest, jobs, host, pr.project, { pr: pr.url, prRef: `!${pr.number}` })
  return pipe ? [pipe] : []
}

async function githubRuns(c: Client, host: string, project: string, runs: Json[], o: { pr?: string; prRef?: string }): Promise<Pipe[]> {
  const r = `repos/${project}`
  const pipes = await pool(runs, 4, async x => {
    const id = num(x.id)
    const jobs = await githubJobs(c, host, r, id)
    const pending = str(x.status) === 'waiting' ? await c.call(ForgeId.Gh, host, `${r}/actions/runs/${id}/pending_deployments`) : []
    return githubPipe(x, jobs, pending, host, project, o)
  })
  return pipes.filter((x): x is Pipe => x !== null)
}

async function githubProject(c: Client, host: string, project: string, refs: readonly string[]): Promise<Pipe[]> {
  const r = `repos/${project}`
  const main = str(rec(await c.call(ForgeId.Gh, host, r)).default_branch)
  const runs = list(rec(await c.call(ForgeId.Gh, host, `${r}/actions/runs?per_page=30`)).workflow_runs)
  const onMain = main && refs.includes('default branch') ? list(rec(await c.call(ForgeId.Gh, host, `${r}/actions/runs?branch=${enc(main)}&exclude_pull_requests=true&per_page=10`)).workflow_runs) : []
  const kept = latestPerRef(newestFirst([runs, onMain]), x => str(x.head_branch), x => `${str(x.head_branch)}\t${str(x.name)}`, ref => refMatches(ref, refs, main))
  return githubRuns(c, host, project, kept, {})
}

async function githubPr(c: Client, host: string, pr: PrSource): Promise<Pipe[]> {
  const r = `repos/${pr.project}`
  const sha = str(rec(rec(await c.call(ForgeId.Gh, host, `${r}/pulls/${pr.number}`)).head).sha)
  if (!sha) return []
  const runs = list(rec(await c.call(ForgeId.Gh, host, `${r}/actions/runs?head_sha=${sha}&per_page=10`)).workflow_runs)
  const kept = latestPerRef(runs, x => str(x.head_branch) || sha, x => str(x.name), () => true)
  return githubRuns(c, host, pr.project, kept, { pr: pr.url, prRef: `#${pr.number}` })
}

async function fetchHost(c: Client, q: PipeQuery, before?: PipeHost): Promise<PipeHost> {
  const { log, now } = c
  const started = now()
  log.debug('pipelines fetch started', { forge: q.forge, host: q.host, projects: q.projects.length, prs: q.prs.length })
  const missed: string[] = []
  const project = (name: string) => (q.forge === ForgeId.Gl ? gitlabProject(c, q.host, name, q.refs, before) : githubProject(c, q.host, name, q.refs))
  const fromPr = (pr: PrSource) => (q.forge === ForgeId.Gl ? gitlabPr(c, q.host, pr, before) : githubPr(c, q.host, pr))
  try {
    const kept = (keep: (p: Pipe) => boolean) => () => (before?.pipes ?? []).filter(keep)
    const own = await pool(q.projects, 3, name => part(c, { forge: q.forge, host: q.host, project: name }, name, missed, () => project(name), kept(p => p.project === name && !p.pr)))
    const fromPrs = await pool(q.prs, 3, pr => part(c, { forge: q.forge, host: q.host, id: pr.url }, pr.project, missed, () => fromPr(pr), kept(p => p.pr === pr.url)))
    const pipes = [...own.flat(), ...fromPrs.flat()]
    const ms = now() - started
    log.debug('pipelines fetched', { forge: q.forge, host: q.host, ms, pipes: pipes.length, gates: pipes.reduce((n, p) => n + p.gates.length, 0) })
    return { forge: q.forge, host: q.host, at: now(), ms, pipes, ok: true, ...(missed.length ? { missed } : {}) }
  } catch (err) {
    const ms = now() - started
    const { why, err: message, fields } = failure(err)
    log.warn('pipelines not fetched', { forge: q.forge, host: q.host, ms, why, err: message, ...fields })
    const pipes = keepsData(why) ? (before?.pipes ?? []) : []
    return { forge: q.forge, host: q.host, at: before?.at ?? 0, ms, pipes, ok: false, why, err: message }
  }
}

async function runGate(c: Client, pipe: Pipe, gate: Gate): Promise<GateResult> {
  const { call, log, now } = c
  const ids = { id: gate.id, kind: gate.kind, pipeline: pipe.id, project: pipe.project, host: pipe.host }
  const started = now()
  log.debug('gate run started', ids)
  try {
    if (pipe.forge === ForgeId.Gl) {
      const p = `projects/${enc(pipe.project)}`
      const job = rec(await call(ForgeId.Gl, pipe.host, `${p}/jobs/${gate.id}`))
      const sha = str(rec(job.commit).id)
      if (str(job.status) !== 'manual' || (sha && sha !== gate.sha)) {
        log.info('gate refused', { ...ids, why: 'changed', status: str(job.status), sha: sha.slice(0, 12) })
        return { ok: false, why: GateResultWhy.Changed, err: str(job.status) || 'gone' }
      }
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
      await call(ForgeId.Gh, pipe.host, `${r}/pending_deployments`, approve)
    }
    log.info('gate ran', { ...ids, ok: true, ms: now() - started })
    return { ok: true }
  } catch (err) {
    const message = errorMessage(err)
    const failed = err instanceof CallFailed ? { cmd: err.cmd.slice(0, 6), exit: err.exit } : {}
    log.error('gate not run', { ...ids, ms: now() - started, err: message, ...failed })
    return { ok: false, why: GateResultWhy.Failed, err: message }
  }
}

export function pipelinesClient({ run, log, timeoutMs = 30000, now = Date.now }: PipelinesClientOptions): PipelinesClient {
  const json = jsonCall(run, timeoutMs)
  const c: Client = {
    call: (forge, host, path, post) => json([CLI[forge], 'api', '--hostname', host, ...(post ? ['-X', 'POST', ...post] : []), path]),
    log,
    now,
  }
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
