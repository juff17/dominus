import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ForgeId, D, messageOf, opened, useOnce } from '../api.ts'
import { send, useGot } from '../endpoints.ts'
import { useAdjust, useSync } from '../effects.ts'
import { everySeen } from '../sight.ts'
import { ReadError } from '../readerror.tsx'
import { Tone } from '../states.ts'
import { stageOf } from '../stage-look.ts'
import { Ages, Ink, RowBox, StateWords } from '../parts.tsx'
import { Glyph, ICON, Icon } from '../icons.tsx'
import type { JobLog, Pipeline } from '../../../../backend/services/monitors/api.ts'
import { ACTIONS, type Ask, type Job, JobCan, JobState, firstOf, groupsOf, idOf, isInList, mustAsk, noLogText, questionOf, refOf, repoOf, timeOf, wordOf } from './pipeline-jobs-model.ts'
import type { PipeCall } from './pipe-act-model.ts'
import { AskProduction, pipeCall } from './pipe-status.tsx'
import { Button } from '../button.tsx'

const LIVE_MS = 5000
const STILL_MS = 30_000
const SOON_MS = 30_000

type Shown = { of: string; log: JobLog | null; error: string }

const openUrl = (url: string) => void D().open.url(url).then(opened)

function useBeat(ms: number, beat: () => void): void {
  const latest = useRef(beat)
  latest.current = beat
  useSync(() => everySeen(() => latest.current(), ms), [ms])
}

function useLog(p: Pipeline, job: Job | undefined): Shown {
  const [shown, setShown] = useState<Shown>({ of: '', log: null, error: '' })
  const [n, setN] = useState(0)
  const of = job ? `${p.key} ${job.id}` : ''
  const isRunning = job?.state === JobState.Running
  useBeat(LIVE_MS, () => isRunning && p.forge === ForgeId.Gl && setN(x => x + 1))
  useEffect(() => {
    if (!job) return
    let gone = false
    void send('GET /v1/pipelines/{pipelineKey}/jobs/{jobId}/log', { pipelineKey: p.key, jobId: job.id })
      .then(r => ({ log: r.status === 200 ? r.body : null, error: r.status === 200 ? '' : messageOf(r).message }))
      .catch((err: unknown) => ({ log: null, error: err instanceof Error ? err.message : String(err) }))
      .then(next => gone || setShown(was => ({ of, log: next.log ?? (was.of === of ? was.log : null), error: next.error })))
    return () => {
      gone = true
    }
  }, [of, job?.state, n])
  return shown.of === of ? shown : { of, log: null, error: '' }
}

function LogPane({ p, job }: { p: Pipeline; job: Job }) {
  const { of, log, error } = useLog(p, job)
  const box = useRef<HTMLDivElement>(null)
  const isAtEnd = useRef(true)
  const count = log?.lines.length ?? 0
  useLayoutEffect(() => {
    const el = box.current
    if (!el || !count) return
    const bad = job.state === JobState.Failed ? [...el.querySelectorAll('.pj-bad')].at(-1) : null
    if (bad) el.scrollTop += bad.getBoundingClientRect().top - el.getBoundingClientRect().top - (el.clientHeight - bad.clientHeight) / 2
    else el.scrollTop = el.scrollHeight
    isAtEnd.current = !bad
  }, [of, count > 0])
  useLayoutEffect(() => {
    const el = box.current
    if (el && isAtEnd.current) el.scrollTop = el.scrollHeight
  }, [count])
  const isGithubRunning = p.forge === ForgeId.Gh && job.state === JobState.Running
  return (
    <div
      ref={box}
      class="pj-log"
      role="log"
      aria-label="Log"
      onScroll={e => {
        const el = e.currentTarget
        isAtEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      }}
    >
      {log?.isCut && <p class="sub">Only the last {count} lines. Open the job for the rest.</p>}
      {log?.lines.map((l, i) => (
        <div key={i} class={`pj-line${l.isBad ? ' pj-bad' : ''}`}>
          <span aria-hidden="true">{i + 1}</span>
          <span>{l.text}</span>
        </div>
      ))}
      {isGithubRunning &&
        job.steps.map((s, i) => {
          const [g, color] = stageOf(s.state)
          return (
            <div key={i} class="pj-line">
              <Ink aria-hidden="true" color={color}>
                <Glyph mark={g} />
              </Ink>
              <span>{s.name}</span>
            </div>
          )
        })}
      {!count && error && <ReadError isBare what="the log" read="the pipelines" why={error} />}
      {!count && !error && <p class="sub">{log ? noLogText(job, p.forge) : 'Reading the log…'}</p>}
    </div>
  )
}

type Acting = { busy: boolean; asking: string; start: (j: Job) => void; sure: (j: Job) => void; stop: () => void }

function JobRow({ job, isOn, pick, acting, now }: { job: Job; isOn: boolean; pick: () => void; acting: Acting; now: number }) {
  const [g, color] = stageOf(job.scheduled ? 'scheduled' : job.state)
  const action = job.can ? ACTIONS[job.can] : null
  const hasButton = isInList(job)
  return (
    <RowBox isLine class="pj-job" isOn={isOn} data-job={job.name}>
      <button type="button" class="link pj-hit" aria-pressed={isOn} aria-label={`${job.name}, ${wordOf(job)}`} onClick={pick}>
        <Ink aria-hidden="true" class="pj-glyph" color={color}>
          <Glyph mark={g} />
        </Ink>
        <Ink class="ellipsis" title={job.name} tone={job.state === JobState.Waiting || job.state === JobState.Skipped ? Tone.Quiet : undefined}>
          {job.name}
        </Ink>
        {!hasButton && <span class="mono sub">{timeOf(job, now) || wordOf(job)}</span>}
      </button>
      {hasButton && (
        <Button kind={action?.isHot ? 'run' : undefined} size="small" disabled={acting.busy} aria-label={job.scheduled ? `Undo the retry of ${job.name}` : `${action?.full} ${job.name}`} onClick={() => acting.start(job)}>
          {job.scheduled ? 'Undo' : action?.short}
        </Button>
      )}
    </RowBox>
  )
}

function JobPane({ p, job, acting, now }: { p: Pipeline; job: Job; acting: Acting; now: number }) {
  const [g, color] = stageOf(job.scheduled ? 'scheduled' : job.state)
  const action = job.can ? ACTIONS[job.can] : null
  const facts: readonly (readonly [string, ComponentChildren])[] = [
    ['Stage', job.stage],
    ['Environment', job.env],
    ['Optional', job.isOptional ? 'doesn’t block the pipeline' : ''],
    ['Started', job.startedAt ? <Ages say={ago => `${ago(job.startedAt)} ago`} /> : ''],
  ]
  return (
    <section aria-label={job.name} class="pj-pane">
      <header>
        <Ink aria-hidden="true" class="pj-glyph" color={color}>
          <Glyph mark={g} />
        </Ink>
        <h3 class="sect ellipsis" title={job.name}>
          {job.name}
        </h3>
        <Ink class="pj-word" color={color}>
          <StateWords class="flows" mark={g}>{wordOf(job)}</StateWords>
        </Ink>
        <span class="mono sub">{timeOf(job, now)}</span>
        <span class="grow" />
        {job.url && (
          <Button onClick={() => openUrl(job.url)}>
            Job
            <Icon d={ICON.external} size={12} width={2.2} />
          </Button>
        )}
        {acting.asking && acting.asking === questionOf(job) ? (
          <AskProduction busy={acting.busy} no={acting.stop} yes={() => acting.sure(job)} />
        ) : (
          (action || job.scheduled) && (
            <Button kind={action?.isHot ? 'run' : undefined} disabled={acting.busy} onClick={() => acting.start(job)}>
              {job.scheduled ? 'Undo' : action?.isHot ? `${action.full} ${job.name}` : action?.full}
            </Button>
          )
        )}
      </header>
      {facts.some(([, v]) => v) && (
        <div class="pj-facts">
          {facts.map(
            ([k, v]) =>
              v && (
                <span key={k}>
                  <span class="sub">{k}</span> {v}
                </span>
              ),
          )}
        </div>
      )}
      <LogPane key={`${p.key} ${job.id}`} p={p} job={job} />
    </section>
  )
}

export function PipelineJobs({ p, ask, acted = 0 }: { p: Pipeline; ask?: Ask; acted?: number }) {
  const { data, error, reload } = useGot('GET /v1/pipelines/{pipelineKey}/jobs', { pipelineKey: p.key })
  const [picked, setPicked] = useState('')
  const [asking, setAsking] = useState('')
  const [soonUntil, setSoon] = useState(0)
  const [busy, once] = useOnce()
  const [now, setNow] = useState(Date.now())
  const isSoon = now < soonUntil
  useBeat(data?.isLive || isSoon ? LIVE_MS : STILL_MS, reload)
  useBeat(1000, () => (isSoon || data?.jobs.some(j => j.state === JobState.Running)) && setNow(Date.now()))
  const jobs = data?.jobs ?? []
  const asked = ask ? jobs.find(j => (ask.gate ? j.gateKey === ask.gate : j.id === ask.job)) : undefined
  const askedId = asked?.id ?? ''
  useAdjust(() => {
    if (!asked) return
    setPicked(idOf(asked))
    setAsking(questionOf(asked))
  }, [askedId, ask])
  const first = firstOf(jobs)
  const firstId = first ? idOf(first) : ''
  useAdjust(() => {
    if (firstId) setPicked(was => was || firstId)
  }, [firstId])
  const job = jobs.find(j => idOf(j) === picked) ?? first

  const soon = () => {
    setNow(Date.now())
    setSoon(Date.now() + SOON_MS)
    reload()
  }
  useAdjust(() => {
    if (acted) soon()
  }, [acted], { isAtStart: true })
  const run = async (c: PipeCall) => {
    await once(() => pipeCall(c))
    soon()
  }
  const sure = (j: Job) => {
    setAsking('')
    setPicked(idOf(j))
    if (j.scheduled) return void run({ proposalId: j.scheduled })
    if (j.can === JobCan.Run) return void run({ pipelineKey: p.key, body: { action: 'run', gateKey: j.gateKey } })
    void run({ pipelineKey: p.key, body: { action: j.can === JobCan.Cancel ? 'cancel' : 'retry', jobId: j.id } })
  }
  const acting: Acting = {
    busy,
    asking,
    stop: () => setAsking(''),
    sure,
    start: j => {
      if (!mustAsk(j) || j.scheduled) return sure(j)
      setPicked(idOf(j))
      setAsking(questionOf(j))
    },
  }
  const groups = groupsOf(jobs)
  return (
    <section class="pj" aria-label={`Jobs of ${repoOf(p)} ${refOf(p)}`} data-pipeline-jobs={p.key}>
      {job ? (
        <div class="pj-body">
          <div class="pj-list">
            {groups.map(g => (
              <section key={g.name} aria-label={g.name}>
                {(groups.length > 1 || g.jobs[0].stage) && (
                  <h3 class="side-label">
                    <span class="ellipsis">{g.name}</span>
                    <span>
                      {g.passed}/{g.jobs.length}
                    </span>
                  </h3>
                )}
                {g.jobs.map(j => (
                  <JobRow
                    key={j.id}
                    job={j}
                    isOn={j === job}
                    pick={() => {
                      setPicked(idOf(j))
                      setAsking('')
                    }}
                    acting={acting}
                    now={now}
                  />
                ))}
              </section>
            ))}
          </div>
          <JobPane p={p} job={job} acting={acting} now={now} />
        </div>
      ) : error ? (
        <ReadError what="the jobs" read="the pipelines" why={error} />
      ) : (
        <p class="pj-none sub">{data ? 'This pipeline has no jobs.' : 'Reading the jobs…'}</p>
      )}
    </section>
  )
}
