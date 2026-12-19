import { useEffect, useRef, useState } from 'preact/hooks'
import { noTally } from '../../../../backend/services/monitors/tally.ts'
import { act, ago, enc, useApi, useOnce } from '../api.ts'
import { Empty, Search } from '../ui.tsx'
import { PipeWatch } from './monitor-attach.tsx'
import type { PipeList, Pipeline } from './monitors.tsx'
import { type Act, isLive } from './pipe-act-model.ts'
import { PipeAct, PipeText } from './pipe-status.tsx'
import type { Ask } from './pipeline-jobs-model.ts'
import { numberOf, refOf, repoOf } from './pipeline-jobs-model.ts'
import { PipelineJobs } from './pipeline-jobs.tsx'
import { OpenIcon, Wheel } from './wheel.tsx'

const SHOW_KEY = 'monitors.pipelines.show'
type ShowRow = { key?: string; value?: unknown; choices?: { value: string; label: string }[] }

const askOf = (a: Act): Ask | undefined => (a.kind === 'run' ? { gate: a.gate.key } : a.kind === 'retry' && a.jobs.length === 1 ? { job: a.jobs[0].job.id } : undefined)

function PipeCard({ p, title, isOpen, toggle, hide }: { p: Pipeline; title: string; isOpen: boolean; toggle: () => void; hide: () => void }) {
  const [ask, setAsk] = useState<Ask>()
  const [acted, setActed] = useState(0)
  const [busy, once] = useOnce()
  const tally = p.tally ?? noTally()
  const name = `${repoOf(p)} ${refOf(p)}`
  const after = () => setActed(n => n + 1)
  const askBeside = (a: Act): boolean => {
    const to = askOf(a)
    if (to) setAsk(to)
    return to !== undefined
  }
  const cancel = () => void once(() => act('POST', `/v1/pipelines/${enc(p.key)}/cancel`)).then(after)
  return (
    <article class="pipe-card" aria-label={name} data-pipeline={p.key}>
      <div class="pipe-head">
        <button type="button" class="link pipe-cover" aria-label={`Jobs of ${name}`} aria-expanded={isOpen} onClick={toggle} />
        <span class="sub" aria-hidden="true">
          {isOpen ? '▾' : '▸'}
        </span>
        <Wheel tally={tally} />
        <span class="pipe-name">
          <span class="pipe-title">
            <b class="ellipsis" title={`${p.project} ${p.ref}`}>
              {name}
            </b>
            <OpenIcon url={p.url} label={`Open the pipeline of ${name}`} />
          </span>
          <span class="sub ellipsis" title={title}>
            {title}
          </span>
        </span>
        <span class="pipe-said">
          <PipeText tally={tally} pipes={[p]} />
          <PipeAct tally={tally} pipes={[p]} ask={isOpen ? askBeside : undefined} after={after} />
          {isOpen && isLive(p) && (
            <button type="button" class="b b-line pipe-b" disabled={busy} onClick={cancel}>
              Cancel run
            </button>
          )}
        </span>
        <span class="mono sub ellipsis pipe-run">{[numberOf(p), p.sha?.slice(0, 8)].filter(Boolean).join('  ')}</span>
        <span class="sub pipe-age">{ago(p.at)}</span>
        <button type="button" class="b b-line pipe-b" title="Leave it out of this list" onClick={hide}>
          Hide
        </button>
      </div>
      {isOpen && <PipelineJobs p={p} ask={ask} acted={acted} />}
    </article>
  )
}

const textOf = (p: Pipeline): string => [p.project, p.ref, p.prRef ?? '', numberOf(p), ...p.stages.map(s => s.name), ...p.gates.map(g => `${g.name} ${g.env ?? ''}`)].join(' ').toLowerCase()

export function PipelinesTab({ data, sel, titleOf }: { data: PipeList | null; sel?: string; titleOf: (url: string) => string }) {
  const [q, setQ] = useState('')
  const settings = useApi<{ sections: { rows: ShowRow[] }[] }>('/v1/settings')
  const row = settings.data?.sections.flatMap(x => x.rows).find(r => r.key === SHOW_KEY)
  const kinds = row?.choices ?? []
  const [ticked, setTicked] = useState<string[] | null>(null)
  const saving = useRef(0)
  useEffect(() => {
    if (!saving.current) setTicked(null)
  }, [settings.data])
  const show = ticked ?? (Array.isArray(row?.value) ? row.value.map(String) : [])
  const tick = async (kind: string, on: boolean) => {
    const next = kinds.map(k => k.value).filter(k => (k === kind ? on : show.includes(k)))
    setTicked(next)
    saving.current += 1
    const saved = await act('PATCH', '/v1/settings', { [SHOW_KEY]: next })
    saving.current -= 1
    if (!saved.isOk && !saving.current) setTicked(null)
  }
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(sel ? [sel] : []))
  useEffect(() => {
    if (sel) setOpen(was => new Set([...was, sel]))
  }, [sel])
  const toggle = (key: string) =>
    setOpen(was => {
      const next = new Set(was)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const [hidden, setHidden] = useState<string[]>([])
  if (!data) return <Empty>Reading pipelines…</Empty>
  const hide = (key: string) => {
    setHidden(h => [...h, key])
    void act('POST', `/v1/pipelines/${enc(key)}/dismiss`)
  }
  const undo = () => {
    const key = hidden.at(-1)
    if (!key) return
    setHidden(h => h.slice(0, -1))
    void act('DELETE', `/v1/pipelines/${enc(key)}/dismiss`)
  }
  const shown = data.pipelines.filter(p => !p.isAged && textOf(p).includes(q.toLowerCase()))
  const groups = kinds.map(k => [k.label, shown.filter(p => p.from[0] === k.value)] as const).filter(([, rows]) => rows.length)
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Search label="Filter pipelines" placeholder="Project, ref, job, environment" value={q} onInput={setQ} width={280} />
        <fieldset aria-label="Show" style={{ border: 0, margin: 0, padding: 0, display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          {kinds.map(k => (
            <label key={k.value} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input type="checkbox" checked={show.includes(k.value)} onChange={e => void tick(k.value, (e.target as HTMLInputElement).checked)} style={{ accentColor: 'var(--patina)' }} />
              {k.label}
            </label>
          ))}
        </fieldset>
        <span class="grow" />
        {hidden.length > 0 && (
          <span class="sub" style={{ fontSize: 12 }}>
            {hidden.length} hidden ·{' '}
            <button type="button" class="link" style={{ color: 'var(--patina)' }} onClick={undo}>
              Undo last
            </button>
          </span>
        )}
      </div>
      <div class="pipe-list">
        {groups.map(([name, rows]) => (
          <section key={name} aria-label={name}>
            <h2 class="sub">{name}</h2>
            {rows.map(p => (
              <PipeCard key={p.key} p={p} title={(p.pr && titleOf(p.pr)) || p.trigger || ''} isOpen={open.has(p.key)} toggle={() => toggle(p.key)} hide={() => hide(p.key)} />
            ))}
          </section>
        ))}
        {!groups.length && <Empty>{data.isRefreshing ? 'Reading pipelines…' : show.length ? 'No pipelines to show.' : 'Tick a kind above to list its pipelines.'}</Empty>}
      </div>
      <PipeWatch />
    </>
  )
}
