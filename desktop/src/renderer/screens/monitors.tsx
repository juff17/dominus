import { useEffect, useRef, useState } from 'preact/hooks'
import { D, type ForgeId, MonitorState, ReviewAgentState, RunGroup, Screen, Whose, act, ago, enc, go, opened, useApi, useLive, useNav } from '../api.ts'
import { HostBanner, type ReadHost } from './logins.tsx'
import { Empty, Search, Seg, useEscape } from '../ui.tsx'
import { prRef } from '../../../../backend/core/pr-label.ts'
import { AttachForm, PipeWatch } from './monitor-attach.tsx'
import { PipeState, PipelineJobs } from './pipeline-jobs.tsx'
import { numberOf, refOf, repoOf } from './pipeline-jobs-model.ts'
import { Stages } from './pipeline-stages.tsx'
import { PopPageButton } from './popout.tsx'
import { RunningView } from './running.tsx'
import type { Running } from './running-model.ts'


export type Pr = { forge: ForgeId; host: string; repo: string; number: number; url: string; title: string; draft: boolean; head: string; base: string; pipeline: { state: string; job?: string; done?: number; total?: number }; reviews: { approvedBy?: string[]; required?: number; changes?: boolean; threads?: number }; branch: { state: string; behind: number | null }; mine: boolean; review: boolean; monitorKey: string | null; autoStartWaits?: string | null; reviewAgent: { state: ReviewAgentState; note: string } | null }
export type PrList = { hosts: ReadHost[]; counts: { mine: number; reviewer: number }; isRefreshing: boolean; attach?: Attach; prs: Pr[] }
export type Attach = { model: string; effort: string; watch: { pipeline: boolean; comments: boolean; rebase: boolean; ping: boolean }; until: string; models: string[]; efforts: string[] }
type Gate = { key: string; id: string; kind: string; name: string; stage?: string; env?: string; sha?: string; url?: string; isSkipped?: boolean; isProduction?: boolean }
export type Pipeline = { key: string; forge: string; project: string; name?: string; number?: number; url: string; ref: string; sha?: string; trigger?: string; state: string; stages: { name: string; state: string; done?: number; total?: number }[]; gates: Gate[]; failed?: string; at?: number; isAged?: boolean; pr?: string; prRef?: string; from: string[] }
export type PipeList = { hosts: { at: number }[]; isRefreshing: boolean; waiting: number; dismissed: string[]; pipelines: Pipeline[] }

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
      {tab === 'pipelines' && <PipelinesView data={pipes.data} sel={route.id} />}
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
  const [whose, setWhose] = useState<Whose>('mine')
  const [q, setQ] = useState('')
  const [marked, setMarked] = useState<Set<string>>(new Set())
  useEscape(() => setMarked(m => (m.size ? new Set() : m)))
  if (!data) return <Empty>Reading your PRs…</Empty>
  const ql = q.toLowerCase()
  const prs = data.prs.filter(p => (whose === Whose.Mine ? p.mine : p.review) && (!ql || `${p.repo} ${p.number} ${p.title} ${p.head}`.toLowerCase().includes(ql)))
  const chosen = data.prs.filter(p => marked.has(p.url) && !p.monitorKey)
  const mark = (url: string, on: boolean) => setMarked(m => (on ? new Set([...m, url]) : new Set([...m].filter(x => x !== url))))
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
      <AttachForm prs={chosen} attach={data.attach} close={() => setMarked(new Set())} onStarted={() => setMarked(new Set())} />
    </div>
  )
}

const SHOW_KEY = 'monitors.pipelines.show'
type ShowRow = { key?: string; value?: unknown; choices?: { value: string; label: string }[] }

function PipeRow({ p, isOn }: { p: Pipeline; isOn: boolean }) {
  return (
    <button type="button" class={`link row pl-row ${isOn ? 'sel' : ''}`} aria-current={isOn ? 'page' : undefined} data-pipeline={p.key} onClick={() => void go({ screen: Screen.Monitors, tab: 'pipelines', id: p.key })}>
      <span>
        <span class="ellipsis" title={`${p.project} ${p.ref}`}>
          <b>{repoOf(p)}</b> <span class="mono sub">{refOf(p)}</span>
        </span>
        <Stages p={p} />
      </span>
      <span>
        <PipeState p={p} />
        <span class="mono sub ellipsis" title={numberOf(p)} style={{ maxWidth: 130 }}>
          {numberOf(p)}
        </span>
        <span class="mono sub">{ago(p.at)}</span>
      </span>
    </button>
  )
}

function PipelinesView({ data, sel }: { data: PipeList | null; sel?: string }) {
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
  const [hidden, setHidden] = useState<string[]>([])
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
  const shown = data.pipelines.filter(p => !p.isAged && (!ql || `${p.project} ${p.ref} ${p.prRef ?? ''} ${numberOf(p)} ${p.stages.map(s => s.name).join(' ')} ${p.gates.map(g => `${g.name} ${g.env ?? ''}`).join(' ')}`.toLowerCase().includes(ql)))
  const groups = kinds.map(k => [k.label, shown.filter(p => p.from[0] === k.value)] as const)
  const chosen = shown.find(p => p.key === sel) ?? groups.flatMap(([, rows]) => rows)[0]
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
      {chosen ? (
        <div class="pl">
          <div class="pl-list">
            {groups.map(([name, rows]) =>
              rows.length ? (
                <section key={name} aria-label={name}>
                  <h2 class="sub">{name}</h2>
                  {rows.map(p => (
                    <PipeRow key={p.key} p={p} isOn={p === chosen} />
                  ))}
                </section>
              ) : null,
            )}
          </div>
          <PipelineJobs
            key={chosen.key}
            p={chosen}
            end={
              <button type="button" class="b b-line" title="Leave it out of this list" onClick={() => hide(chosen.key)}>
                Hide
              </button>
            }
          />
        </div>
      ) : (
        <div style={{ flex: 1 }}>
          <Empty>{data.isRefreshing ? 'Reading pipelines…' : show.length ? 'No pipelines to show.' : 'Tick a kind above to list its pipelines.'}</Empty>
        </div>
      )}
      <PipeWatch />
    </>
  )
}
