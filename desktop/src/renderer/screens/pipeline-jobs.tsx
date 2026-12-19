import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ForgeId, D, act, ago, call, enc, messageOf, opened, useApi, useOnce } from '../api.ts'
import { stageOf } from '../stage-look.ts'
import type { Pipeline } from './monitors.tsx'
import { ACTIONS, type Job, JobCan, type JobList, JobState, firstOf, groupsOf, idOf, isInList, mustAsk, noLogText, numberOf, refOf, repoOf, timeOf, wordOf } from './pipeline-jobs-model.ts'

const LIVE_MS = 5000
const STILL_MS = 30_000
const SOON_MS = 30_000

type Log = { lines: { text: string; isBad?: boolean }[]; isCut: boolean }
type Shown = { of: string; log: Log | null; error: string }

const openUrl = (url: string) => void D().open.url(url).then(opened)
const at = (p: Pipeline) => `/v1/pipelines/${enc(p.key)}`

function useBeat(ms: number, beat: () => void): void {
  const latest = useRef(beat)
  latest.current = beat
  useEffect(() => {
    const id = setInterval(() => document.hidden || latest.current(), ms)
    return () => clearInterval(id)
  }, [ms])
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
    void call<Log>('GET', `${at(p)}/jobs/${enc(job.id)}/log`)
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
    if (bad) bad.scrollIntoView({ block: 'center' })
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
              <span aria-hidden="true" style={{ color }}>
                {g}
              </span>
              <span>{s.name}</span>
            </div>
          )
        })}
      {!count && <p class="sub">{error ? `Couldn’t read the log: ${error}` : log ? noLogText(job, p.forge) : 'Reading the log…'}</p>}
    </div>
  )
}

type Acting = { busy: boolean; asking: string; start: (j: Job) => void; sure: (j: Job) => void; stop: () => void }

const Sure = ({ job, acting }: { job: Job; acting: Acting }) => (
  <>
    <span class="ellipsis">Run on production?</span>
    <button type="button" class="b b-line" onClick={acting.stop}>
      No
    </button>
    <button type="button" class="b b-peach" disabled={acting.busy} onClick={() => acting.sure(job)}>
      Run it
    </button>
  </>
)

function JobRow({ job, isOn, pick, acting, now }: { job: Job; isOn: boolean; pick: () => void; acting: Acting; now: number }) {
  const [g, color] = stageOf(job.scheduled ? 'scheduled' : job.state)
  const action = job.can ? ACTIONS[job.can] : null
  const hasButton = isInList(job) && acting.asking !== job.id
  return (
    <div class={`pj-job${isOn ? ' on' : ''}`} data-job={job.name}>
      <button type="button" class="link pj-hit" aria-pressed={isOn} aria-label={`${job.name}, ${wordOf(job)}`} onClick={pick}>
        <span aria-hidden="true" class="pj-glyph" style={{ color }}>
          {g}
        </span>
        <span class="ellipsis" title={job.name} style={job.state === JobState.Waiting || job.state === JobState.Skipped ? { color: 'var(--subtext0)' } : undefined}>
          {job.name}
        </span>
        {!hasButton && <span class="mono sub">{timeOf(job, now)}</span>}
      </button>
      {hasButton && (
        <button type="button" class={`b pj-small ${action?.isHot ? 'b-peach' : 'b-line'}`} disabled={acting.busy} aria-label={job.scheduled ? `Don’t retry ${job.name}` : `${action?.full} ${job.name}`} onClick={() => acting.start(job)}>
          {job.scheduled ? 'Undo' : action?.short}
        </button>
      )}
    </div>
  )
}

function JobPane({ p, job, acting, now }: { p: Pipeline; job: Job; acting: Acting; now: number }) {
  const [g, color] = stageOf(job.scheduled ? 'scheduled' : job.state)
  const action = job.can ? ACTIONS[job.can] : null
  const facts = [
    ['Stage', job.stage],
    ['Environment', job.env],
    ['Optional', job.isOptional ? 'doesn’t block the pipeline' : ''],
    ['Started', job.startedAt ? `${ago(job.startedAt)} ago` : ''],
  ].filter(([, v]) => v)
  return (
    <section aria-label={job.name} class="pj-pane">
      <header>
        <span aria-hidden="true" class="pj-glyph" style={{ color }}>
          {g}
        </span>
        <h3 class="ellipsis" title={job.name}>
          {job.name}
        </h3>
        <span class="pj-word" style={{ color }}>
          {wordOf(job)}
        </span>
        <span class="mono sub">{timeOf(job, now)}</span>
        <span class="grow" />
        {acting.asking === job.id ? (
          <Sure job={job} acting={acting} />
        ) : (
          (action || job.scheduled) && (
            <button type="button" class={`b ${action?.isHot ? 'b-peach' : 'b-line'}`} disabled={acting.busy} onClick={() => acting.start(job)}>
              {job.scheduled ? 'Don’t retry' : action?.isHot ? `${action.full} ${job.name}` : action?.full}
            </button>
          )
        )}
        {job.url && (
          <button type="button" class="b b-line" onClick={() => openUrl(job.url)}>
            Job ↗
          </button>
        )}
      </header>
      {facts.length > 0 && (
        <div class="pj-facts">
          {facts.map(([k, v]) => (
            <span key={k}>
              <span class="sub">{k}</span> {v}
            </span>
          ))}
        </div>
      )}
      <LogPane key={`${p.key} ${job.id}`} p={p} job={job} />
    </section>
  )
}

const pipeWord = (p: Pipeline): string => {
  const gate = p.gates.find(g => !g.isSkipped)
  return p.failed ? `${p.failed} failed` : gate ? `${gate.name} waits for you` : p.state
}

export const PipeState = ({ p }: { p: Pipeline }) => {
  const [g, color] = stageOf(p.state)
  return (
    <span class="ellipsis" style={{ color }}>
      <span aria-hidden="true">{g}</span> {pipeWord(p)}
    </span>
  )
}

export function PipelineJobs({ p, ask, end }: { p: Pipeline; ask?: { gate: string }; end?: ComponentChildren }) {
  const { data, error, reload } = useApi<JobList>(`${at(p)}/jobs`)
  const [picked, setPicked] = useState('')
  const [asking, setAsking] = useState('')
  const [soonUntil, setSoon] = useState(0)
  const [busy, once] = useOnce()
  const [now, setNow] = useState(Date.now())
  const isSoon = now < soonUntil
  useBeat(data?.isLive || isSoon ? LIVE_MS : STILL_MS, reload)
  useBeat(1000, () => (isSoon || data?.jobs.some(j => j.state === JobState.Running)) && setNow(Date.now()))
  const jobs = data?.jobs ?? []
  const asked = ask ? jobs.find(j => j.gateKey === ask.gate) : undefined
  const askedId = asked?.id ?? ''
  useEffect(() => {
    if (!asked) return
    setPicked(idOf(asked))
    setAsking(asked.id)
  }, [askedId, ask])
  const first = firstOf(jobs)
  const firstId = first ? idOf(first) : ''
  useEffect(() => {
    if (!picked && firstId) setPicked(firstId)
  }, [firstId])
  const job = jobs.find(j => idOf(j) === picked) ?? first

  const send = async (path: string, method = 'POST') => {
    await once(() => act(method, path))
    setNow(Date.now())
    setSoon(Date.now() + SOON_MS)
    reload()
  }
  const sure = (j: Job) => {
    setAsking('')
    setPicked(idOf(j))
    if (j.scheduled) return void send(`/v1/proposals/${enc(j.scheduled)}/reject`)
    if (j.can === JobCan.Run) return void send(`${at(p)}/gates/${enc(j.gateKey)}/run`)
    void send(`${at(p)}/jobs/${enc(j.id)}/${j.can === JobCan.Cancel ? 'cancel' : 'retry'}`)
  }
  const acting: Acting = {
    busy,
    asking,
    stop: () => setAsking(''),
    sure,
    start: j => {
      if (!mustAsk(j) || j.scheduled) return sure(j)
      setPicked(idOf(j))
      setAsking(j.id)
    },
  }
  const passed = jobs.filter(j => j.state === JobState.Success).length
  const facts = [numberOf(p), p.sha?.slice(0, 7), p.trigger, p.at ? `${ago(p.at)} ago` : '', jobs.length ? `${passed} of ${jobs.length} jobs passed` : ''].filter(Boolean)
  return (
    <section class="pj" aria-label={`Jobs of ${repoOf(p)} ${refOf(p)}`} data-pipeline-jobs={p.key}>
      <header class="pj-head">
        <h2 class="ellipsis" title={`${p.project} ${p.ref}`}>
          {repoOf(p)} {refOf(p)}
        </h2>
        <PipeState p={p} />
        <span class="grow" />
        {data?.canRetryAll && (
          <button type="button" class="b b-line" disabled={busy} onClick={() => void send(`${at(p)}/retry`)}>
            Retry failed
          </button>
        )}
        {data?.canCancel && (
          <button type="button" class="b b-line" disabled={busy} onClick={() => void send(`${at(p)}/cancel`)}>
            {p.forge === ForgeId.Gl ? 'Cancel pipeline' : 'Cancel run'}
          </button>
        )}
        <button type="button" class="b b-line" onClick={() => openUrl(p.url)}>
          {p.forge === ForgeId.Gl ? 'GitLab' : 'GitHub'} ↗
        </button>
        {end}
      </header>
      <div class="pj-about mono sub">
        {facts.map(f => (
          <span key={f} class="ellipsis">
            {f}
          </span>
        ))}
      </div>
      {job ? (
        <div class="pj-body">
          <div class="pj-list">
            {groupsOf(jobs).map(g => (
              <section key={g.name} aria-label={g.name}>
                <h3>
                  <span class="ellipsis">{g.name}</span>
                  <span>
                    {g.passed}/{g.jobs.length}
                  </span>
                </h3>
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
      ) : (
        <p class="pj-none sub">{error ? `Couldn’t read the jobs: ${error}` : data ? 'This pipeline has no jobs.' : 'Reading the jobs…'}</p>
      )}
    </section>
  )
}
