import type { HostResult } from '../../clients/forge/prs.ts'
import type { Why } from '../../core/forge.ts'
import { ProposalStatus, readProposals } from '../../agents/proposals.ts'
import type { Monitors } from './model.ts'
import { attachDefaults, effortChoices } from './options.ts'
import { MODEL_IDS } from '../../settings/models.ts'
import { type Pipe, gateKey, gateSig, keepMsOf, pipeKey, shownGates, shownPipe } from '../../clients/forge/pipelines.ts'
import { repoKey } from '../../clients/forge/checkout.ts'
import { type Named, isRetryOf } from './retried.ts'
import { roleCounts } from './rows.ts'
import { type PipeRead, canOf, canRetryAll, isProduction } from '../../clients/forge/pipe-jobs.ts'
import { pipeFrom } from '../../settings/pipe-from.ts'
import { load as settings } from '../../settings/settings.ts'
import { MonitorState } from '../../agents/classify.ts'
import { sameUrl } from '../../core/pr-label.ts'
import { inUse } from '../../clients/forge/hosts.ts'

type Host = Pick<HostResult, 'forge' | 'host' | 'at'> & { ms?: number; me?: string; missed?: string[]; isPartial?: true } & ({ ok: true } | { ok: false; why: Why; err: string; until?: number })
const hostView = (h: Host) => ({
  forge: h.forge,
  host: h.host,
  at: h.at,
  isOk: h.ok,
  ...(h.me ? { me: h.me } : {}),
  ...(h.ms !== undefined ? { ms: h.ms } : {}),
  ...(h.missed?.length ? { missed: h.missed } : {}),
  ...(h.isPartial ? { isPartial: true } : {}),
  ...(h.ok ? {} : { why: h.why, err: h.err, ...(h.until ? { until: h.until } : {}) }),
})

export const watchedPrs = (m: Monitors): Map<string, string> =>
  new Map(
    m
      .running()
      .flatMap(r => (r.pr && r.m.state !== MonitorState.Ended && !r.standIn ? [[sameUrl(r.pr.url), r.key] as const] : [])),
  )

export function prsView(m: Monitors) {
  const watched = watchedPrs(m)
  const d = m.data
  const reviews = m.reviewStates()
  const v = settings()
  const hosts = inUse(d.hosts, v)
  const waits = (url: string, monitorKey: string | null): string | null => (!monitorKey ? (d.autoWaits.get(sameUrl(url)) ?? null) : null)
  return {
    hosts: hosts.map(hostView),
    counts: roleCounts(hosts, true),
    isRefreshing: d.refreshing,
    attach: { ...attachDefaults(v), models: [...MODEL_IDS], efforts: effortChoices() },
    prs: hosts.flatMap(h =>
      h.prs.map(({ gitlab: _, mark: _mark, sha: headSha, headPipeline: headPipelineId, ...pr }) => {
        const monitorKey = watched.get(sameUrl(pr.url)) ?? null
        return { ...pr, ...(headSha ? { headSha } : {}), ...(headPipelineId ? { headPipelineId } : {}), asked: pr.asked === true, monitorKey, clone: d.checkouts.get(repoKey(pr.host, pr.repo)) ?? null, autoStartWaits: waits(pr.url, monitorKey), reviewAgent: reviews.get(pr.url) ?? null }
      }),
    ),
  }
}

const scheduledRetries = () => readProposals().filter(p => p.status === ProposalStatus.Scheduled && p.kind === 'retry')
const retryOf = (retries: ReturnType<typeof scheduledRetries>, pipe: Pipe, jobs: readonly Named[], job: Named): string | null => retries.find(p => isRetryOf(p.job, pipe, jobs, job))?.id ?? null

export function pipesView(m: Monitors, now = Date.now()) {
  const p = m.data.pipes
  const retries = scheduledRetries()
  const v = settings()
  const keepMs = keepMsOf(v['monitors.pipelines.keepMins'])
  const show = pipeFrom(v['monitors.pipelines.show'])
  const hosts = inUse(p.hosts, v).map(h => ({ ...h, pipes: h.pipes.map(pipe => ({ ...pipe, from: show.filter(f => pipe.from.includes(f)) })).filter(pipe => pipe.from.length) }))
  const pipelines = hosts.flatMap(h =>
    h.pipes
      .filter(pipe => !p.dismissed.has(pipeKey(pipe)))
      .map(pipe => ({
        ...pipe,
        key: pipeKey(pipe),
        broken: (pipe.broken ?? []).map((j, _, all) => ({ ...j, isProduction: isProduction(j.name, j.stage), scheduled: retryOf(retries, pipe, all, j) })),
        ...(shownPipe(pipe, { skipped: p.skipped, keepMs, now }) ? {} : { isAged: true }),
        gates: pipe.gates.map(g => ({ ...g, key: gateKey(pipe, g), isProduction: isProduction(g.name, g.stage, g.env), ...(p.skipped[gateKey(pipe, g)] === gateSig(g) ? { isSkipped: true } : {}) })),
      })),
  )
  return {
    hosts: hosts.map(hostView),
    isRefreshing: p.refreshing,
    dismissed: [...p.dismissed],
    waiting: hosts.flatMap(h => h.pipes.filter(pipe => !p.dismissed.has(pipeKey(pipe)) && shownPipe(pipe, { skipped: p.skipped, keepMs, now }))).reduce((n, pipe) => n + shownGates(pipe, p.skipped).length, 0),
    pipelines,
  }
}

export function runningView(m: Monitors) {
  return {
    monitors: m.running().map(r => ({
      key: r.key,
      agentId: r.m.agent.id,
      kind: r.kind,
      group: r.group,
      state: r.m.state,
      title: r.m.agent.title,
      target: r.target,
      url: r.url,
      forge: r.forge || null,
      startedAt: r.m.startedAt,
      lastEvent: r.m.event,
      ended: r.m.ended,
      waits: r.waits.map(p => p.id),
      handed: r.handed.map(p => p.id),
      standIn: r.standIn ?? null,
    })),
  }
}

export function jobsView(pipe: Pipe, { jobs, isLive }: PipeRead) {
  const retries = scheduledRetries()
  return {
    key: pipeKey(pipe),
    isLive,
    canCancel: isLive,
    canRetryAll: canRetryAll(pipe.forge, jobs, isLive),
    jobs: jobs.map(j => {
      const scheduled = retryOf(retries, pipe, jobs, j)
      return { ...j, can: scheduled ? null : canOf(pipe.forge, j, isLive), scheduled }
    }),
  }
}
