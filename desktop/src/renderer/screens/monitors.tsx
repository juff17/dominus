import { useEffect, useRef, useState } from 'preact/hooks'
import { D, type ForgeId, MonitorState, ReviewAgentState, RunGroup, Screen, Until, Whose, act, ago, enc, go, opened, useApi, useIdempotencyKey, useLive, useNav, useOnce } from '../api.ts'
import { PromptBox } from '../dictation/promptbox.tsx'
import { HostBanner, type ReadHost } from './logins.tsx'
import { Empty, Pick, Search, Seg, useEscape } from '../ui.tsx'
import { stageOf } from '../stage-look.ts'
import { fitEffort, modelEfforts } from '../../../../backend/settings/models.ts'
import { prRef, refWord } from '../../../../backend/core/pr-label.ts'
import { PopPageButton } from './popout.tsx'
import { RunningView } from './running.tsx'
import type { Running } from './running-model.ts'


export type Pr = { forge: ForgeId; host: string; repo: string; number: number; url: string; title: string; draft: boolean; head: string; base: string; pipeline: { state: string; job?: string; done?: number; total?: number }; reviews: { approvedBy?: string[]; required?: number; changes?: boolean; threads?: number }; branch: { state: string; behind: number | null }; mine: boolean; review: boolean; monitorKey: string | null; autoStartWaits?: string | null; reviewAgent: { state: ReviewAgentState; note: string } | null }
export type PrList = { hosts: ReadHost[]; counts: { mine: number; reviewer: number }; isRefreshing: boolean; attach?: Attach; prs: Pr[] }
type Attach = { model: string; effort: string; watch: { pipeline: boolean; comments: boolean; rebase: boolean; ping: boolean }; until: string; models: string[]; efforts: string[] }
type Gate = { key: string; id: string; kind: string; name: string; stage?: string; env?: string; sha?: string; url?: string; isSkipped?: boolean }
export type Pipeline = { key: string; forge: string; project: string; url: string; ref: string; sha?: string; trigger?: string; state: string; stages: { name: string; state: string; done?: number; total?: number }[]; gates: Gate[]; failed?: string; at?: number; isAged?: boolean; pr?: string; prRef?: string; from: string[] }
export type PipeList = { hosts: { at: number }[]; isRefreshing: boolean; waiting: number; dismissed: string[]; pipelines: Pipeline[] }
const waitingGates = (p: Pipeline): Gate[] => p.gates.filter(g => !g.isSkipped)

const TABS = [
  ['running', 'Running'],
  ['prs', 'PRs'],
  ['pipelines', 'Pipelines'],
] as const

export function Monitors() {
  const { route } = useNav()
  const tab = (route.tab as (typeof TABS)[number][0]) ?? 'running'
  const running = useApi<{ monitors: Running[] }>('/v1/monitors')
  const prs = useApi<PrList>('/v1/prs')
  const pipes = useApi<PipeList>('/v1/pipelines')
  const { snapshot } = useLive()
  const live = running.data?.monitors.filter(m => m.group !== RunGroup.Ended) ?? []
  const gates = pipes.data?.waiting ?? 0
  const count = (id: string) => (id === 'running' ? String(live.length) : id === 'prs' ? String(prs.data?.prs.filter(p => p.mine).length ?? '') : id === 'pipelines' ? (gates ? `⏸ ${gates}` : String(pipes.data?.pipelines.filter(p => !p.isAged).length ?? '')) : '')
  const toApprove = snapshot?.proposals.length ?? 0
  const fetched = Math.max(0, ...(prs.data?.hosts ?? []).map(h => h.at), ...(pipes.data?.hosts ?? []).map(h => h.at))
  const isRefreshing = prs.data?.isRefreshing || pipes.data?.isRefreshing
  const refresh = async () => {
    await act('POST', '/v1/prs/refresh')
    for (const read of [prs, pipes, running]) read.reload()
  }
  return (
    <main class="main" aria-label="Monitors">
      <header class="head">
        <h1>Monitors</h1>
        {tab === 'pipelines' ? gates > 0 && <span style={{ color: 'var(--peach)' }}>⏸ {gates} waiting for you</span> : toApprove > 0 && <span style={{ color: 'var(--peach)' }}>▲ {toApprove} to approve</span>}
        <span class="grow" />
        <span class="sub" style={{ fontSize: 12 }}>
          {isRefreshing ? 'fetching…' : fetched ? `fetched ${ago(fetched)} ago` : ''}
        </span>
        <button type="button" class="b b-line" onClick={() => void refresh()}>
          Refresh
        </button>
        <PopPageButton page="monitors" />
      </header>
      <nav aria-label="Monitor views" class="tabs">
        {TABS.map(([id, name]) => (
          <button type="button" key={id} class="link tab" aria-current={tab === id ? 'page' : undefined} onClick={() => go({ screen: Screen.Monitors, tab: id })}>
            {name} {count(id) && <span class="pill" style={id === 'pipelines' && gates ? { background: 'rgba(255, 160, 77, 0.16)', color: 'var(--peach)' } : undefined}>{count(id)}</span>}
          </button>
        ))}
      </nav>
      {tab === 'running' && <RunningView list={running.data?.monitors ?? []} sel={route.id} />}
      {tab === 'prs' && <PrsView data={prs.data} />}
      {tab === 'pipelines' && <PipelinesView data={pipes.data} />}
    </main>
  )
}

const PIPE_GLYPH: Record<string, string> = { passed: '✓', success: '✓', failed: '✗', running: '◐', pending: '○', manual: '⏸', canceled: '⊘', skipped: '⊘', none: '—' }
const pipeText = (p: Pr['pipeline']) => (p.state === 'none' ? '— none' : `${PIPE_GLYPH[p.state] ?? '·'} ${p.state === 'running' && p.total ? `running ${p.done ?? 0}/${p.total}` : p.job ? `${p.state} ${p.job}` : p.state}`)
function reviewText(r: Pr['reviews']): string {
  const threads = r.threads ? ` · ${r.threads} thread${r.threads > 1 ? 's' : ''}` : ''
  if (r.changes) return `changes${threads}`
  if (r.required) return `${r.approvedBy?.length ?? 0} of ${r.required}${threads}`
  if (r.approvedBy?.length) return `approved${threads}`
  return threads ? threads.slice(3) : '—'
}
const branchText = (b: Pr['branch']) => (b.state === 'conflict' ? '⚠ conflicts' : b.state === 'behind' ? `↓ behind${b.behind ? ` ${b.behind}` : ''}` : b.state === 'ok' ? 'up to date' : '—')

function PrsView({ data }: { data: PrList | null }) {
  const { snapshot } = useLive()
  const [busy, once] = useOnce()
  const keyOf = useIdempotencyKey()
  const [whose, setWhose] = useState<Whose>('mine')
  const [q, setQ] = useState('')
  const [marked, setMarked] = useState<Set<string>>(new Set())
  useEscape(() => setMarked(m => (m.size ? new Set() : m)))
  const [watch, setWatch] = useState({ pipeline: true, comments: true, rebase: true, ping: false })
  const [until, setUntil] = useState<Until>('merged')
  const [model, setModel] = useState('sonnet')
  const [effort, setEffort] = useState('medium')
  const [brief, setBrief] = useState('')
  const attach = data?.attach
  const seeded = useRef(false)
  useEffect(() => {
    if (!attach || seeded.current) return
    seeded.current = true
    setWatch(attach.watch)
    setUntil(attach.until as typeof until)
    setModel(attach.model)
    setEffort(attach.effort)
  }, [attach])
  if (!data) return <Empty>Reading your PRs…</Empty>
  const ql = q.toLowerCase()
  const prs = data.prs.filter(p => (whose === Whose.Mine ? p.mine : p.review) && (!ql || `${p.repo} ${p.number} ${p.title} ${p.head}`.toLowerCase().includes(ql)))
  const chosen = data.prs.filter(p => marked.has(p.url) && !p.monitorKey)
  const mark = (url: string, on: boolean) => setMarked(m => (on ? new Set([...m, url]) : new Set([...m].filter(x => x !== url))))
  const start = async () => {
    const start = { prUrls: chosen.map(p => p.url), watch, until, model, effort, brief }
    const res = await once(() => act('POST', '/v1/monitors/pr', start, keyOf(start)))
    if (res?.isOk) {
      setMarked(new Set())
      setBrief('')
    }
  }
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16 }}>
      <section aria-label="Your PRs" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Seg label="Whose" value={whose} options={[Whose.Mine, Whose.Reviewer] as const} names={{ mine: `Mine ${data.counts.mine}`, reviewer: `Reviewer ${data.counts.reviewer}` }} onChange={setWhose} />
          <Search label="Filter PRs" placeholder="Filter" value={q} onInput={setQ} width={220} />
          <span class="grow" />
          {data.hosts.filter(h => !h.isOk).map(h => (
            <HostBanner key={h.host} h={h} after={() => void act('POST', '/v1/prs/refresh')} />
          ))}
        </div>
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', borderRadius: 12, background: 'var(--mantle)' }}>
          <table class="grid" aria-label="PRs">
            <thead>
              <tr>
                <th style={{ width: 30 }}>
                  <input type="checkbox" aria-label="Mark all" checked={prs.length > 0 && prs.every(p => p.monitorKey || marked.has(p.url))} onChange={e => setMarked((e.target as HTMLInputElement).checked ? new Set(prs.filter(p => !p.monitorKey).map(p => p.url)) : new Set())} />
                </th>
                <th>PR</th>
                <th>Pipeline</th>
                <th>Reviews</th>
                <th>Branch</th>
                <th>Monitor</th>
              </tr>
            </thead>
            <tbody>
              {prs.map(p => {
                const ref = `${p.repo} ${prRef(p.forge, p.number)}`
                const mon = p.monitorKey ? snapshot?.agents.flatMap(a => a.monitors).find(m => m.key === p.monitorKey) : null
                return (
                  <tr key={p.url} data-pr={p.url} style={{ background: marked.has(p.url) ? 'rgba(95, 204, 169, 0.07)' : undefined, opacity: p.draft ? 0.55 : 1 }}>
                    <td>
                      <input type="checkbox" aria-label={`Mark ${ref}`} disabled={!!p.monitorKey} checked={marked.has(p.url)} onChange={e => mark(p.url, (e.target as HTMLInputElement).checked)} />
                    </td>
                    <td style={{ whiteSpace: 'normal', minWidth: 170 }}>
                      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span class="kind">{p.forge}</span>
                        <button type="button" class="link mono" style={{ fontSize: 12 }} onClick={() => void D().open.url(p.url).then(opened)}>
                          {ref}
                        </button>
                      </span>
                      <span style={{ display: 'block', marginTop: 2 }}>{p.title}</span>
                      {p.reviewAgent && (
                        <span class="sub" style={{ display: 'block', marginTop: 2, fontSize: 12, color: p.reviewAgent.state === ReviewAgentState.Started ? 'var(--patina)' : 'var(--yellow)' }}>
                          {p.reviewAgent.note}
                        </span>
                      )}
                    </td>
                    <td class="mono ellipsis" style={{ fontSize: 12, maxWidth: 150 }} title={pipeText(p.pipeline)}>
                      {pipeText(p.pipeline)}
                    </td>
                    <td class="sub ellipsis" style={{ maxWidth: 140 }} title={reviewText(p.reviews)}>
                      {reviewText(p.reviews)}
                    </td>
                    <td style={{ color: p.branch.state === 'conflict' ? 'var(--red)' : p.branch.state === 'behind' ? 'var(--yellow)' : 'var(--subtext0)' }}>{branchText(p.branch)}</td>
                    <td style={{ color: mon ? (mon.state === MonitorState.Action ? 'var(--peach)' : 'var(--rose)') : 'var(--patina)' }}>
                      {mon ? (
                        <button type="button" class="link" onClick={() => go({ screen: Screen.Monitors, tab: 'running', id: mon.key })}>{mon.state === MonitorState.Action ? '▲ needs you' : mon.state === MonitorState.Stale ? '◌ stale' : '◉ watching'}</button>
                      ) : (
                        <>
                          <button type="button" class="link" onClick={() => mark(p.url, true)}>+ attach</button>
                          {p.autoStartWaits && (
                            <span class="sub ellipsis" style={{ display: 'block', fontSize: 11.5, maxWidth: 160 }} title={`Not started on its own: ${p.autoStartWaits}`}>
                              not auto-started: {p.autoStartWaits}
                            </span>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!prs.length && <Empty>No PRs here.</Empty>}
        </div>
      </section>
      {chosen.length > 0 && (
        <aside aria-label="Attach a monitor" class="drawer" style={{ width: 340, borderRadius: 12, border: '1px solid var(--surface0)' }}>
          <header style={{ display: 'flex', alignItems: 'center', padding: '14px 16px', borderBottom: '1px solid var(--surface0)' }}>
            <h2 class="grow" style={{ fontSize: 15 }}>
              Attach to {chosen.length} PR{chosen.length > 1 ? 's' : ''}
            </h2>
            <button type="button" class="icon-btn" aria-label="Close" onClick={() => setMarked(new Set())}>×</button>
          </header>
          <div class="stack" style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: 16, overflow: 'auto' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {chosen.map(p => (
                <div key={p.url} style={{ display: 'flex', flexDirection: 'column', padding: '6px 8px', borderRadius: 8, background: 'var(--base)' }}>
                  <span class="mono" style={{ fontSize: 12 }}>
                    {p.forge} {p.repo} {prRef(p.forge, p.number)}
                  </span>
                  <span class="sub ellipsis" style={{ fontSize: 11.5 }}>
                    {p.title}
                  </span>
                </div>
              ))}
            </div>
            <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <legend class="lbl" style={{ marginBottom: 6 }}>
                Watch
              </legend>
              {(
                [
                  ['pipeline', 'Pipeline'],
                  ['comments', 'Comments'],
                  ['rebase', 'Rebase when behind'],
                  ['ping', 'Ping on every comment'],
                ] as const
              ).map(([k, label]) => (
                <label key={k} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="checkbox" checked={watch[k]} onChange={e => setWatch(w => ({ ...w, [k]: (e.target as HTMLInputElement).checked }))} style={{ accentColor: 'var(--patina)' }} />
                  {label}
                </label>
              ))}
            </fieldset>
            <div style={{ display: 'grid', gridTemplateColumns: '60px 1fr', gap: '10px 12px', alignItems: 'center' }}>
              <span class="lbl">Until</span>
              <Pick label="Until" value={until} options={[Until.Merged, Until.Pipeline, Until.Hours8, Until.Hours24] as const} names={{ pipeline: 'passes' }} onChange={setUntil} />
              <span class="lbl">Model</span>
              <Pick menu label="Model" value={model} options={attach?.models ?? [model]} onChange={m => (setModel(m), setEffort(e => fitEffort(m, e)))} />
              <span class="lbl">Effort</span>
              <Pick menu label="Effort" value={effort} options={modelEfforts(attach?.efforts ?? [effort], model)} onChange={setEffort} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label class="lbl" for="babysit-brief">Brief (optional)</label>
              <PromptBox id="babysit-brief" label="Brief" rows={3} placeholder="Anything the babysitter should know." value={brief} onChange={setBrief} />
            </div>
          </div>
          <footer style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderTop: '1px solid var(--surface0)', marginTop: 'auto' }}>
            <span class="sub grow" style={{ fontSize: 12 }}>
              Starts {chosen.length} background pr-babysit{chosen.length > 1 ? 's' : ''}
            </span>
            <button type="button" class="b b-fill" disabled={busy} onClick={() => void start()}>
              Start
            </button>
          </footer>
        </aside>
      )}
    </div>
  )
}

const SHOW_KEY = 'monitors.pipelines.show'
type ShowRow = { key?: string; value?: unknown; choices?: { value: string; label: string }[] }

function PipelinesView({ data }: { data: PipeList | null }) {
  const [busy, once] = useOnce()
  const keyOf = useIdempotencyKey()
  const [q, setQ] = useState('')
  const settings = useApi<{ sections: { rows: ShowRow[] }[] }>('/v1/settings')
  const row = settings.data?.sections.flatMap(x => x.rows).find(r => r.key === SHOW_KEY)
  const kinds = row?.choices ?? []
  const [ticked, setTicked] = useState<string[] | null>(null)
  useEffect(() => setTicked(null), [settings.data])
  const show = ticked ?? (Array.isArray(row?.value) ? row.value.map(String) : [])
  const tick = async (kind: string, on: boolean) => {
    const next = kinds.map(k => k.value).filter(k => (k === kind ? on : show.includes(k)))
    setTicked(next)
    const saved = await act('PATCH', '/v1/settings', { [SHOW_KEY]: next })
    if (!saved.isOk) setTicked(null)
  }
  const [hidden, setHidden] = useState<string[]>([])
  const [link, setLink] = useState('')
  if (!data) return <Empty>Reading pipelines…</Empty>
  const ql = q.toLowerCase()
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
  const shown = data.pipelines.filter(p => !p.isAged && (!ql || `${p.project} ${p.ref} ${p.stages.map(s => s.name).join(' ')} ${p.gates.map(g => `${g.name} ${g.env ?? ''}`).join(' ')}`.toLowerCase().includes(ql)))
  const groups = kinds.map(k => [k.label, shown.filter(p => p.from[0] === k.value)] as const)
  const watchStart = async () => {
    const start = { target: link.trim() }
    const res = await once(() => act('POST', '/v1/monitors/pipeline', start, keyOf(start)))
    if (res?.isOk) setLink('')
  }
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
      <div class="stack" style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        {groups.map(([name, rows]) =>
          rows.length ? (
            <section key={name} aria-label={name} style={{ display: 'flex', flexDirection: 'column', flexShrink: 0, gap: 8 }}>
              <h2 class="sub" style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.06em', textTransform: 'uppercase' }}>
                {name}
              </h2>
              {rows.map(p => (
                <div key={p.key} data-pipeline={p.key} style={{ display: 'flex', flexDirection: 'column', flexShrink: 0, borderRadius: 10, border: `1px solid ${waitingGates(p).length ? 'rgba(255, 160, 77, 0.35)' : '#1d2120'}`, background: 'var(--mantle)', overflow: 'hidden' }}>
                  <div class="prow" style={{ display: 'grid', gridTemplateColumns: '28px minmax(0,1.2fr) 70px auto minmax(0,1.4fr) 50px 90px 24px', alignItems: 'center', gap: 12, padding: '9px 12px' }}>
                    <span class="kind">{p.forge}</span>
                    <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <button type="button" class="link ellipsis" style={{ fontWeight: 600 }} onClick={() => void D().open.url(p.url).then(opened)}>
                        {p.project}
                      </button>
                      <span class="mono sub" style={{ fontSize: 11.5 }}>
                        {p.prRef || p.ref}
                      </span>
                    </span>
                    <span class="sub" style={{ fontSize: 12 }}>
                      {p.trigger ?? ''}
                    </span>
                    <span role="img" aria-label={`Stages ${p.stages.map(s => `${s.name} ${s.state}`).join(', ')}`} style={{ display: 'flex', gap: 3 }}>
                      {p.stages.map(s => {
                        const [g, c, w] = stageOf(s.state)
                        return (
                          <span key={s.name} title={`${s.name}: ${s.state}`} style={{ width: 20, height: 20, borderRadius: 5, display: 'flex', alignItems: 'center', justifyContent: 'center', background: w, color: c, fontSize: 11, fontWeight: 700 }}>
                            {g}
                          </span>
                        )
                      })}
                    </span>
                    <span class="ellipsis" style={{ color: stageOf(p.state)[1] }}>
                      {stageOf(p.state)[0]} {p.failed ? `${p.failed} failed` : waitingGates(p).length ? `${waitingGates(p)[0].name} waits for you` : p.state}
                    </span>
                    <span class="sub" style={{ fontSize: 12 }}>
                      {ago(p.at)}
                    </span>
                    <span class="sub" style={{ fontSize: 12 }}>
                      {p.pr ? `via ${p.prRef ? `${refWord(p.prRef)} ${p.prRef}` : 'PR'}` : ''}
                    </span>
                    <button type="button" class="icon-btn" aria-label={`Hide ${p.project} ${p.ref}`} title="Hide" onClick={() => hide(p.key)}>
                      ×
                    </button>
                  </div>
                  {waitingGates(p).map((g, i) => (
                    <div key={g.key} data-gate={g.key} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', borderTop: '1px solid var(--surface0)', background: i === 0 ? 'rgba(255, 160, 77, 0.07)' : 'var(--base)' }}>
                      <span style={{ color: 'var(--peach)' }}>⏸</span>
                      <span class="grow" style={{ display: 'flex', flexDirection: 'column' }}>
                        <b>Run {g.name}?</b>
                        <span class="sub" style={{ fontSize: 11.5 }}>
                          {[g.sha?.slice(0, 7), g.stage && `stage ${g.stage}`, g.env && `environment ${g.env}`].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <button type="button" class="b b-peach" disabled={busy} onClick={() => void once(() => act('POST', `/v1/pipelines/${enc(p.key)}/gates/${enc(g.key)}/run`))}>
                        Run
                      </button>
                      {g.url && (
                        <button type="button" class="b b-line" onClick={() => void D().open.url(g.url as string).then(opened)}>
                          Job ↗
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </section>
          ) : null,
        )}
        {!shown.length && <Empty>{data.isRefreshing ? 'Reading pipelines…' : show.length ? 'No pipelines to show.' : 'Tick a kind above to list its pipelines.'}</Empty>}
      </div>
      <footer style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'var(--mantle)' }}>
        <span style={{ color: 'var(--patina)', fontWeight: 600 }}>+ Watch</span>
        <input aria-label="Pipeline to watch" class="grow field" placeholder="A pipeline link, a run link, or project@ref" value={link} onInput={e => setLink((e.target as HTMLInputElement).value)} style={{ height: 30, border: '1px solid var(--surface0)', outline: 'none' }} />
        <button type="button" class="b b-accent" disabled={busy || !link.trim()} onClick={() => void watchStart()}>
          Start watching
        </button>
      </footer>
    </>
  )
}
