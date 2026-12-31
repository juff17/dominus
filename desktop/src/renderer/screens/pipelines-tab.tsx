import { useEffect, useRef, useState } from 'preact/hooks'
import { noTally } from '../../../../backend/clients/forge/tally.ts'
import { useOnce } from '../api.ts'
import { actOn } from '../endpoints.ts'
import { useAdjust } from '../effects.ts'
import { Check } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { Empty, Search } from '../ui.tsx'
import { PipeWatch } from './monitor-attach.tsx'
import type { Pipeline, PipelineList } from '../../../../backend/services/monitors/api.ts'
import { type Act, isLive } from './pipe-act-model.ts'
import type { Ask } from './pipeline-jobs-model.ts'
import { numberOf, refOf, repoOf } from './pipeline-jobs-model.ts'
import { PipelineJobs } from './pipeline-jobs.tsx'
import { PipelineRow } from './pipeline-row.tsx'
import { useSettingRow } from './settingchoices.ts'
import { Button } from '../button.tsx'

const SHOW_KEY = 'monitors.pipelines.show'

const askOf = (a: Act): Ask | undefined => (a.kind === 'run' ? { gate: a.gate.key } : a.kind === 'retry' && a.jobs.length === 1 ? { job: a.jobs[0].job.id } : undefined)

function PipeCard({ p, title, isOpen, toggle, hide }: { p: Pipeline; title: string; isOpen: boolean; toggle: () => void; hide: () => void }) {
  const [ask, setAsk] = useState<Ask>()
  const [acted, setActed] = useState(0)
  const [busy, once] = useOnce()
  const name = `${repoOf(p)} ${refOf(p)}`
  const after = () => setActed(n => n + 1)
  const askBeside = (a: Act): boolean => {
    const to = askOf(a)
    if (to) setAsk(to)
    return to !== undefined
  }
  const cancel = () => void once(() => actOn('POST /v1/pipelines/{pipelineKey}/actions', { pipelineKey: p.key }, { action: 'cancel' })).then(after)
  return (
    <PipelineRow
      data={{ 'data-pipeline': p.key }}
      name={name}
      full={`${p.project} ${p.ref}`}
      url={p.url}
      sub={<span title={title}>{title}</span>}
      tally={p.tally ?? noTally()}
      pipes={[p]}
      at={p.at}
      run={[numberOf(p), p.sha?.slice(0, 8)].filter(Boolean).join('  ')}
      fold={{ isOpen, toggle }}
      ask={isOpen ? askBeside : undefined}
      after={after}
      actions={
        isOpen &&
        isLive(p) && (
          <Button size="small" disabled={busy} onClick={cancel}>
            {busy ? 'Canceling…' : 'Cancel run'}
          </Button>
        )
      }
      end={
        <Button size="small" title="Leave it out of this list" onClick={hide}>
          Hide
        </Button>
      }
    >
      {isOpen && <PipelineJobs p={p} ask={ask} acted={acted} />}
    </PipelineRow>
  )
}

const textOf = (p: Pipeline): string => [p.project, p.ref, p.prRef ?? '', numberOf(p), ...p.stages.map(s => s.name), ...p.gates.map(g => `${g.name} ${g.env ?? ''}`)].join(' ').toLowerCase()

const SETTLE_MS = 3000

export function PipelinesTab({ data, error, sel, titleOf }: { data: PipelineList | null; error: string | null; sel?: string; titleOf: (url: string) => string }) {
  const [q, setQ] = useState('')
  const { row, data: settings } = useSettingRow(SHOW_KEY)
  const kinds = row?.choices ?? []
  const [ticked, setTicked] = useState<string[] | null>(null)
  const [saves, setSaves] = useState(0)
  const saving = useRef(0)
  const stored = Array.isArray(row?.value) ? row.value.map(String) : []
  const drop = () => setTicked(was => (saving.current ? was : null))
  useAdjust(() => {
    if (ticked?.join() === stored.join()) drop()
  }, [settings])
  useEffect(() => {
    if (!saves) return
    const id = setTimeout(drop, SETTLE_MS)
    return () => clearTimeout(id)
  }, [saves])
  const show = ticked ?? stored
  const tick = async (kind: string, on: boolean) => {
    const next = kinds.map(k => k.value).filter(k => (k === kind ? on : show.includes(k)))
    setTicked(next)
    saving.current += 1
    const saved = await actOn('PATCH /v1/settings', {}, { [SHOW_KEY]: next })
    saving.current -= 1
    if (saved.isOk) setSaves(n => n + 1)
    else drop()
  }
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(sel ? [sel] : []))
  useAdjust(() => {
    if (sel) setOpen(was => new Set([...was, sel]))
  }, [sel])
  const toggle = (key: string) =>
    setOpen(was => {
      const next = new Set(was)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const [hidden, setHidden] = useState<string[]>([])
  if (!data) return error ? <ReadError what="the pipelines" why={error} /> : <Empty>Reading the pipelines…</Empty>
  const hide = (key: string) => {
    setHidden(h => [...h, key])
    void actOn('PUT /v1/pipelines/{pipelineKey}/marks', { pipelineKey: key }, { isDismissed: true })
  }
  const undo = () => {
    const key = hidden.at(-1)
    if (!key) return
    setHidden(h => h.slice(0, -1))
    void actOn('PUT /v1/pipelines/{pipelineKey}/marks', { pipelineKey: key }, { isDismissed: false })
  }
  const shown = data.pipelines.filter(p => !p.isAged && textOf(p).includes(q.toLowerCase()))
  const groups = kinds.map(k => [k.label, shown.filter(p => p.from[0] === k.value)] as const).filter(([, rows]) => rows.length)
  return (
    <>
      <div class="pipe-bar">
        <Search label="Filter pipelines" value={q} onInput={setQ} width={220} />
        <fieldset aria-label="Show">
          {kinds.map(k => (
            <Check key={k.value} on={show.includes(k.value)} onChange={on => void tick(k.value, on)}>
              {k.label}
            </Check>
          ))}
        </fieldset>
        <span class="grow" />
        {hidden.length > 0 && (
          <span class="sub">
            {hidden.length} hidden ·{' '}
            <button type="button" class="text-link" onClick={undo}>
              Undo last
            </button>
          </span>
        )}
      </div>
      <div class="pipe-list">
        {groups.map(([name, rows]) => (
          <section key={name} aria-label={name}>
            <h2 class="side-label">{name}</h2>
            {rows.map(p => (
              <PipeCard key={p.key} p={p} title={(p.pr && titleOf(p.pr)) || p.trigger || ''} isOpen={open.has(p.key)} toggle={() => toggle(p.key)} hide={() => hide(p.key)} />
            ))}
          </section>
        ))}
        {!groups.length && <Empty>{data.isRefreshing ? 'Reading the pipelines…' : show.length ? (q ? `No pipeline matches “${q}”.` : 'No pipelines to show.') : 'Tick a kind above to list its pipelines.'}</Empty>}
      </div>
      <PipeWatch />
    </>
  )
}
