import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { type ForgeId, MonitorState, ReviewAgentState, Screen, Whose, act, ago, go, useApi, useLive, useNav } from '../api.ts'
import { Check, Pill, Tag } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { STATE, Tone } from '../states.ts'
import { Empty, ICON, Icon, Search, Seg, useEscape } from '../ui.tsx'
import { HostBanner, type ReadHost, forgeName } from './logins.tsx'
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

const HeadCount = ({ children }: { children: ComponentChildren }) => (
  <span class="in-tone" data-tone={Tone.Warn}>
    {children}
  </span>
)

export function Monitors() {
  const { route } = useNav()
  const tab = (route.tab as (typeof TABS)[number][0]) ?? 'running'
  const running = useApi<{ monitors: Running[] }>('/v1/monitors')
  const prs = useApi<PrList>('/v1/prs')
  const pipes = useApi<PipeList>('/v1/pipelines')
  const { snapshot } = useLive()
  const live = runningOf(running.data?.monitors ?? [])
  const gates = pipes.data?.waiting ?? 0
  const count = (id: string) => (id === 'running' ? String(running.data ? live.length : '') : id === 'prs' ? String(prs.data?.prs.filter(p => p.mine).length ?? '') : id === 'pipelines' ? (gates ? `⏸ ${gates}` : String(pipes.data?.pipelines.filter(p => !p.isAged).length ?? '')) : '')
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
        {tab === 'pipelines' ? gates > 0 && <HeadCount>⏸ {gates} {gates === 1 ? 'job waits' : 'jobs wait'} for you</HeadCount> : toApprove > 0 && <HeadCount>▲ {toApprove} to approve</HeadCount>}
        <span class="grow" />
        <span class="sub read-at">
          {isRefreshing ? 'reading…' : fetched ? `read ${ago(fetched)} ago` : ''}
          <button type="button" class="icon-btn" aria-label="Refresh" title="Refresh" disabled={Boolean(isRefreshing)} onClick={() => void refresh()}>
            <Icon d={ICON.refresh} size={14} width={2} />
          </button>
        </span>
        <PopPageButton page="monitors" />
      </header>
      <nav aria-label="Monitor views" class="tabs">
        {TABS.map(([id, name]) => (
          <button type="button" key={id} class="link tab" aria-current={tab === id ? 'page' : undefined} onClick={() => go({ screen: Screen.Monitors, tab: id })}>
            {name} {count(id) && <Pill tone={id === 'pipelines' && gates ? Tone.Warn : undefined}>{count(id)}</Pill>}
          </button>
        ))}
      </nav>
      {tab === 'running' && (running.data ? <RunningView list={running.data.monitors} sel={route.id} /> : running.error ? <ReadError what="the monitors" why={running.error} /> : <Empty>Reading the monitors…</Empty>)}
      {tab === 'prs' && <PrsView data={prs.data} error={prs.error} pipes={pipes.data?.pipelines ?? []} />}
      {tab === 'pipelines' && <PipelinesTab data={pipes.data} error={pipes.error} sel={route.id} titleOf={url => prs.data?.prs.find(p => p.url === url)?.title ?? ''} />}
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

function MonitorLink({ state, open }: { state: MonitorState; open: () => void }) {
  const look = state === MonitorState.Action ? STATE.needs : state === MonitorState.Stale ? STATE.stale : STATE.watching
  return (
    <button type="button" class="link in-tone" data-tone={look.tone} onClick={open}>
      {look.glyph} {look.name}
    </button>
  )
}

function PrsView({ data, error, pipes }: { data: PrList | null; error: string | null; pipes: readonly Pipeline[] }) {
  const { snapshot } = useLive()
  const [whose, setWhose] = useState<Whose>('mine')
  const [q, setQ] = useState('')
  const [marked, setMarked] = useState<Set<string>>(new Set())
  useEscape(() => setMarked(m => (m.size ? new Set() : m)))
  if (!data) return error ? <ReadError what="your PRs" why={error} /> : <Empty>Reading your PRs…</Empty>
  const ql = q.toLowerCase()
  const prs = data.prs.filter(p => (whose === Whose.Mine ? p.mine : p.review) && (!ql || `${p.repo} ${p.number} ${p.title} ${p.head}`.toLowerCase().includes(ql)))
  const free = prs.filter(p => !p.monitorKey)
  const chosen = data.prs.filter(p => marked.has(p.url) && !p.monitorKey)
  const unread = data.hosts.filter(h => !h.isOk || h.isPartial)
  const mark = (url: string, on: boolean) => setMarked(m => (on ? new Set([...m, url]) : new Set([...m].filter(x => x !== url))))
  return (
    <div class="prs">
      <section aria-label="Your PRs">
        <div class="prs-bar">
          <Seg label="Whose" value={whose} options={[Whose.Mine, Whose.Reviewer] as const} names={{ mine: `Mine ${data.counts.mine}`, reviewer: `Reviewer ${data.counts.reviewer}` }} onChange={setWhose} />
          <Search label="Filter PRs" value={q} onInput={setQ} width={220} />
          <span class="grow" />
          {unread.length > 0 && <span class="sub">This list may be incomplete.</span>}
          {unread.map(h => (
            <HostBanner key={h.host} h={h} after={() => void act('POST', '/v1/prs/refresh')} />
          ))}
        </div>
        <div class="prs-table">
          <table class="grid" aria-label="PRs">
            <thead>
              <tr>
                <th>
                  <Check label="Mark all" disabled={!free.length} on={free.length > 0 && free.every(p => marked.has(p.url))} onChange={on => setMarked(on ? new Set(free.map(p => p.url)) : new Set())} />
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
                  <tr key={p.url} data-pr={p.url} class={[marked.has(p.url) && 'marked', p.draft && 'draft'].filter(Boolean).join(' ') || undefined}>
                    <td>
                      <Check label={`Mark ${ref}`} disabled={!!p.monitorKey} on={marked.has(p.url)} onChange={on => mark(p.url, on)} />
                    </td>
                    <td class="pr-cell">
                      <span class="pr-ref">
                        <Tag>{forgeName(p.forge)}</Tag>
                        <span class="mono">{ref}</span>
                        <OpenIcon url={p.url} label={`Open ${ref}`} />
                      </span>
                      <span>{p.title}</span>
                      {p.reviewAgent && (
                        <span class="pr-note" style={{ color: p.reviewAgent.state === ReviewAgentState.Started ? 'var(--sub)' : 'var(--warn)' }}>
                          {p.reviewAgent.note}
                        </span>
                      )}
                    </td>
                    <td>
                      <PrPipeline p={p} pipes={pipes} />
                    </td>
                    <td class="sub ellipsis pr-reviews" title={reviewText(p.reviews)}>
                      {reviewText(p.reviews)}
                    </td>
                    <td style={{ color: p.branch.state === 'conflict' ? 'var(--danger)' : p.branch.state === 'behind' ? 'var(--caution)' : 'var(--sub)' }}>{branchText(p.branch)}</td>
                    <td>
                      {mon ? (
                        <MonitorLink state={mon.state} open={() => go({ screen: Screen.Monitors, tab: 'running', id: mon.key })} />
                      ) : (
                        <>
                          <button type="button" class="b b-line b-small" aria-label="Add a monitor" title="Add a monitor" onClick={() => mark(p.url, true)}>
                            <Icon d={ICON.plus} size={12} width={2.2} />
                            <span class="pr-add-text">Add a monitor</span>
                          </button>
                          {p.autoStartWaits && (
                            <span class="sub ellipsis pr-waits" title={`Not started on its own: ${p.autoStartWaits}`}>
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
          {!prs.length && <Empty>{q ? `No PR matches “${q}”.` : 'No PRs here.'}</Empty>}
        </div>
      </section>
      <AttachForm prs={chosen} attach={data.attach} close={() => setMarked(new Set())} onStarted={() => setMarked(new Set())} />
    </div>
  )
}
