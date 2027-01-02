import { rec, str } from '../../core/json.ts'
import { prLabel, prWord } from '../../core/pr-label.ts'
import { t } from '../../core/text.ts'
import { ApiError, ForgeKind, MERGE_REF, type Repo, api, pages } from '../../core/forge.ts'
import { type Caller, type Sender, call, forgeOf, headNow, prUrlOf, proj, send, sendingOnce, targetOf, testsHead, text } from './forge.ts'
import { headed, prFacts, subjectOf } from './headline.ts'
import { type Kind, OutdatedError, type PrInfo, type ProposeCx, ProposeError, type Ran, type RunCx, type Stored, type Who } from './types.ts'
import { built, mustAsk, ran, savedNotes, whereOf } from './babysit.ts'
import { JOB_KINDS, JobKind } from './babysit-kinds.ts'

const invalid = (message: string, field = ''): ProposeError => new ProposeError(422, 'invalid', message, field)

const NO_ACCESS = /^(?![\s\S]*rate limit)[\s\S]*(Resource not accessible by (personal access token|integration)|HTTP 403)/i


async function jobFacts(cx: Caller, target: PrInfo, jid: string, kind: JobKind): Promise<Record<string, unknown>> {
  const { repo: f, number } = forgeOf({ pr: target } as Stored)
  const pipeline = target.isPipeline ? number : 0
  const facts: Record<string, unknown> = {}
  if (f.kind === ForgeKind.Github) {
    if (jid.startsWith('run:')) {
      const r = rec(await api(call(cx), f, `repos/${f.project}/actions/runs/${jid.slice(4)}`))
      facts.sha = r.head_sha ?? ''
      facts.run_id = jid.slice(4)
      if (pipeline && Number(facts.run_id) !== pipeline) throw invalid(`${jid} isn’t run ${pipeline}`, 'job')
    } else {
      const j = rec(await api(call(cx), f, `repos/${f.project}/actions/jobs/${jid}`))
      if (j.name) facts.name = j.name
      facts.sha = j.head_sha ?? ''
      facts.run_id = j.run_id ?? ''
      if (pipeline && Number(facts.run_id) !== pipeline) throw invalid(`Job ${jid} isn’t one of run ${pipeline}’s`, 'job')
      if (pipeline && kind === JobKind.Retry) {
        const run = rec(await api(call(cx), f, `repos/${f.project}/actions/runs/${pipeline}`))
        const opened = Array.isArray(run.pull_requests) ? rec(run.pull_requests[0]).number : undefined
        if (String(run.event ?? '').startsWith('pull_request') && opened) facts.pr_number = opened
      }
      if (kind === JobKind.Deploy) {
        if (!facts.run_id) throw invalid(`Nothing you can approve is waiting on ${jid}: GitHub names no workflow run for it`, 'job')
        const pending = await api(call(cx), f, `repos/${f.project}/actions/runs/${text(facts.run_id)}/pending_deployments`)
        facts.environments = (Array.isArray(pending) ? pending : [])
          .filter(d => rec(d).current_user_can_approve)
          .map(d => {
            const env = rec(rec(d).environment)
            return { id: env.id, name: 'name' in env ? env.name : '' }
          })
        if (!(facts.environments as unknown[]).length) throw invalid(`Nothing you can approve is waiting on ${jid}`, 'job')
      }
    }
    const name = typeof facts.name === 'string' ? facts.name : ''
    facts.stage = name.includes(' / ') ? name.slice(0, name.indexOf(' / ')) : ''
  } else {
    const j = rec(await api(call(cx), f, `${proj(f)}/jobs/${jid}`))
    if (j.name) facts.name = j.name
    if (j.stage) facts.stage = j.stage
    if (pipeline && Number(rec(j.pipeline).id) !== pipeline) throw invalid(`Job ${jid} isn’t one of pipeline ${pipeline}’s`, 'job')
    facts.sha = rec(j.commit).id || rec(j.pipeline).sha || ''
    const ref = rec(j.pipeline).ref || j.ref || ''
    if (!pipeline && facts.sha && typeof ref === 'string' && MERGE_REF.test(ref)) {
      const head = await headNow(cx, f, number)
      if (await testsHead(cx, f, number, ref, String(facts.sha), head)) facts.sha = head
    }
  }
  return Object.fromEntries(Object.entries(facts).filter(([k, v]) => (v !== null && v !== undefined && v !== '') || k === 'stage'))
}

async function staleHead(cx: Caller, target: PrInfo, job: Record<string, unknown>): Promise<string> {
  const number = target.isPipeline ? job.pr_number : target.number
  if (!job.sha || !number) return ''
  const { repo: f } = forgeOf({ pr: target } as Stored)
  const head = await headNow(cx, f, text(number))
  const sha = text(job.sha)
  return head === sha ? '' : `${text(job.name)} is from ${sha.slice(0, 7)}, but the ${prWord(f.kind)} is at ${head.slice(0, 7)} now`
}

async function buildJob(req: Record<string, unknown>, who: Who, cx: ProposeCx) {
  const pr = targetOf(req)
  let kind = req.kind as JobKind
  if (!JOB_KINDS.includes(kind)) throw invalid('kind must be retry, manual or deploy', 'kind')
  if (kind === JobKind.Manual && pr.forge === 'github') kind = JobKind.Deploy
  const job = rec(req.job)
  const id = typeof job.id === 'number' ? String(job.id) : str(job.id)
  const name = str(job.name)
  if (!id || !name) throw invalid(`A ${kind} needs job.id and job.name`, 'job')
  if (!/^(\d+|run:\d+|status:.+)$/.test(id)) throw invalid(`job.id needs a job id (digits, or run:<digits>), not ${JSON.stringify(id)}`, 'job')
  if (id.startsWith('status:')) throw invalid(`${name} is an outside CI status; it can only be rerun from its own page`, 'job')
  if (id.startsWith('run:') && kind !== JobKind.Deploy) throw invalid('A run: id is a workflow waiting for approval: propose it as manual or deploy', 'job')
  const stored: Record<string, unknown> = { id, name, reason: str(req.reason), stage: str(job.stage), ...(await jobFacts(cx, pr, id, kind)) }
  if (kind === JobKind.Retry && pr.isPipeline) {
    const stale = await staleHead(cx, pr, stored)
    if (stale) throw invalid(`${stale}. Retry the newest head’s run instead`, 'job')
  }
  const action = { retry: 'Retry job', manual: 'Run job', deploy: 'Deploy' }[kind]
  const envs = (Array.isArray(stored.environments) ? stored.environments : []).map(e => text(rec(e).name)).join(', ')
  const url = pr.isPipeline ? '' : prUrlOf(req)
  const saved = url ? savedNotes(cx.env, url, who.session).branch : ''
  const { branch, ...title } = url && !saved ? await prFacts(cx, url) : { branch: saved ?? '' }
  const subject = subjectOf(branch, pr)
  return { kind, ...headed({ subject, action, detail: `${text(stored.name)}${envs ? ` (${envs})` : ''}` }), key: `${kind}:${id}`, pr: { ...pr, ...title }, job: stored, where: whereOf(pr) }
}

async function runJob(p: Stored, cx: Sender): Promise<Ran> {
  const { repo: f } = forgeOf(p)
  const job = rec(p.job)
  const kind = p.kind
  const jid = text(job.id)
  const name = text(job.name)
  const once = <T>(post: () => Promise<T>): Promise<T> => sendingOnce(p, post, err => t('approvals.unansweredJob', { err, job: name, ref: prLabel(text(p.pr.ref)) }))
  const stale = !p.pr.isPipeline || kind === 'retry' ? await staleHead(cx, p.pr, job) : ''
  if (stale) throw new OutdatedError(`${stale}; nothing was run`)
  if (f.kind === ForgeKind.Github) {
    if (jid.startsWith('status:')) throw new Error(`${name} is an outside CI status; it can only be rerun from its own page`)
    if (jid.startsWith('run:')) {
      if (kind !== 'deploy') throw new Error('A workflow approval is only run as a deployment')
      await once(() => send(cx, f, `repos/${f.project}/actions/runs/${jid.slice(4)}/approve`, 'POST'))
      return { message: `Approved workflow run ${name}` }
    }
    if (kind === 'retry') {
      const runId = text(job.run_id)
      const run = runId ? await runNow(cx, f, runId) : {}
      if (runId && !hasEnded(run)) return { message: `Runs when run ${runId} ends: GitHub retries a job only once its whole run has ended`, isLater: true }
      const current = Number(run.run_attempt) > 1 ? await inLatestAttempt(cx, f, runId, jid, name) : jid
      await once(() => send(cx, f, `repos/${f.project}/actions/jobs/${current}/rerun`, 'POST'))
      return { message: `Retried ${name}` }
    }
    const runId = text(job.run_id)
    const wanted = new Set((Array.isArray(job.environments) ? job.environments : []).map(e => rec(e).id))
    const pending = await api(call(cx), f, `repos/${f.project}/actions/runs/${runId}/pending_deployments`)
    const waiting = new Set((Array.isArray(pending) ? pending : []).filter(d => rec(d).current_user_can_approve).map(d => rec(rec(d).environment).id))
    if (!wanted.size || ![...wanted].every(id => waiting.has(id))) throw new Error(`What ${name} waited on changed since it was proposed; nothing was approved`)
    const envs = [...wanted].sort((a, b) => (a === b ? 0 : (a as number) < (b as number) ? -1 : 1))
    const path = `repos/${f.project}/actions/runs/${runId}/pending_deployments`
    const cmd = [f.cli, 'api', '--hostname', f.host, '-X', 'POST', path, '-f', 'state=approved', '-f', 'comment=Approved from pr-babysit']
    for (const e of envs) cmd.push('-F', `environment_ids[]=${text(e)}`)
    cx.clock.inTime('the approval')
    try {
      await once(() => call(cx)(cmd))
    } catch (e) {
      if (e instanceof ApiError && NO_ACCESS.test(e.message))
        throw new Error(
          `${f.cli}’s token may not approve deployments (${e.message}). Give it Deployments: Read and write (a fine-grained token) or repo (a classic one), or approve it on GitHub. Don’t propose it again`,
        )
      throw e
    }
    return { message: `Approved the deployment for ${name}` }
  }
  const action = kind === 'retry' ? 'retry' : 'play'
  await once(() => send(cx, f, `${proj(f)}/jobs/${jid}/${action}`, 'POST'))
  return { message: `${action === 'retry' ? 'Retried' : 'Started'} ${name}` }
}

const runNow = async (cx: Caller, f: Repo, runId: string): Promise<Record<string, unknown>> => rec(await api(call(cx), f, `repos/${f.project}/actions/runs/${runId}`))

const hasEnded = (run: Record<string, unknown>): boolean => run.status === 'completed'

async function inLatestAttempt(cx: Caller, f: Repo, runId: string, jid: string, name: string): Promise<string> {
  const jobs = (await pages(call(cx), f, `repos/${f.project}/actions/runs/${runId}/jobs?filter=latest`, 'jobs')).map(rec)
  if (jobs.some(j => text(j.id) === jid)) return jid
  const same = jobs.filter(j => j.name === name)
  if (same.length !== 1) throw new Error(`The latest attempt of run ${runId} has ${same.length ? `${same.length} jobs` : 'no job'} named ${name}; retry it from the run’s own page`)
  if (same[0].conclusion === 'success') throw new OutdatedError(`${name} passed in a newer attempt of run ${runId}; nothing was run`)
  return text(same[0].id)
}

async function jobDue(p: Stored, cx: RunCx): Promise<boolean> {
  const { repo: f } = forgeOf(p)
  const runId = text(rec(p.job).run_id)
  return f.kind !== ForgeKind.Github || p.kind !== 'retry' || !runId || hasEnded(await runNow(cx, f, runId))
}

export const job: Kind = { kinds: JOB_KINDS, isEditable: false, build: built(buildJob), mustAsk, run: ran(runJob), isDue: jobDue }
