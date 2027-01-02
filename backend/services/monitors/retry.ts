import { rec } from '../../core/json.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { type Result, bad, ok } from '../../core/result.ts'
import type { PipeJob } from '../../clients/forge/pipe-jobs.ts'
import type { Pipe } from '../../clients/forge/pipelines.ts'
import { type Engine, JobKind } from '../approvals/public.ts'

const log = logger('monitors')
const YOU = { session: '', pane: '', tmux: '' }

export type Retrying = Pick<Engine, 'propose' | 'dismiss'>

export async function retryJob(engine: Retrying, pipe: Pipe, job: PipeJob): Promise<Result> {
  const failed = (err: string): Result => bad(t('monitors.pipes.notes.notDone', { what: t('monitors.pipes.notes.retry', { what: job.name }), err }))
  try {
    const { p, started } = await engine.propose({ kind: JobKind.Retry, pipelineUrl: pipe.url, job: { id: job.id, name: job.name, stage: job.stage } }, YOU, true)
    const r = await started
    const isLater = r?.status === 'scheduled'
    log.info('job retried', { id: job.id, pipeline: pipe.id, project: pipe.project, ok: r?.ok === true, later: isLater })
    if (isLater) return ok(t('monitors.pipes.notes.retryLater', { what: job.name }))
    await engine.dismiss(p.id)
    if (r && rec(p.result).isForUser === true) return bad(r.message)
    return r?.ok ? ok(t('monitors.pipes.notes.retried', { what: job.name })) : failed(r?.message ?? '')
  } catch (err) {
    log.error('job not retried', { id: job.id, pipeline: pipe.id, project: pipe.project, err: errorMessage(err) })
    return failed(errorMessage(err))
  }
}
