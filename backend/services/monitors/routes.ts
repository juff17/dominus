import { SESSION_WATCH } from '../../agents/coders/coder.ts'
import { monitorsOf } from '../../agents/board.ts'
import { markStopped } from '../../agents/client.ts'
import type * as z from 'zod'
import type { Image } from '../../core/images.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { processes } from '../../core/procfs.ts'
import { stateVersion } from '../../core/state-file.ts'
import { handoffsFile, readHandoffs } from './handoff.ts'
import { attachedFile, disarm, isArming } from './attach.ts'
import { t } from '../../core/text.ts'
import type { AttachOptions } from './attach.ts'
import type { Monitors } from './model.ts'
import { attachDefaults, effortChoices } from './options.ts'

import { type Gate, type Pipe, gateKey, parsePipeTarget, pipeKey } from '../../clients/forge/pipelines.ts'
import { monitorUrl } from './rows.ts'
import { stopMonitor, stopMonitorCheck } from './stop.ts'
import { JobCan, type PipeJob, RETRIES, canOf, canRetryAll, isMissing } from '../../clients/forge/pipe-jobs.ts'
import { type Retrying, retryJob } from './retry.ts'
import { type Result, warn } from '../../core/result.ts'
import { load as settings } from '../../settings/settings.ts'
import { type Context, actionBody } from '../../server/context.ts'
import { Problem, conflict, invalid, none, notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { MONITOR_API, type PrMonitorRequest } from './api.ts'
import type { Agent } from '../../agents/classify.ts'
import { isHeadPipe } from '../../clients/forge/head-pipe.ts'
import { sameUrl } from '../../core/pr-label.ts'
import { type Part, resource } from '../../server/module.ts'
import { jobsView, pipesView, prsView, runningView, watchedPrs } from './view.ts'

const serve = serving(MONITOR_API)

type Waits = { isWaiting: boolean }
type Asked = Pick<z.output<typeof PrMonitorRequest>, 'watch' | 'until' | 'model' | 'effort' | 'brief'>

function attachOptions({ watch = {}, until, model, effort, brief = '' }: Asked): AttachOptions {
  const d = attachDefaults(settings())
  if (effort && !effortChoices().includes(effort)) throw invalid('effort', `effort must be one of ${effortChoices().join(', ')}`)
  return { watch: { ...d.watch, ...watch }, until: until ?? d.until, model: model || d.model, effort: effort || d.effort, brief }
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

function checkHead(m: Monitors, pipe: Pipe, prUrl: string | undefined): void {
  if (prUrl === undefined) return
  const pr = m.data.hosts.flatMap(h => h.prs).find(p => sameUrl(p.url) === sameUrl(prUrl))
  if (!pr || !isHeadPipe({ sha: pr.sha, pipeline: pr.headPipeline }, pipe)) throw conflict('outdated', t('desktop.api.pipelineOutdated'))
}

const moved = (job: string): Result => warn(t('desktop.api.jobMoved', { job }))

function gateOf(pipe: Pipe, key: string): Gate {
  const gate = pipe.gates.find(g => gateKey(pipe, g) === key)
  if (!gate) throw notFound(t('desktop.api.gateGone'))
  return gate
}

export function monitorRoutes(ctx: Context, m: Monitors, { retrying, closeSession }: { retrying: Retrying; closeSession: (a: Agent) => Promise<Result> }): Part {
  const log = logger('monitors')
  const resources = [
    resource('monitors', () => [runningView(m), stateVersion(attachedFile()), m.data.hosts.map(h => [h.at, h.ok])]),
    resource('prs', () => [m.data.refreshing, m.data.hosts.map(h => [h.at, h.ok]), [...m.data.checkouts], [...m.data.autoWaits], [...watchedPrs(m)], [...m.reviewStates()]]),
    resource('pipelines', () => {
      const p = m.data.pipes
      return [p.refreshing, p.rev, m.arePipesBehind(), p.hosts.map(h => [h.at, h.ok]), p.skipped, [...p.dismissed], Math.floor(Date.now() / 60_000)]
    }),
  ]
  const jobNow = async (pipe: Pipe, jobId: string): Promise<{ job: PipeJob; isLive: boolean }> => {
    const { jobs, isLive } = await fromForge(() => m.jobsOf(pipe))
    const job = jobs.find(j => j.id === jobId)
    if (!job) throw notFound(t('desktop.api.jobGone'))
    return { job, isLive }
  }
  const startPrs = (asked: Asked & { prUrls: readonly string[]; images?: Image[] }, waits: Waits) => {
    const options = attachOptions(asked)
    const all = m.data.hosts.flatMap(h => h.prs)
    const found = asked.prUrls.map(u => {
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
    return ctx.act(waits, 'start pr monitors', { n: prs.length }, async () => actionBody(await m.startPrs(prs, options, asked.images ?? [])))
  }
  const watchPipeline = (given: string, waits: Waits) => {
    const target = given.trim()
    if (/[\x00-\x1f\x7f]/.test(target) || !parsePipeTarget(target)) throw invalid('target', t('monitors.pipes.notes.notATarget'))
    return ctx.act(waits, 'watch pipeline', { target }, async () => actionBody(await m.watchPipe(target)))
  }
  const retry = async (pipe: Pipe, jobId: string | undefined, prUrl: string | undefined, waits: Waits) => {
    const pipeline = pipeKey(pipe)
    if (jobId !== undefined) {
      const { job, isLive } = await jobNow(pipe, jobId)
      checkHead(m, pipe, prUrl)
      return ctx.act(waits, 'retry job', { id: job.id, pipeline }, async () => actionBody(RETRIES.has(canOf(pipe.forge, job, isLive)) ? await retryJob(retrying, pipe, job) : moved(job.name)))
    }
    const { jobs, isLive } = await fromForge(() => m.jobsOf(pipe))
    checkHead(m, pipe, prUrl)
    return ctx.act(waits, 'retry pipeline', { id: pipeline }, async () => actionBody(canRetryAll(pipe.forge, jobs, isLive) ? await m.retryAll(pipe) : moved(pipe.prRef || pipe.ref)))
  }
  const cancel = async (pipe: Pipe, jobId: string | undefined, waits: Waits) => {
    const pipeline = pipeKey(pipe)
    if (jobId === undefined) return ctx.act(waits, 'cancel pipeline', { id: pipeline }, async () => actionBody(await m.cancelJob(pipe)))
    const { job, isLive } = await jobNow(pipe, jobId)
    return ctx.act(waits, 'cancel job', { id: job.id, pipeline }, async () => actionBody(canOf(pipe.forge, job, isLive) === JobCan.Cancel ? await m.cancelJob(pipe, job) : moved(job.name)))
  }
  const run = (pipe: Pipe, key: string, waits: Waits) => {
    const gate = gateOf(pipe, key)
    return ctx.act(waits, 'run gate', { id: gateKey(pipe, gate) }, async () => actionBody(await m.runGate(pipe, gate)))
  }
  const routes = [
    serve('GET /v1/monitors', ({ answer }) => answer(200, runningView(m))),

    serve('POST /v1/monitors', ({ body: { target, prUrls, ...asked }, isWaiting }) => {
      if (target !== undefined && prUrls) throw invalid('target', 'Give prUrls or target, not both')
      if (target !== undefined) return watchPipeline(target, { isWaiting })
      if (!prUrls) throw invalid('prUrls', 'prUrls must name at least one PR')
      return startPrs({ ...asked, prUrls }, { isWaiting })
    }),

    serve('POST /v1/monitors/{monitorKey}/stop', async ({ params: { monitorKey: key }, answer }) => {
      const found = monitorsOf(ctx.agents()).find(x => x.key === key)
      if (!found) throw notFound(t('desktop.api.monitorGone'))
      const c = stopMonitorCheck(found)
      if (c.refuse !== undefined) return answer(200, { isOk: false, tone: 'info', message: c.refuse })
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
      return answer(200, actionBody(r))
    }),

    serve('GET /v1/watched/handoffs', ({ query: { url }, answer }) => answer(200, { handoffs: readHandoffs(url, handoffsFile(), log) })),

    serve('GET /v1/prs', ({ answer }) => answer(200, prsView(m))),

    serve('POST /v1/prs/refresh', ({ isWaiting }) =>
      ctx.act({ isWaiting }, 'refresh prs', {}, async () => {
        await m.refresh()
        const bad = m.data.hosts.filter(h => !h.ok).length
        return { isOk: bad === 0, message: t('desktop.api.refreshed', { n: m.data.hosts.length, bad }) }
      }),
    ),

    serve('GET /v1/pipelines', ({ answer }) => {
      if (m.arePipesBehind()) void m.refreshPipes().catch(err => log.warn('pipelines not refreshed', { err: errorMessage(err) }))
      return answer(200, pipesView(m))
    }),

    serve('GET /v1/pipelines/{pipelineKey}/jobs', async ({ params, answer }) => {
      const pipe = pipeOf(m, params.pipelineKey)
      const was = m.data.pipes.rev
      const read = await fromForge(() => m.jobsOf(pipe))
      if (m.data.pipes.rev !== was) ctx.publish()
      return answer(200, jobsView(pipe, read))
    }),

    serve('GET /v1/pipelines/{pipelineKey}/jobs/{jobId}/log', async ({ params, answer }) => {
      const pipe = pipeOf(m, params.pipelineKey)
      const { jobs } = await fromForge(() => m.lastJobsOf(pipe))
      const job = jobs.find(j => j.id === params.jobId)
      if (!job) throw notFound(t('desktop.api.jobGone'))
      return answer(200, await fromForge(() => m.jobLog(pipe, job)))
    }),

    serve('POST /v1/pipelines/{pipelineKey}/actions', ({ params, body, isWaiting }) => {
      const pipe = pipeOf(m, params.pipelineKey)
      checkHead(m, pipe, body.prUrl)
      if (body.action === 'run') return run(pipe, body.gateKey, { isWaiting })
      return body.action === 'retry' ? retry(pipe, body.jobId, body.prUrl, { isWaiting }) : cancel(pipe, body.jobId, { isWaiting })
    }),

    serve('PUT /v1/pipelines/{pipelineKey}/marks', ({ params: { pipelineKey }, body: { isDismissed } }) => {
      m.dismiss(isDismissed ? pipeKey(pipeOf(m, pipelineKey)) : pipelineKey, isDismissed)
      return none()
    }),
  ]
  return { routes, resources }
}
