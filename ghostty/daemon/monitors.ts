// Monitors: the PRs and MRs you could watch, the pipelines with their
// manual gates, what a log watcher can read from, and starting a monitor on
// any of them. dominusd keeps one Monitors state, as the Alt+M popup does
// while it's open, and runs that popup's own effects on it with no screen.

import { statSync } from 'node:fs'
import type { Image } from '../core/images.ts'
import { imageList } from '../core/images.ts'
import { expandHome } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { monitorsEffects, world } from '../viewer/monitors/effects.ts'
import { startOptions } from '../viewer/monitors/options.ts'
import { type Act, allRunning, start } from '../viewer/monitors/state.ts'
import type { MonitorsState } from '../viewer/monitors/state.ts'
import { UNTILS, type AttachOptions } from '../viewer/monitors/prs/attach.ts'
import { gateKey, pipeKey } from '../viewer/monitors/pipes/pipelines.ts'
import type { Source } from '../viewer/monitors/logs/sources.ts'
import { isProtected } from '../viewer/monitors/logs/state.ts'
import { roleCounts, sameUrl } from '../viewer/monitors/rows.ts'
import { type ActionResult, type Context, noteResult } from './context.ts'
import { type Route, bool, invalid, isObj, notFound, objectBody, ok, oneOf, route, str, strings } from './http.ts'

const SOURCES: readonly Source[] = ['docker', 'kubernetes', 'elastic']

export type Monitors = { s: MonitorsState; fx: ReturnType<typeof monitorsEffects>; refresh: () => Promise<void> }

export function openMonitors(ctx: Context): Monitors {
  const s = start(startOptions())
  const fx = monitorsEffects(s, {
    ...world(),
    agents: () => ctx.agents(),
    draw: () => {},
    quit: () => {},
    outside: () => {
      throw new Error('no terminal')
    },
  })
  fx.load()
  fx.findClones()
  let inflight: Promise<void> | null = null
  const refresh = () => (inflight ??= fx.refresh().finally(() => (inflight = null)))
  return { s, fx, refresh }
}

// Runs one act and gives its note as the result.
async function runAct(m: Monitors, act: Act): Promise<ActionResult> {
  m.s.note = null
  m.fx.agents()
  await m.fx.run(act)
  await m.fx.settled()
  const n = m.s.note as { text: string; tone: string } | null
  return n ? noteResult(n) : { isOk: true, message: '' }
}

const hostView = (h: { forge: string; host: string; at: number; ok: boolean } & Record<string, unknown>) => ({
  forge: h.forge,
  host: h.host,
  at: h.at,
  isOk: h.ok,
  ...(h.ok ? {} : { why: h.why, err: h.err }),
})

export function prsView(m: Monitors) {
  // The running monitors come from the agents: read them first, as
  // runningView does, or no PR shows the monitor already on it.
  m.fx.agents()
  const watched = new Map(allRunning(m.s).filter(r => r.pr).map(r => [sameUrl(r.pr!.url), r.key]))
  const prs = m.s.hosts.flatMap(h => h.prs.map(pr => ({ ...pr, monitorKey: watched.get(sameUrl(pr.url)) ?? null })))
  return {
    hosts: m.s.hosts.map(h => hostView(h as never)),
    counts: roleCounts(m.s.hosts, true),
    isRefreshing: m.s.refreshing,
    prs,
  }
}

export function pipesView(m: Monitors) {
  return {
    hosts: m.s.pipes.hosts.map(h => hostView(h as never)),
    isRefreshing: m.s.pipes.refreshing,
    pipelines: m.s.pipes.hosts.flatMap(h =>
      h.pipes
        .filter(p => !m.s.pipes.dismissed.has(pipeKey(p)))
        .map(p => ({ ...p, key: pipeKey(p), gates: p.gates.map(g => ({ ...g, key: gateKey(p, g) })) })),
    ),
  }
}

export function runningView(m: Monitors) {
  m.fx.agents()
  return {
    monitors: allRunning(m.s).map(r => ({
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

function attachOptions(o: Record<string, unknown>, m: Monitors): AttachOptions {
  const d = m.s.options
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

export function monitorRoutes(ctx: Context, m: Monitors): Route[] {
  return [
    route('GET', '/v1/monitors', () => ok(runningView(m))),

    route('GET', '/v1/prs', async req => {
      if (req.query.get('refresh') === 'true') await m.refresh()
      return ok(prsView(m))
    }),

    route('POST', '/v1/prs/refresh', async req => ctx.act(req, 'refresh prs', {}, async () => {
      await m.refresh()
      const bad = m.s.hosts.filter(h => !h.ok).length
      return { isOk: bad === 0, message: t('desktop.api.refreshed', { n: m.s.hosts.length, bad }) }
    })),

    route('POST', '/v1/monitors/pr', async req => {
      const o = objectBody(await req.body())
      const urls = strings(o, 'prUrls')
      if (!urls?.length) throw invalid('prUrls', 'prUrls must name at least one PR or MR')
      const all = m.s.hosts.flatMap(h => h.prs)
      const prs = urls.map(u => {
        const pr = all.find(p => sameUrl(p.url) === sameUrl(u))
        if (!pr) throw notFound(t('desktop.api.prGone', { url: u }))
        return pr
      })
      const options = attachOptions(o, m)
      m.fx.findClones()
      return ctx.act(req, 'start pr monitors', { n: prs.length }, () => runAct(m, { do: 'start', prs, options, images: images(o) }))
    }),

    route('GET', '/v1/pipelines', async req => {
      if (req.query.get('refresh') === 'true') await m.fx.refreshPipes()
      return ok(pipesView(m))
    }),

    route('POST', '/v1/monitors/pipeline', async req => {
      const target = str(objectBody(await req.body()), 'target', { required: true }) ?? ''
      return ctx.act(req, 'watch pipeline', { target }, () => runAct(m, { do: 'watchPipe', target }))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/gates/{gateKey}/run', async req => {
      const pk = decodeURIComponent(req.params.pipelineKey)
      const gk = decodeURIComponent(req.params.gateKey)
      const pipe = m.s.pipes.hosts.flatMap(h => h.pipes).find(p => pipeKey(p) === pk)
      if (!pipe) throw notFound(t('desktop.api.pipelineGone'))
      const gate = pipe.gates.find(g => gateKey(pipe, g) === gk)
      if (!gate) throw notFound(t('desktop.api.gateGone'))
      return ctx.act(req, 'run gate', { id: gk }, () => runAct(m, { do: 'gate', pipe, gate }))
    }),

    route('GET', '/v1/logs/sources', async req => {
      const folder = expandHome(req.query.get('folder') ?? '')
      m.s.logs.folder = folder
      await m.fx.readLogsWorld()
      const blocked = m.s.logs.blocked ?? {}
      const o = m.s.logs.options
      return ok({
        folder,
        sources: SOURCES.map(id => ({ id, isAvailable: !(id in blocked), blockedBy: (blocked as Record<string, string>)[id] ?? null })),
        envs: o.envs,
        protectedEnvs: o.envs.filter(e => isProtected(m.s.logs, e)),
        levels: o.levels,
        fors: o.fors,
        defaults: { level: o.level, for: o.for, model: o.model, effort: o.effort },
      })
    }),

    route('POST', '/v1/monitors/logs', async req => {
      const o = objectBody(await req.body())
      const d = m.s.logs.options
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
      return ctx.act(req, 'start log watcher', { env: spec.env, source: spec.source }, () => runAct(m, { do: 'logs', spec }))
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
