import { SESSION_WATCH } from '../../agents/coders/coder.ts'
import { monitorsOf } from '../../agents/board.ts'
import { markStopped } from '../../agents/client.ts'
import { file } from '../../core/contract.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { processes } from '../../core/procfs.ts'
import { fileVersion, filesVersion } from '../../core/versions.ts'
import { attachedFile, disarm, isArming } from './attach.ts'
import { t } from '../../core/text.ts'
import { type AttachOptions, UNTILS } from './attach.ts'
import type { Monitors } from './model.ts'
import { attachDefaults, effortChoices } from './options.ts'
import { MODEL_IDS } from '../../settings/models.ts'

const picked = <T extends string>(o: Record<string, unknown>, key: string, values: readonly T[]): T | undefined => (str(o, key) ? oneOf(o, key, values) : undefined)
import { type Gate, type Pipe, gateKey, parsePipeTarget, pipeKey } from '../../clients/forge/pipelines.ts'
import { monitorUrl } from './rows.ts'
import { stopMonitor, stopMonitorCheck } from './stop.ts'
import { JobCan, type PipeJob, RETRIES, canOf, canRetryAll, isMissing } from '../../clients/forge/pipe-jobs.ts'
import { type Retrying, retryJob } from './retry.ts'
import { type Result, warn } from '../../core/result.ts'
import { load as settings, settingsFile } from '../../settings/settings.ts'
import { type Context, actionBody } from '../../server/context.ts'
import { agentsPart } from '../../server/context.ts'
import { Problem, conflict, flag, imagesOf, invalid, isObj, none, notFound, objectBody, ok, oneOf, route, str, strings } from '../../server/http.ts'
import type { Agent } from '../../agents/classify.ts'
import { RouteScope } from '../../server/auth.ts'
import { sameUrl } from '../../core/pr-label.ts'
import { type Part, resource } from '../../server/module.ts'
import { jobsView, pipesView, prsView, runningView } from './view.ts'

function attachOptions(o: Record<string, unknown>): AttachOptions {
  const d = attachDefaults(settings())
  if (o.watch !== undefined && o.watch !== null && !isObj(o.watch)) throw invalid('watch', 'watch is an object')
  const watch = isObj(o.watch) ? o.watch : {}
  const watched = (k: 'pipeline' | 'comments' | 'rebase' | 'ping') => {
    const v = watch[k]
    if (v !== undefined && typeof v !== 'boolean') throw invalid(`watch.${k}`, `watch.${k} must be true or false`)
    return v ?? d.watch[k]
  }
  return {
    watch: { pipeline: watched('pipeline'), comments: watched('comments'), rebase: watched('rebase'), ping: watched('ping') },
    until: oneOf(o, 'until', UNTILS) ?? d.until,
    model: picked(o, 'model', MODEL_IDS) ?? d.model,
    effort: picked(o, 'effort', effortChoices()) ?? d.effort,
    brief: str(o, 'brief', { empty: true }) ?? '',
  }
}

function pipeOf(m: Monitors, key: string): Pipe {
  const pipe = m.data.pipes.hosts.flatMap(h => h.pipes).find(p => pipeKey(p) === key)
  if (!pipe) throw notFound(t('desktop.api.pipelineGone'))
  return pipe
}

async function fromForge<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (err) {
    if (isMissing(err)) throw notFound(t('desktop.api.jobGone'))
    throw new Problem(502, 'forge-failed', errorMessage(err))
  }
}

const moved = (job: string): Result => warn(t('desktop.api.jobMoved', { job }))

function gateOf(pipe: Pipe, key: string): Gate {
  const gate = pipe.gates.find(g => gateKey(pipe, g) === key)
  if (!gate) throw notFound(t('desktop.api.gateGone'))
  return gate
}

export function monitorRoutes(ctx: Context, m: Monitors, { retrying, closeSession }: { retrying: Retrying; closeSession: (a: Agent) => Promise<Result> }): Part {
  const log = logger('monitors')
  const watched = agentsPart(ctx, a => [a.id, a.title, a.state, a.stopped ?? false, a.monitors.map(x => [x.key, x.state, x.event?.at ?? 0, x.ended?.at ?? 0])])
  const proposals = () => filesVersion(file('approvals'), name => name.endsWith('.json'))
  const resources = [
    resource('/v1/monitors', () => [watched(), proposals(), fileVersion(attachedFile()), m.data.hosts.map(h => [h.at, h.ok])]),
    resource('/v1/prs', () => [m.data.refreshing, m.data.hosts.map(h => [h.at, h.ok]), m.data.checkouts.size, [...m.data.autoWaits], watched(), proposals(), fileVersion(settingsFile()), [...m.reviewStates()].map(([url, r]) => `${r.state} ${url}`)]),
    resource('/v1/pipelines', () => {
      const p = m.data.pipes
      return [p.refreshing, p.rev, m.arePipesBehind(), p.hosts.map(h => [h.at, h.ok]), p.skipped, [...p.dismissed], proposals(), fileVersion(settingsFile()), Math.floor(Date.now() / 60_000)]
    }),
  ]
  const jobNow = async (params: Record<string, string>): Promise<{ pipe: Pipe; job: PipeJob; isLive: boolean }> => {
    const pipe = pipeOf(m, params.pipelineKey)
    const { jobs, isLive } = await fromForge(() => m.jobsOf(pipe))
    const job = jobs.find(j => j.id === params.jobId)
    if (!job) throw notFound(t('desktop.api.jobGone'))
    return { pipe, job, isLive }
  }
  const routes = [
    route('GET', '/v1/monitors', RouteScope.Read, () => ok(runningView(m))),
    route('POST', '/v1/monitors/{monitorKey}/stop', RouteScope.Act, async req => {
      const key = req.params.monitorKey
      const found = monitorsOf(ctx.agents()).find(x => x.key === key)
      if (!found) throw notFound(t('desktop.api.monitorGone'))
      const c = stopMonitorCheck(found)
      if (c.refuse !== undefined) return ok({ isOk: false, tone: 'info', message: c.refuse })
      const w = {
        agents: () => ctx.agents(),
        log: logger('monitors'),
        processes,
        kill: (pid: number, sig: NodeJS.Signals) => process.kill(pid, sig),
        markStopped,
        close: closeSession,
      }
      const r = await stopMonitor(found, w)
      if (r.isOk) disarm(m.data, [monitorUrl(found)], found.startedAt, log)
      if (r.isOk && found.task === SESSION_WATCH) ctx.tell('agent closed', found.agent)
      return ok(actionBody(r))
    }),

    route('GET', '/v1/prs', RouteScope.Read, async req => {
      if (flag(req.query, 'refresh')) await m.refresh()
      return ok(prsView(m))
    }),

    route('POST', '/v1/prs/refresh', RouteScope.Act, async req =>
      ctx.act(req, 'refresh prs', {}, async () => {
        await m.refresh()
        const bad = m.data.hosts.filter(h => !h.ok).length
        return { isOk: bad === 0, message: t('desktop.api.refreshed', { n: m.data.hosts.length, bad }) }
      }),
    ),

    route('POST', '/v1/monitors/pr', RouteScope.Spawn, async req => {
      const o = objectBody(await req.body())
      const urls = strings(o, 'prUrls')
      if (!urls?.length) throw invalid('prUrls', 'prUrls must name at least one PR')
      const options = attachOptions(o)
      const images = imagesOf(o) ?? []
      const all = m.data.hosts.flatMap(h => h.prs)
      const found = urls.map(u => {
        const pr = all.find(p => sameUrl(p.url) === sameUrl(u))
        if (!pr) throw notFound(t('desktop.api.prGone', { url: u }))
        return pr
      })
      const watching = new Set(prsView(m).prs.filter(p => p.monitorKey).map(p => sameUrl(p.url)))
      const rows = m.running()
      const isTaken = (url: string) => watching.has(sameUrl(url)) || isArming(url, m.data.attached, rows, Date.now())
      const prs = found.filter((pr, i) => found.findIndex(x => sameUrl(x.url) === sameUrl(pr.url)) === i && !isTaken(pr.url))
      if (!prs.length) throw conflict('watched', t('monitors.notes.watchedAlready'))
      m.findClones()
      return ctx.act(req, 'start pr monitors', { n: prs.length }, async () => actionBody(await m.startPrs(prs, options, images)))
    }),

    route('GET', '/v1/pipelines', RouteScope.Read, async req => {
      if (flag(req.query, 'refresh')) await m.refreshPipes()
      else if (m.arePipesBehind()) void m.refreshPipes().catch(err => log.warn('pipelines not refreshed', { err: errorMessage(err) }))
      return ok(pipesView(m))
    }),

    route('POST', '/v1/monitors/pipeline', RouteScope.Spawn, async req => {
      const target = (str(objectBody(await req.body()), 'target', { required: true }) ?? '').trim()
      if (/[\x00-\x1f\x7f]/.test(target) || !parsePipeTarget(target)) throw invalid('target', t('monitors.pipes.notes.notATarget'))
      return ctx.act(req, 'watch pipeline', { target }, async () => actionBody(await m.watchPipe(target)))
    }),

    route('GET', '/v1/pipelines/{pipelineKey}/jobs', RouteScope.Read, async req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      const was = m.data.pipes.rev
      const read = await fromForge(() => m.jobsOf(pipe))
      if (m.data.pipes.rev !== was) ctx.publish()
      return ok(jobsView(pipe, read))
    }),

    route('GET', '/v1/pipelines/{pipelineKey}/jobs/{jobId}/log', RouteScope.Read, async req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      const { jobs } = await fromForge(() => m.lastJobsOf(pipe))
      const job = jobs.find(j => j.id === req.params.jobId)
      if (!job) throw notFound(t('desktop.api.jobGone'))
      return ok(await fromForge(() => m.jobLog(pipe, job)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/jobs/{jobId}/retry', RouteScope.Approve, async req => {
      const { pipe, job, isLive } = await jobNow(req.params)
      return ctx.act(req, 'retry job', { id: job.id, pipeline: pipeKey(pipe) }, async () => actionBody(RETRIES.has(canOf(pipe.forge, job, isLive)) ? await retryJob(retrying, pipe, job) : moved(job.name)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/jobs/{jobId}/cancel', RouteScope.Approve, async req => {
      const { pipe, job, isLive } = await jobNow(req.params)
      return ctx.act(req, 'cancel job', { id: job.id, pipeline: pipeKey(pipe) }, async () => actionBody(canOf(pipe.forge, job, isLive) === JobCan.Cancel ? await m.cancelJob(pipe, job) : moved(job.name)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/retry', RouteScope.Approve, async req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      const { jobs, isLive } = await fromForge(() => m.jobsOf(pipe))
      return ctx.act(req, 'retry pipeline', { id: pipeKey(pipe) }, async () => actionBody(canRetryAll(pipe.forge, jobs, isLive) ? await m.retryAll(pipe) : moved(pipe.prRef || pipe.ref)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/cancel', RouteScope.Approve, async req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      return ctx.act(req, 'cancel pipeline', { id: pipeKey(pipe) }, async () => actionBody(await m.cancelJob(pipe)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/gates/{gateKey}/run', RouteScope.Approve, async req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      const gate = gateOf(pipe, req.params.gateKey)
      return ctx.act(req, 'run gate', { id: gateKey(pipe, gate) }, async () => actionBody(await m.runGate(pipe, gate)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/gates/{gateKey}/skip', RouteScope.Act, req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      m.skipGate(pipe, gateOf(pipe, req.params.gateKey))
      return none()
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/dismiss', RouteScope.Act, req => {
      m.dismiss(pipeKey(pipeOf(m, req.params.pipelineKey)), true)
      return none()
    }),

    route('DELETE', '/v1/pipelines/{pipelineKey}/dismiss', RouteScope.Act, req => {
      m.dismiss(req.params.pipelineKey, false)
      return none()
    }),
  ]
  return { routes, resources }
}
