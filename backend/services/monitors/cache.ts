import { isRecord } from '../../core/json.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { prRef, sameUrl } from '../../core/pr-label.ts'
import type { Settings } from '../../settings/catalog.ts'
import { ForgeId } from '../../core/forge.ts'
import type { HostResult, Pr } from '../../clients/forge/prs.ts'
import { PipeFrom, pipeFrom } from '../../settings/pipe-from.ts'
import type { OpenPr, Pipe, PipeHost, PipeQuery, PrSource } from '../../clients/forge/pipelines.ts'
import { MonitorKind, type RunRow } from './rows.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import { MonitorState } from '../../agents/classify.ts'
import { type HostSettings, configuredHosts, projectsOf } from '../../clients/forge/hosts.ts'
import { parsePrUrl } from '../../core/pr-url.ts'

const log = logger('monitors')

type PipesCache = { hosts: PipeHost[]; sources: PipeFrom[]; skipped: Record<string, string>; dismissed: string[] }
export type Cache = { prs: HostResult[]; pipes: PipesCache }

const isHost = (v: unknown, list: 'prs' | 'pipes'): boolean =>
  isRecord(v) && (v.forge === 'gh' || v.forge === 'gl') && typeof v.host === 'string' && Array.isArray(v[list]) && typeof v.ok === 'boolean'
const isHostResult = (v: unknown): v is HostResult => isHost(v, 'prs')
const isPipeHost = (v: unknown): v is PipeHost => isHost(v, 'pipes')

const withFrom = (p: Pipe): Pipe => ({ ...p, name: p.name ?? '', number: p.number ?? (p.forge === ForgeId.Gl ? p.id : 0), from: Array.isArray(p.from) ? p.from : [p.pr ? PipeFrom.Watched : PipeFrom.Branches] })

function cacheOf(v: unknown): Cache {
  const none: Cache = { prs: [], pipes: { hosts: [], sources: [], skipped: {}, dismissed: [] } }
  if (!isRecord(v)) return none
  const p = isRecord(v.pipelines) ? v.pipelines : {}
  const skipped = isRecord(p.skipped) ? Object.fromEntries(Object.entries(p.skipped).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}
  const dismissed = Array.isArray(p.dismissed) ? p.dismissed.filter((k): k is string => typeof k === 'string') : []
  return {
    prs: Array.isArray(v.prs) ? v.prs.filter(isHostResult) : [],
    pipes: { hosts: Array.isArray(p.hosts) ? p.hosts.filter(isPipeHost).map(h => ({ ...h, pipes: h.pipes.map(withFrom) })) : [], sources: pipeFrom(p.sources), skipped, dismissed },
  }
}

export const readCache = (file: string): Cache => readStateFile({ file, parse: cacheOf, log, unreadable: 'cache unreadable' })

export type Cached = { hosts: readonly HostResult[]; pipes: { hosts: readonly PipeHost[]; sources: readonly PipeFrom[]; skipped: Readonly<Record<string, string>>; dismissed: ReadonlySet<string> } }

export function writeCache(file: string, s: Cached): void {
  const value = { v: 1, prs: s.hosts, pipelines: { hosts: s.pipes.hosts, sources: s.pipes.sources, skipped: s.pipes.skipped, dismissed: [...s.pipes.dismissed] } }
  try {
    writeStateFile(file, value)
  } catch (err) {
    log.warn('cache not written', { path: file, err: errorMessage(err) })
  }
}

export const MOST_PRS = 40
const HEAD_KEEPS_MS = 30_000

const wasJustRead = (h: HostResult, now: number): boolean => h.ok && now - (h.at - h.ms) < HEAD_KEEPS_MS

function prSources(prHosts: readonly HostResult[], running: readonly RunRow[], show: ReadonlySet<PipeFrom>, now: number): PrSource[] {
  const out = new Map<string, PrSource>()
  const add = (from: PipeFrom, p: Omit<PrSource, 'from'>) => {
    if (!show.has(from)) return
    const had = out.get(sameUrl(p.url))
    if (had) had.from.push(from)
    else out.set(sameUrl(p.url), { ...p, from: [from] })
  }
  const listed = prHosts.flatMap(h => h.prs).sort((a, b) => b.createdAt - a.createdAt)
  const heads = new Map(prHosts.filter(h => wasJustRead(h, now)).flatMap(h => h.prs.flatMap(pr => (pr.sha ? [[sameUrl(pr.url), pr.sha] as const] : []))))
  const source = (pr: Pr) => ({ forge: pr.forge, host: pr.host, project: pr.repo, number: pr.number, url: pr.url })
  for (const r of running) {
    const ref = r.kind === MonitorKind.Pr && r.m.state !== MonitorState.Ended && !r.standIn && r.url ? parsePrUrl(r.url) : null
    if (ref) add(PipeFrom.Watched, { forge: ref.forge, host: ref.host, project: ref.repo, number: ref.number, url: r.url })
  }
  for (const pr of listed) if (pr.mine) add(PipeFrom.Mine, source(pr))
  for (const pr of listed) if (pr.review) add(PipeFrom.Review, source(pr))
  return [...out].map(([url, p]) => {
    const sha = heads.get(url)
    return sha ? { ...p, sha } : p
  })
}

function openPrs(prs: readonly Pr[]): OpenPr[] {
  const bases = new Set(prs.map(pr => `${pr.repo}\t${pr.base}`))
  return prs.filter(pr => pr.head && !bases.has(`${pr.repo}\t${pr.head}`)).map(pr => ({ project: pr.repo, branch: pr.head, url: pr.url, prRef: prRef(pr.forge, pr.number) }))
}

export function pipeQueries(
  v: HostSettings & Pick<Settings, 'monitors.pipelines.projects' | 'monitors.pipelines.refs' | 'monitors.pipelines.show'>,
  prHosts: readonly HostResult[],
  running: readonly RunRow[],
  checkouts: Iterable<string> = [],
  now = Date.now(),
): PipeQuery[] {
  const show = new Set(pipeFrom(v['monitors.pipelines.show']))
  const configured = v['monitors.pipelines.projects']
  const clones = [...checkouts]
  const sources = prSources(prHosts, running, show, now)
  return configuredHosts(v).flatMap(({ forge, host }) => {
    const read = prHosts.find(h => h.forge === forge && h.host === host)
    const me = read?.me ?? ''
    const listed = configured.length ? configured.filter(p => p.toLowerCase().startsWith(`${host.toLowerCase()}/`)).map(p => p.slice(host.length + 1)) : [...new Set((read?.prs ?? []).map(pr => pr.repo))]
    const projects = show.has(PipeFrom.Branches) ? listed : []
    const started = me && show.has(PipeFrom.Started) ? projectsOf(forge, host, configured, prHosts, clones) : []
    const all = sources.filter(p => p.forge === forge && p.host.toLowerCase() === host.toLowerCase())
    if (all.length > MOST_PRS) log.info('pipelines read for the newest PRs only', { forge, host, n: all.length, most: MOST_PRS })
    const prs = all.slice(0, MOST_PRS)
    return projects.length || prs.length || started.length ? [{ forge, host, me, projects, refs: v['monitors.pipelines.refs'], prs, started, ...(started.length ? { open: openPrs(read?.prs ?? []) } : {}) }] : []
  })
}
