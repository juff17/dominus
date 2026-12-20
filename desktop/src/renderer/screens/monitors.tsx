import { useState } from 'preact/hooks'
import { type ForgeId, MonitorState, ReviewAgentState, Screen, Whose, act, ago, go, useApi, useLive, useNav } from '../api.ts'
import { HostBanner, type ReadHost } from './logins.tsx'
import { Empty, Search, Seg, useEscape } from '../ui.tsx'
import { prRef } from '../../../../backend/core/pr-label.ts'
import type { Tally } from '../../../../backend/services/monitors/tally.ts'
import { AttachForm } from './monitor-attach.tsx'
import { pipesOfPr } from './pipe-act-model.ts'
import { PipeAct, PipeText } from './pipe-status.tsx'
import { PipelinesTab } from './pipelines-tab.tsx'
import { PopPageButton } from './popout.tsx'
import { RunningView } from './running.tsx'
import { type Running, runningOf } from './running-model.ts'
import { tallyOfPr } from './wheel-model.ts'
import { OpenIcon, Wheel } from './wheel.tsx'

export type Pr = { forge: ForgeId; host: string; repo: string; number: number; url: string; title: string; draft: boolean; head: string; base: string; pipeline: { state: string; job?: string; done?: number; total?: number; tally?: Tally }; reviews: { approvedBy?: string[]; required?: number; changes?: boolean; threads?: number }; branch: { state: string; behind: number | null }; mine: boolean; review: boolean; monitorKey: string | null; autoStartWaits?: string | null; reviewAgent: { state: ReviewAgentState; note: string } | null }
export type PrList = { hosts: ReadHost[]; counts: { mine: number; reviewer: number }; isRefreshing: boolean; attach?: Attach; prs: Pr[] }
export type Attach = { model: string; effort: string; watch: { pipeline: boolean; comments: boolean; rebase: boolean; ping: boolean }; until: string; models: string[]; efforts: string[] }
type Gate = { key: string; id: string; kind: string; name: string; stage?: string; env?: string; sha?: string; url?: string; isSkipped?: boolean; isProduction?: boolean }
export type Pipeline = { key: string; forge: string; project: string; name?: string; number?: number; url: string; ref: string; sha?: string; trigger?: string; state: string; stages: { name: string; state: string; done?: number; total?: number }[]; gates: Gate[]; tally?: Tally; broken: { id: string; name: string; stage: string; isProduction: boolean; scheduled: string | null }[]; failed?: string; at?: number; isAged?: boolean; pr?: string; prRef?: string; from: string[] }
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
  const live = runningOf(running.data?.monitors ?? [])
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
        {tab === 'pipelines' ? gates > 0 && <span style={{ color: 'var(--warn)' }}>⏸ {gates} waiting for you</span> : toApprove > 0 && <span style={{ color: 'var(--warn)' }}>▲ {toApprove} to approve</span>}
        <span class="grow" />
        <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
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
            {name} {count(id) && <span class="pill" style={id === 'pipelines' && gates ? { background: 'var(--warn-fill)', color: 'var(--warn)' } : undefined}>{count(id)}</span>}
          </button>
        ))}
      </nav>
      {tab === 'running' && <RunningView list={running.data?.monitors ?? []} sel={route.id} />}
      {tab === 'prs' && <PrsView data={prs.data} pipes={pipes.data?.pipelines ?? []} />}
      {tab === 'pipelines' && <PipelinesTab data={pipes.data} sel={route.id} titleOf={url => prs.data?.prs.find(p => p.url === url)?.title ?? ''} />}
    </main>
  )
}

function reviewText(r: Pr['reviews']): string {
  const threads = r.threads ? ` · ${r.threads} thread${r.threads > 1 ? 's' : ''}` : ''
  if (r.changes) return `changes${threads}`
  if (r.required) return `${r.approvedBy?.length ?? 0} of ${r.required}${threads}`
  if (r.approvedBy?.length) return `approved${threads}`
  return threads ? threads.slice(3) : '—'
}
const branchText = (b: Pr['branch']) => (b.state === 'conflict' ? '⚠ conflicts' : b.state === 'behind' ? `↓ behind${b.behind ? ` ${b.behind}` : ''}` : b.state === 'ok' ? 'up to date' : '—')

function PrPipeline({ p, pipes }: { p: Pr; pipes: readonly Pipeline[] }) {
  const tally = tallyOfPr(p.pipeline)
  if (!tally) return <span class="sub">—</span>
  const own = pipesOfPr(pipes, p.url)
  return (
    <span class="pr-pipe">
      <Wheel tally={tally} />
      <PipeText tally={tally} pipes={own} />
      <PipeAct tally={tally} pipes={own} />
    </span>
  )
}

function PrsView({ data, pipes }: { data: PrList | null; pipes: readonly Pipeline[] }) {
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
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', borderRadius: 'var(--radius-lg)', background: 'var(--panel)' }}>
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
                  <tr key={p.url} data-pr={p.url} style={{ background: marked.has(p.url) ? 'var(--accent-wash)' : undefined, opacity: p.draft ? 0.55 : 1 }}>
                    <td>
                      <input type="checkbox" aria-label={`Mark ${ref}`} disabled={!!p.monitorKey} checked={marked.has(p.url)} onChange={e => mark(p.url, (e.target as HTMLInputElement).checked)} />
                    </td>
                    <td style={{ whiteSpace: 'normal', minWidth: 170 }}>
                      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span class="kind">{p.forge}</span>
                        <span class="mono" style={{ fontSize: 'var(--text-sm)' }}>
                          {ref}
                        </span>
                        <OpenIcon url={p.url} label={`Open ${ref}`} />
                      </span>
                      <span style={{ display: 'block', marginTop: 2 }}>{p.title}</span>
                      {p.reviewAgent && (
                        <span class="sub" style={{ display: 'block', marginTop: 2, fontSize: 'var(--text-sm)', color: p.reviewAgent.state === ReviewAgentState.Started ? 'var(--accent)' : 'var(--caution)' }}>
                          {p.reviewAgent.note}
                        </span>
                      )}
                    </td>
                    <td>
                      <PrPipeline p={p} pipes={pipes} />
                    </td>
                    <td class="sub ellipsis" style={{ maxWidth: 140 }} title={reviewText(p.reviews)}>
                      {reviewText(p.reviews)}
                    </td>
                    <td style={{ color: p.branch.state === 'conflict' ? 'var(--danger)' : p.branch.state === 'behind' ? 'var(--caution)' : 'var(--sub)' }}>{branchText(p.branch)}</td>
                    <td style={{ color: mon ? (mon.state === MonitorState.Action ? 'var(--warn)' : 'var(--watch)') : 'var(--accent)' }}>
                      {mon ? (
                        <button type="button" class="link" onClick={() => go({ screen: Screen.Monitors, tab: 'running', id: mon.key })}>{mon.state === MonitorState.Action ? '▲ needs you' : mon.state === MonitorState.Stale ? '◌ stale' : '◉ watching'}</button>
                      ) : (
                        <>
                          <button type="button" class="link" onClick={() => mark(p.url, true)}>+ attach</button>
                          {p.autoStartWaits && (
                            <span class="sub ellipsis" style={{ display: 'block', fontSize: 'var(--text-sm)', maxWidth: 160 }} title={`Not started on its own: ${p.autoStartWaits}`}>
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
