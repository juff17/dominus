import { time } from '../../core/coerce.ts'
import { CLI, CallFailed, ForgeId, callFailed, failure } from '../../core/forge.ts'
import { type JsonRecord as Json, num, rec, records as list, str } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import type { Runner } from '../../core/proc.ts'
import { type Client, type Gate, JobState, type Pipe, forgeClient, gateKey, githubJobState, githubJobs, githubPipe, gitlabJobState, gitlabJobs, gitlabPipe } from './pipelines.ts'

export const JobCan = { Run: 'run', Retry: 'retry', Later: 'later', Again: 'again', Cancel: 'cancel' } as const
export type JobCan = (typeof JobCan)[keyof typeof JobCan]
export const RETRIES: ReadonlySet<JobCan | null> = new Set([JobCan.Retry, JobCan.Later, JobCan.Again])

type JobStep = { name: string; state: JobState }
export type PipeJob = {
  id: string
  name: string
  stage: string
  state: JobState
  isOptional: boolean
  env: string
  startedAt: number
  seconds: number
  url: string
  gateKey: string
  isProduction: boolean
  steps: JobStep[]
}
export type PipeRead = { pipe: Pipe; jobs: PipeJob[]; isLive: boolean }
type LogLine = { text: string; isBad?: true }
export type JobLog = { lines: LogLine[]; isCut: boolean }

const PRODUCTION = /(^|[^a-z])(prod|production|live)([^a-z]|$)/i
export const isProduction = (...names: string[]): boolean => names.some(n => PRODUCTION.test(n))

const ENDED: ReadonlySet<JobState> = new Set([JobState.Success, JobState.Failed, JobState.Canceled, JobState.Skipped])

export function canOf(forge: ForgeId, j: PipeJob, isLive: boolean): JobCan | null {
  const isHeld = forge === ForgeId.Gh && isLive
  if (j.state === JobState.Manual) return j.gateKey ? JobCan.Run : null
  if (j.state === JobState.Running || j.state === JobState.Pending) return forge === ForgeId.Gl ? JobCan.Cancel : null
  if (j.state === JobState.Failed || j.state === JobState.Canceled) return isHeld ? JobCan.Later : JobCan.Retry
  return j.state === JobState.Success && !isHeld ? JobCan.Again : null
}

export function canRetryAll(forge: ForgeId, jobs: readonly PipeJob[], isLive: boolean): boolean {
  const again = jobs.filter(j => canOf(forge, j, isLive) === JobCan.Retry)
  return again.filter(j => !j.isOptional && j.state === JobState.Failed).length > 1 && !again.some(j => j.isProduction)
}

function gitlabPipeJobs(pipe: Pipe, jobs: unknown): PipeJob[] {
  const order = pipe.stages.map(s => s.name)
  return list(jobs)
    .map((j): PipeJob => {
      const id = String(num(j.id))
      const gate = pipe.gates.find(g => g.id === id)
      const name = str(j.name)
      const stage = str(j.stage)
      return {
        id,
        name,
        stage,
        state: gitlabJobState(str(j.status)),
        isOptional: j.allow_failure === true,
        env: '',
        startedAt: time(j.started_at),
        seconds: Math.round(num(j.duration)),
        url: str(j.web_url),
        gateKey: gate ? gateKey(pipe, gate) : '',
        isProduction: isProduction(name, stage),
        steps: [],
      }
    })
    .sort((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage) || a.name.localeCompare(b.name, 'en', { numeric: true }))
}

const secondsOf = (j: Json): number => {
  const from = time(j.started_at)
  const to = time(j.completed_at)
  return from && to > from ? Math.round((to - from) / 1000) : 0
}

const stepOf = (s: Json): JobStep => ({ name: str(s.name), state: githubJobState(str(s.status), str(s.conclusion)) })

function githubPipeJobs(pipe: Pipe, jobs: unknown): PipeJob[] {
  const all = list(rec(jobs).jobs)
  const waiting = all.filter(j => str(j.status) === 'waiting')
  const gateFor = (j: Json): Gate | undefined => {
    if (str(j.status) !== 'waiting') return undefined
    if (waiting.length === 1 && pipe.gates.length === 1) return pipe.gates[0]
    const named = pipe.gates.filter(g => str(j.name).toLowerCase().includes(g.name.toLowerCase()))
    return named.length === 1 ? named[0] : undefined
  }
  const used = new Set<string>()
  const read = all.map((j): PipeJob => {
    const gate = gateFor(j)
    if (gate) used.add(gate.id)
    const name = str(j.name)
    const state = githubJobState(str(j.status), str(j.conclusion))
    return {
      id: String(num(j.id)),
      name,
      stage: '',
      state,
      isOptional: false,
      env: gate?.env ?? '',
      startedAt: state === JobState.Manual ? 0 : time(j.started_at),
      seconds: secondsOf(j),
      url: str(j.html_url) || pipe.url,
      gateKey: gate ? gateKey(pipe, gate) : '',
      isProduction: isProduction(name, gate?.env ?? ''),
      steps: list(j.steps).map(stepOf),
    }
  })
  const left = pipe.gates.filter(g => !used.has(g.id))
  return [
    ...read,
    ...left.map(
      (g): PipeJob => ({
        id: `${g.kind}-${g.id}`,
        name: g.name,
        stage: '',
        state: JobState.Manual,
        isOptional: false,
        env: g.env,
        startedAt: 0,
        seconds: 0,
        url: g.url || pipe.url,
        gateKey: gateKey(pipe, g),
        isProduction: isProduction(g.name, g.env),
        steps: [],
      }),
    ),
  ]
}

const ESCAPES = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g
const SECTION = /section_(?:start|end):\d+:[^\r\n]*\r/g
const STAMP = /^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z (?:\d\d[OE][+ ]?)?/
const MARK = /^##\[(group|endgroup|error|warning|notice|debug|section|command)\]/
const BAD = /^\s*(?:npm )?(?:err!|error\b|fatal\b|failed\b|fail\b|✗|✖|×|\w*(?:Error|Exception):)/i
export const MOST_LINES = 2000

export function logLines(raw: string): JobLog {
  const all = raw.replace(SECTION, '').replace(ESCAPES, '').replace(/\r+\n/g, '\n').split('\n')
  const lines = all.flatMap((given): LogLine[] => {
    const shown = given.replace(STAMP, '')
    const last = shown.split('\r').findLast(x => x !== '') ?? ''
    const mark = MARK.exec(last)?.[1]
    if (mark === 'endgroup') return []
    const text = last.replace(MARK, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    return [{ text, ...(mark === 'error' || BAD.test(text) ? { isBad: true as const } : {}) }]
  })
  while (lines.length && !lines[lines.length - 1].text.trim()) lines.pop()
  return { lines: lines.slice(-MOST_LINES), isCut: lines.length > MOST_LINES }
}

export type JobsClient = {
  read: (pipe: Pipe) => Promise<PipeRead>
  log: (pipe: Pipe, job: PipeJob) => Promise<JobLog>
  cancel: (pipe: Pipe, job?: PipeJob) => Promise<void>
  retryAll: (pipe: Pipe) => Promise<void>
}

type JobsClientOptions = { run: Runner; log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>; timeoutMs?: number; now?: () => number }

const pathOf = (pipe: Pipe): string => (pipe.forge === ForgeId.Gl ? `projects/${encodeURIComponent(pipe.project)}` : `repos/${pipe.project}/actions`)
const pipePath = (pipe: Pipe): string => `${pathOf(pipe)}/${pipe.forge === ForgeId.Gl ? 'pipelines' : 'runs'}/${pipe.id}`

async function readGitlab(c: Client, pipe: Pipe): Promise<PipeRead | null> {
  const [found, jobs] = await Promise.all([c.call(pipe.forge, pipe.host, pipePath(pipe)), gitlabJobs(c, pipe.host, pathOf(pipe), pipe.id)])
  const fresh = gitlabPipe(found, jobs, pipe.host, pipe.project, { pr: pipe.pr, prRef: pipe.prRef, tag: pipe.trigger === 'tag', from: pipe.from, order: pipe.stages.map(s => s.name) })
  if (!fresh) return null
  const read = gitlabPipeJobs(fresh, jobs)
  return { pipe: fresh, jobs: read, isLive: read.some(j => j.state === JobState.Running || j.state === JobState.Pending) }
}

async function readGithub(c: Client, pipe: Pipe): Promise<PipeRead | null> {
  const [found, jobs] = await Promise.all([c.call(pipe.forge, pipe.host, pipePath(pipe)), githubJobs(c, pipe.host, `repos/${pipe.project}`, pipe.id)])
  const status = str(rec(found).status)
  const pending = status === 'waiting' ? await c.call(pipe.forge, pipe.host, `${pipePath(pipe)}/pending_deployments`) : []
  const fresh = githubPipe(found, jobs, pending, pipe.host, pipe.project, { pr: pipe.pr, prRef: pipe.prRef, tag: pipe.trigger === 'tag', from: pipe.from })
  return fresh ? { pipe: { ...fresh, url: fresh.url || pipe.url, ref: fresh.ref || pipe.ref }, jobs: githubPipeJobs(fresh, jobs), isLive: status !== 'completed' } : null
}

export function jobsClient({ run, log, timeoutMs = 30000, now = Date.now }: JobsClientOptions): JobsClient {
  const c = forgeClient({ run, log, timeoutMs, now })
  const idsOf = (pipe: Pipe) => ({ pipeline: pipe.id, project: pipe.project, host: pipe.host })

  async function timed<T>(what: string, pipe: Pipe, more: Json, work: () => Promise<T>): Promise<T> {
    const started = now()
    try {
      const out = await work()
      log.debug(`${what} done`, { ...idsOf(pipe), ...more, ms: now() - started })
      return out
    } catch (err) {
      const { why, err: message, fields } = failure(err)
      log.warn(`${what} failed`, { ...idsOf(pipe), ...more, ms: now() - started, why, err: message, ...fields })
      throw err
    }
  }

  return {
    read: pipe =>
      timed('pipeline jobs read', pipe, {}, async () => {
        const read = await (pipe.forge === ForgeId.Gl ? readGitlab(c, pipe) : readGithub(c, pipe))
        if (!read) throw new Error('the pipeline has no id')
        return read
      }),
    log: (pipe, job) =>
      timed('job log read', pipe, { id: job.id }, async () => {
        const isShown = pipe.forge === ForgeId.Gl ? job.state === JobState.Running || ENDED.has(job.state) : ENDED.has(job.state)
        if (!isShown || !/^[1-9]\d*$/.test(job.id)) return { lines: [], isCut: false }
        const cmd = [CLI[pipe.forge], 'api', '--hostname', pipe.host, `${pathOf(pipe)}/jobs/${job.id}/${pipe.forge === ForgeId.Gl ? 'trace' : 'logs'}`]
        const r = await run(cmd, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 })
        if (!r.ok) throw callFailed(r, cmd, timeoutMs)
        return logLines(r.out)
      }),
    cancel: (pipe, job) => timed(job ? 'job cancel' : 'pipeline cancel', pipe, job ? { id: job.id } : {}, async () => void (await c.call(pipe.forge, pipe.host, job ? `${pathOf(pipe)}/jobs/${job.id}/cancel` : `${pipePath(pipe)}/cancel`, []))),
    retryAll: pipe => timed('pipeline retry', pipe, {}, async () => void (await c.call(pipe.forge, pipe.host, `${pipePath(pipe)}/${pipe.forge === ForgeId.Gl ? 'retry' : 'rerun-failed-jobs'}`, []))),
  }
}

export const isMissing = (err: unknown): boolean => err instanceof CallFailed && /\b404\b|not found/i.test(err.message)
