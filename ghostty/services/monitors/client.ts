// Monitors through dominusd's API, for the Alt+M popup: the PR and pipeline
// lists as dominusd fetched them, read back into the shapes the popup draws,
// and the actions on them, each answered once it's done.

import type { Image } from '../../core/images.ts'
import type { Caller } from '../remote.ts'
import { request } from '../remote.ts'
import type { Result } from '../result.ts'
import type { AttachOptions } from './attach.ts'
import { repoKey } from './checkout.ts'
import type { HostResult, Pr } from './forge.ts'
import type { LogsSpec } from './logs.ts'
import { type Gate, type Pipe, type PipeHost, gateKey, gateSig, pipeKey } from './pipelines.ts'
import type { Blocked, Source } from './sources.ts'

type HostView = { forge: 'gh' | 'gl'; host: string; at: number; ms?: number; isOk: boolean; me?: string; missed?: string[]; why?: string; err?: string }
type PrView = Pr & { monitorKey: string | null; clone: string | null }
type GateView = Gate & { key: string; isSkipped?: boolean }
type PipeView = Omit<Pipe, 'gates'> & { key: string; gates: GateView[] }

const hostOf = (h: HostView) => ({
  forge: h.forge,
  host: h.host,
  at: h.at,
  ms: h.ms ?? 0,
  ...(h.missed ? { missed: h.missed } : {}),
  ...(h.isOk ? { ok: true as const } : { ok: false as const, why: h.why, err: h.err ?? '' }),
})
const sameHost = (a: { forge: string; host: string }, b: { forge: string; host: string }): boolean => a.forge === b.forge && a.host === b.host

// A call that failed, as the Result it is, with nothing to read.
const failed = <T>({ data: _, ...r }: Result<unknown>): Result<T> => r

export type PrLists = { hosts: HostResult[]; isRefreshing: boolean; checkouts: Map<string, string> }

// `refresh` waits for a fetch that started after the ask.
export async function prsOverApi(c: Caller, refresh: boolean): Promise<Result<PrLists>> {
  const r = await request<{ hosts: HostView[]; isRefreshing: boolean; prs: PrView[] }>(c, 'GET', `/v1/prs${refresh ? '?refresh=true' : ''}`)
  if (!r.isOk || !r.data) return failed(r)
  const { hosts, prs, isRefreshing } = r.data
  const checkouts = new Map<string, string>()
  for (const pr of prs) if (pr.clone) checkouts.set(repoKey(pr.host, pr.repo), pr.clone)
  const strip = ({ monitorKey: _k, clone: _c, ...pr }: PrView): Pr => pr
  return {
    ...r,
    data: {
      hosts: hosts.map(h => ({ ...hostOf(h), me: h.me ?? '', prs: prs.filter(pr => sameHost(pr, h)).map(strip) }) as HostResult),
      isRefreshing,
      checkouts,
    },
  }
}

export type PipeLists = { hosts: PipeHost[]; isRefreshing: boolean; skipped: Record<string, string>; dismissed: Set<string> }

export async function pipesOverApi(c: Caller, refresh: boolean): Promise<Result<PipeLists>> {
  const r = await request<{ hosts: HostView[]; isRefreshing: boolean; dismissed: string[]; pipelines: PipeView[] }>(c, 'GET', `/v1/pipelines${refresh ? '?refresh=true' : ''}`)
  if (!r.isOk || !r.data) return failed(r)
  const { hosts, pipelines, dismissed, isRefreshing } = r.data
  const skipped: Record<string, string> = {}
  const pipes = pipelines.map(({ key: _k, gates, ...p }): Pipe => ({
    ...p,
    gates: gates.map(({ key: _g, isSkipped, ...g }) => {
      if (isSkipped) skipped[gateKey(p, g)] = gateSig(g)
      return g
    }),
  }))
  return {
    ...r,
    data: {
      hosts: hosts.map(h => ({ ...hostOf(h), pipes: pipes.filter(p => sameHost(p, h)) }) as PipeHost),
      isRefreshing,
      skipped,
      dismissed: new Set(dismissed),
    },
  }
}

const at = (pipe: Pipe) => `/v1/pipelines/${encodeURIComponent(pipeKey(pipe))}`
const gateAt = (pipe: Pipe, gate: Gate) => `${at(pipe)}/gates/${encodeURIComponent(gateKey(pipe, gate))}`

export const startPrsOverApi = (c: Caller, prs: readonly Pr[], o: AttachOptions, images: readonly Image[]): Promise<Result> =>
  request(c, 'POST', '/v1/monitors/pr?wait=true', { prUrls: prs.map(p => p.url), ...o, ...(images.length ? { images } : {}) })

export const watchPipeOverApi = (c: Caller, target: string): Promise<Result> => request(c, 'POST', '/v1/monitors/pipeline?wait=true', { target })

// Answers once the pipelines were fetched again after it.
export const runGateOverApi = (c: Caller, pipe: Pipe, gate: Gate): Promise<Result> => request(c, 'POST', `${gateAt(pipe, gate)}/run?wait=true`)

export const skipGateOverApi = (c: Caller, pipe: Pipe, gate: Gate): Promise<Result> => request(c, 'POST', `${gateAt(pipe, gate)}/skip`)

export const dismissOverApi = (c: Caller, key: string, on: boolean): Promise<Result> =>
  request(c, on ? 'POST' : 'DELETE', `/v1/pipelines/${encodeURIComponent(key)}/dismiss`)

export const startLogsOverApi = (c: Caller, spec: LogsSpec): Promise<Result> =>
  request(c, 'POST', '/v1/monitors/logs?wait=true', {
    env: spec.env,
    source: spec.source,
    folder: spec.folder,
    level: spec.level,
    for: spec.for,
    watchFor: spec.watchFor,
    model: spec.model,
    effort: spec.effort,
    isProtected: spec.protected,
    ...(spec.images?.length ? { images: spec.images } : {}),
  })

// What a log watcher can't read from in `folder`, and why.
export async function sourcesOverApi(c: Caller, folder: string): Promise<Result<Blocked>> {
  const r = await request<{ sources: { id: Source; isAvailable: boolean; blockedBy: string | null }[] }>(c, 'GET', `/v1/logs/sources?folder=${encodeURIComponent(folder)}`)
  if (!r.isOk || !r.data) return failed(r)
  return { ...r, data: Object.fromEntries(r.data.sources.filter(s => !s.isAvailable).map(s => [s.id, s.blockedBy ?? ''])) as Blocked }
}

export const stopOverApi = (c: Caller, monitorKey: string): Promise<Result> => request(c, 'POST', `/v1/monitors/${encodeURIComponent(monitorKey)}/stop`)
