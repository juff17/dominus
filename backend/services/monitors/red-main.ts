import { ForgeId, failure } from '../../core/forge.ts'
import { type JsonRecord, isRecord, num, rec, records, str } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { pool } from '../../core/proc.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import { t } from '../../core/text.ts'
import { appOf, find } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import { projectsOf } from './autowatch.ts'
import { configuredHosts } from './cache.ts'
import type { HostResult } from './forge.ts'
import { JobState, githubJobState, gitlabJobState } from './pipelines.ts'

const EVERY_MS = 5 * 60_000
const SINCE_MS = 24 * 3600_000
const KEEP_MS = 7 * SINCE_MS
const MOST_JOBS = 3

type MainRun = { id: number; key: string; name: string; try: string; isRed: boolean; title: string; url: string }
type Place = { forge: ForgeId; host: string; project: string; me: string }
type Told = Record<string, { run: string; note: string; at: number }>

const enc = encodeURIComponent

export function runsPath(p: Pick<Place, 'forge' | 'project'>, branch: string, me: string, since: number): string {
  const iso = `${new Date(since).toISOString().slice(0, 19)}Z`
  if (p.forge === ForgeId.Gl) return `projects/${enc(p.project)}/pipelines?ref=${enc(branch)}&updated_after=${enc(iso)}${me ? `&username=${enc(me)}` : ''}&per_page=30`
  return `repos/${p.project}/actions/runs?branch=${enc(branch)}&exclude_pull_requests=true&created=${enc(`>=${iso}`)}${me ? `&actor=${enc(me)}` : ''}&per_page=50`
}

const NOT_ON_MAIN = new Set(['pull_request', 'pull_request_target', 'merge_request_event', 'workflow_run'])

function runOf(forge: ForgeId, r: JsonRecord): (MainRun & { state: JobState }) | null {
  const id = num(r.id)
  if (!id || NOT_ON_MAIN.has(str(forge === ForgeId.Gl ? r.source : r.event))) return null
  const state = forge === ForgeId.Gl ? gitlabJobState(str(r.status)) : githubJobState(str(r.status), str(r.conclusion))
  const more = forge === ForgeId.Gl ? { name: '', try: str(r.updated_at), title: '', url: str(r.web_url) } : { name: str(r.name), try: String(num(r.run_attempt) || 1), title: str(r.display_title), url: str(r.html_url) }
  return { id, key: more.name, ...more, isRed: state === JobState.Failed, state }
}

export function newestSettled(forge: ForgeId, answer: unknown): MainRun[] {
  const all = records(forge === ForgeId.Gl ? answer : rec(answer).workflow_runs)
    .flatMap(r => runOf(forge, r) ?? [])
    .filter(r => r.state === JobState.Failed || r.state === JobState.Success)
    .sort((a, b) => b.id - a.id)
  const newest = new Map<string, MainRun>()
  for (const { state: _, ...r } of all) if (!newest.has(r.key)) newest.set(r.key, r)
  return [...newest.values()]
}

function failedJobNames(forge: ForgeId, answer: unknown): string[] {
  const jobs = records(forge === ForgeId.Gl ? answer : rec(answer).jobs)
  return jobs.filter(j => (forge === ForgeId.Gl ? str(j.status) === 'failed' && j.allow_failure !== true : githubJobState(str(j.status), str(j.conclusion)) === JobState.Failed)).map(j => str(j.name))
}

const jobsPath = (p: Place, id: number): string => (p.forge === ForgeId.Gl ? `projects/${enc(p.project)}/pipelines/${id}/jobs?scope[]=failed&per_page=100` : `repos/${p.project}/actions/runs/${id}/jobs?per_page=100`)

const parseTold = (v: unknown): Told =>
  Object.fromEntries(Object.entries(rec(rec(v).told)).flatMap(([k, x]) => (isRecord(x) && typeof x.run === 'string' && typeof x.note === 'string' && typeof x.at === 'number' ? [[k, { run: x.run, note: x.note, at: x.at }]] : [])))

type RedMainWorld = {
  settings: () => Settings
  hosts: () => readonly HostResult[]
  checkouts: () => ReadonlyMap<string, string>
  call: (forge: ForgeId, host: string, path: string) => Promise<unknown>
  note: (title: string, message: string, url: string) => string
  dropNote: (id: string) => void
  file: string
  now: () => number
  log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>
}

type RedMain = { look: () => Promise<void>; start: () => () => void }

export function redMain(w: RedMainWorld): RedMain {
  const branches = new Map<string, string>()
  let looking: Promise<void> | null = null

  async function branchOf(p: Place): Promise<string> {
    const key = `${p.forge}:${p.host}/${p.project}`.toLowerCase()
    const had = branches.get(key)
    if (had) return had
    const branch = str(rec(await w.call(p.forge, p.host, p.forge === ForgeId.Gl ? `projects/${enc(p.project)}` : `repos/${p.project}`)).default_branch)
    if (branch) branches.set(key, branch)
    return branch
  }

  async function jobsOf(p: Place, id: number): Promise<string> {
    try {
      const names = failedJobNames(p.forge, await w.call(p.forge, p.host, jobsPath(p, id)))
      return [...names.slice(0, MOST_JOBS), ...(names.length > MOST_JOBS ? [t('monitors.redMain.more', { n: names.length - MOST_JOBS })] : [])].join(', ')
    } catch (err) {
      w.log.warn('failed jobs not read', { id, host: p.host, project: p.project, err: errorMessage(err), ...failure(err).fields })
      return ''
    }
  }

  async function settle(p: Place, branch: string, r: MainRun, told: Told): Promise<void> {
    const key = `${p.forge}:${p.host}/${p.project}:${r.key}`.toLowerCase()
    const run = `${r.id}@${r.try}`
    const had = told[key]
    if (!r.isRed) {
      if (!had) return
      w.dropNote(had.note)
      delete told[key]
      w.log.info('main passes again', { id: r.url, host: p.host, project: p.project, ref: branch })
      return
    }
    if (had?.run === run) {
      had.at = w.now()
      return
    }
    const jobs = await jobsOf(p, r.id)
    if (had) w.dropNote(had.note)
    const message = [r.title, jobs ? t('monitors.redMain.jobs', { jobs }) : ''].filter(Boolean).join(' · ') || t('monitors.redMain.open')
    const title = r.name ? t('monitors.redMain.title', { project: p.project, ref: branch, name: r.name }) : t('monitors.redMain.pipeline', { project: p.project, ref: branch })
    told[key] = { run, note: w.note(title, message, r.url), at: w.now() }
    w.log.info('red main told', { id: r.url, host: p.host, project: p.project, ref: branch, jobs })
  }

  async function once(): Promise<void> {
    const v = w.settings()
    const wanted = configuredHosts(v).filter(h => find(v.automations, appOf(h.forge), 'red', 'main'))
    if (!wanted.length) return
    const started = w.now()
    const configured = v['monitors.pipelines.projects']
    const listed = new Set(configured.map(p => p.toLowerCase()))
    const hosts = w.hosts().filter(h => h.ok && h.me && wanted.some(x => x.forge === h.forge && x.host === h.host))
    const places = hosts.flatMap(h => projectsOf(h.forge, h.host, configured, w.hosts(), w.checkouts().keys()).map((project): Place => ({ forge: h.forge, host: h.host, project, me: h.me ?? '' })))
    if (!places.length) return
    const read = await pool(places, 4, async p => {
      try {
        const branch = await branchOf(p)
        if (!branch) return []
        const me = listed.has(`${p.host}/${p.project}`.toLowerCase()) ? '' : p.me
        const answer = await w.call(p.forge, p.host, runsPath(p, branch, me, started - SINCE_MS))
        return newestSettled(p.forge, answer).map(r => ({ p, branch, r }))
      } catch (err) {
        const { why, err: message, fields } = failure(err)
        w.log.warn('main not read', { host: p.host, project: p.project, why, err: message, ...fields })
        return []
      }
    })
    const saved = readStateFile({ file: w.file, parse: parseTold, log: w.log, unreadable: 'red main file unreadable' })
    const told = Object.fromEntries(Object.entries(saved).filter(([, x]) => started - x.at < KEEP_MS))
    const before = JSON.stringify(saved)
    for (const { p, branch, r } of read.flat()) await settle(p, branch, r, told)
    if (JSON.stringify(told) !== before) writeStateFile(w.file, { v: 1, told })
    w.log.debug('main looked at', { ms: w.now() - started, projects: places.length, told: Object.keys(told).length })
  }

  const look = (): Promise<void> => {
    looking ??= once()
      .catch(err => w.log.error('main look failed', { err: errorMessage(err) }))
      .finally(() => {
        looking = null
      })
    return looking
  }

  return {
    look,
    start: () => {
      const timer = setInterval(() => void look(), EVERY_MS)
      timer.unref()
      return () => clearInterval(timer)
    },
  }
}
