// Monitors: the PRs and MRs you could watch, the pipelines with their
// manual gates, what a log watcher can read from, and starting a monitor on
// any of them. dominusd keeps the one Monitors model every client reads
// (services/monitors/model.ts), so the forges are asked once for all.

import { statSync } from 'node:fs'
import { readApprovals } from '../agents/proposals.ts'
import type { Image } from '../core/images.ts'
import { imageList } from '../core/images.ts'
import { expandHome } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { type AttachOptions, UNTILS } from '../services/monitors/attach.ts'
import { type Monitors, monitors, monitorsWorld } from '../services/monitors/model.ts'
import { attachDefaults, logsDefaults } from '../services/monitors/options.ts'
import { type Gate, type Pipe, gateKey, gateSig, pipeKey } from '../services/monitors/pipelines.ts'
import { repoKey } from '../services/monitors/checkout.ts'
import { roleCounts, sameUrl } from '../services/monitors/rows.ts'
import { type Source, matchesAny } from '../services/monitors/sources.ts'
import { load as settings } from '../settings/settings.ts'
import { type Context, actionBody } from './context.ts'
import { type Route, bool, invalid, isObj, none, notFound, objectBody, ok, oneOf, route, str, strings } from './http.ts'

const SOURCES: readonly Source[] = ['docker', 'kubernetes', 'elastic']

export function openMonitors(ctx: Context): Monitors {
  const m = monitors(monitorsWorld(), () => ctx.agents(), readApprovals)
  m.findClones()
  return m
}

const hostView = (h: { forge: string; host: string; at: number; ms?: number; ok: boolean; me?: string; missed?: string[]; why?: unknown; err?: unknown }) => ({
  forge: h.forge,
  host: h.host,
  at: h.at,
  isOk: h.ok,
  ...(h.me ? { me: h.me } : {}),
  ...(h.ms !== undefined ? { ms: h.ms } : {}),
  ...(h.missed?.length ? { missed: h.missed } : {}),
  ...(h.ok ? {} : { why: h.why, err: h.err }),
})

export function prsView(m: Monitors) {
  const watched = new Map(
    m
      .running()
      .filter(r => r.pr)
      .map(r => [sameUrl(r.pr!.url), r.key]),
  )
  const d = m.data
  return {
    hosts: d.hosts.map(hostView),
    counts: roleCounts(d.hosts, true),
    isRefreshing: d.refreshing,
    prs: d.hosts.flatMap(h => h.prs.map(pr => ({ ...pr, monitorKey: watched.get(sameUrl(pr.url)) ?? null, clone: d.checkouts.get(repoKey(pr.host, pr.repo)) ?? null }))),
  }
}

export function pipesView(m: Monitors) {
  const p = m.data.pipes
  return {
    hosts: p.hosts.map(hostView),
    isRefreshing: p.refreshing,
    dismissed: [...p.dismissed],
    pipelines: p.hosts.flatMap(h =>
      h.pipes
        .filter(pipe => !p.dismissed.has(pipeKey(pipe)))
        .map(pipe => ({
          ...pipe,
          key: pipeKey(pipe),
          gates: pipe.gates.map(g => ({ ...g, key: gateKey(pipe, g), ...(p.skipped[gateKey(pipe, g)] === gateSig(g) ? { isSkipped: true } : {}) })),
        })),
    ),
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
    })),
  }
}

function attachOptions(o: Record<string, unknown>): AttachOptions {
  const d = attachDefaults(settings())
  const watch = isObj(o.watch) ? o.watch : {}
  const flag = (k: 'pipeline' | 'comments' | 'rebase' | 'ping') => {
    const v = watch[k]
    if (v !== undefined && typeof v !== 'boolean') throw invalid(`watch.${k}`, `watch.${k} must be true or false`)
    return v ?? d.watch[k]
  }
  return {
    watch: { pipeline: flag('pipeline'), comments: flag('comments'), rebase: flag('rebase'), ping: flag('ping') },
    until: oneOf(o, 'until', UNTILS) ?? d.until,
    model: str(o, 'model') || d.model,
    effort: str(o, 'effort') || d.effort,
    brief: str(o, 'brief', { empty: true }) ?? '',
  }
}

const images = (o: Record<string, unknown>): Image[] => (Array.isArray(o.images) ? (imageList(o.images) as Image[]) : [])

function pipeOf(m: Monitors, key: string): Pipe {
  const pipe = m.data.pipes.hosts.flatMap(h => h.pipes).find(p => pipeKey(p) === key)
  if (!pipe) throw notFound(t('desktop.api.pipelineGone'))
  return pipe
}

function gateOf(pipe: Pipe, key: string): Gate {
  const gate = pipe.gates.find(g => gateKey(pipe, g) === key)
  if (!gate) throw notFound(t('desktop.api.gateGone'))
  return gate
}

export function monitorRoutes(ctx: Context, m: Monitors): Route[] {
  return [
    route('GET', '/v1/monitors', 'read', () => ok(runningView(m))),

    route('GET', '/v1/prs', 'read', async req => {
      if (req.query.get('refresh') === 'true') await m.refresh()
      return ok(prsView(m))
    }),

    route('POST', '/v1/prs/refresh', 'act', async req =>
      ctx.act(req, 'refresh prs', {}, async () => {
        await m.refresh()
        const bad = m.data.hosts.filter(h => !h.ok).length
        return { isOk: bad === 0, message: t('desktop.api.refreshed', { n: m.data.hosts.length, bad }) }
      }),
    ),

    route('POST', '/v1/monitors/pr', 'act', async req => {
      const o = objectBody(await req.body())
      const urls = strings(o, 'prUrls')
      if (!urls?.length) throw invalid('prUrls', 'prUrls must name at least one PR or MR')
      const all = m.data.hosts.flatMap(h => h.prs)
      const prs = urls.map(u => {
        const pr = all.find(p => sameUrl(p.url) === sameUrl(u))
        if (!pr) throw notFound(t('desktop.api.prGone', { url: u }))
        return pr
      })
      const options = attachOptions(o)
      m.findClones()
      return ctx.act(req, 'start pr monitors', { n: prs.length }, async () => actionBody(await m.startPrs(prs, options, images(o))))
    }),

    route('GET', '/v1/pipelines', 'read', async req => {
      if (req.query.get('refresh') === 'true') await m.refreshPipes()
      return ok(pipesView(m))
    }),

    route('POST', '/v1/monitors/pipeline', 'act', async req => {
      const target = str(objectBody(await req.body()), 'target', { required: true }) ?? ''
      return ctx.act(req, 'watch pipeline', { target }, async () => actionBody(await m.watchPipe(target)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/gates/{gateKey}/run', 'approve', async req => {
      const pipe = pipeOf(m, decodeURIComponent(req.params.pipelineKey))
      const gate = gateOf(pipe, decodeURIComponent(req.params.gateKey))
      return ctx.act(req, 'run gate', { id: gateKey(pipe, gate) }, async () => actionBody(await m.runGate(pipe, gate)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/gates/{gateKey}/skip', 'act', req => {
      const pipe = pipeOf(m, decodeURIComponent(req.params.pipelineKey))
      m.skipGate(pipe, gateOf(pipe, decodeURIComponent(req.params.gateKey)))
      return none()
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/dismiss', 'act', req => {
      m.dismiss(pipeKey(pipeOf(m, decodeURIComponent(req.params.pipelineKey))), true)
      return none()
    }),

    route('DELETE', '/v1/pipelines/{pipelineKey}/dismiss', 'act', req => {
      m.dismiss(decodeURIComponent(req.params.pipelineKey), false)
      return none()
    }),

    route('GET', '/v1/logs/sources', 'read', req => {
      const folder = expandHome(req.query.get('folder') ?? '')
      const blocked: Record<string, string> = { ...m.sources(folder) }
      const o = logsDefaults(settings())
      return ok({
        folder,
        sources: SOURCES.map(id => ({ id, isAvailable: !(id in blocked), blockedBy: blocked[id] ?? null })),
        envs: o.envs,
        protectedEnvs: o.envs.filter(e => matchesAny(e, o.protect)),
        levels: o.levels,
        fors: o.fors,
        defaults: { level: o.level, for: o.for, model: o.model, effort: o.effort },
      })
    }),

    route('POST', '/v1/monitors/logs', 'act', async req => {
      const o = objectBody(await req.body())
      const d = logsDefaults(settings())
      const spec = {
        env: str(o, 'env', { required: true }) ?? '',
        source: oneOf(o, 'source', SOURCES, true) as Source,
        folder: expandHome(str(o, 'folder', { required: true }) ?? ''),
        level: str(o, 'level') || d.level,
        for: str(o, 'for') || d.for,
        watchFor: str(o, 'watchFor', { empty: true }) ?? '',
        model: str(o, 'model') || d.model,
        effort: str(o, 'effort') || d.effort,
        protected: bool(o, 'isProtected') ?? false,
        images: images(o),
      }
      // The watcher starts in this folder: a missing one fails the spawn
      // with an ENOENT that names claude, not the folder.
      if (!isFolder(spec.folder)) throw invalid('folder', t('newAgent.noFolder', { path: spec.folder }))
      return ctx.act(req, 'start log watcher', { env: spec.env, source: spec.source }, async () => actionBody(await m.startLogs(spec)))
    }),
  ]
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}
