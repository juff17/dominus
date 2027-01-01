import { memo } from 'preact/compat'
import { useState } from 'preact/hooks'
import { useSteady, useSync } from '../effects.ts'
import { MonitorState, ReviewAgentState, Screen, Whose, go, useLive, useNav } from '../api.ts'
import { actOn, useGotCurrent } from '../endpoints.ts'
import type { Pipeline, Pr, PrList } from '../../../../backend/services/monitors/api.ts'
import { Ago, Badge, Check, Ink, Tabs, Tag } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { useSameList } from '../samelist.ts'
import { STATE, Tone } from '../states.ts'
import { ICON, Icon, Marked } from '../icons.tsx'
import { Empty, Search, Seg, useEscape } from '../ui.tsx'
import { HostBanner, forgeName } from './logins.tsx'
import { prRef } from '../../../../backend/core/pr-label.ts'
import { AttachForm, attachFrom } from './monitor-attach.tsx'
import { pipesOfPr } from './pipe-act-model.ts'
import { PipeAct, PipeText } from './pipe-status.tsx'
import { PipelinesTab } from './pipelines-tab.tsx'
import { PopPageButton } from './popout.tsx'
import { RunningView } from './running.tsx'
import { runningOf } from './running-model.ts'
import { tallyOfPr } from './wheel-model.ts'
import { OpenIcon, Wheel } from './wheel.tsx'
import { Button, IconButton } from '../button.tsx'
import { countOf } from '../fold.ts'
import { PageTools } from '../pagetools.tsx'

const TABS = [
  ['running', 'Running'],
  ['prs', 'PRs'],
  ['pipelines', 'Pipelines'],
] as const

export function Monitors() {
  const { route } = useNav()
  const tab = (route.tab as (typeof TABS)[number][0]) ?? 'running'
  const running = useGotCurrent('GET /v1/monitors')
  const prs = useGotCurrent('GET /v1/prs')
  const pipes = useGotCurrent('GET /v1/pipelines')
  const { snapshot } = useLive()
  const live = runningOf(running.data?.monitors ?? [])
  const gates = pipes.data?.waiting ?? 0
  const counts = {
    running: running.data ? live.length : undefined,
    prs: prs.data?.prs.filter(p => p.mine).length,
    pipelines: gates || pipes.data?.pipelines.filter(p => !p.isAged).length,
  }
  const toApprove = snapshot?.proposals.length ?? 0
  const fetched = Math.max(0, ...(prs.data?.hosts ?? []).map(h => h.at), ...(pipes.data?.hosts ?? []).map(h => h.at))
  const isRefreshing = prs.data?.isRefreshing || pipes.data?.isRefreshing
  const refresh = () => actOn('POST /v1/prs/refresh')
  return (
    <main class="main" aria-label="Monitors">
      <PageTools>
        {tab === 'pipelines' ? gates > 0 && <Badge tone={Tone.Warn} mark="⏸">{countOf(gates)} {gates === 1 ? 'job waits' : 'jobs wait'} for you</Badge> : toApprove > 0 && <Badge tone={Tone.Warn} mark="▲">{countOf(toApprove)} to approve</Badge>}
        <span class="grow" />
        <span class="sub read-at">
          {isRefreshing ? (
            'reading…'
          ) : fetched ? (
            <>
              read <Ago at={fetched} /> ago
            </>
          ) : null}
          <IconButton icon={ICON.refresh} label="Refresh" disabled={Boolean(isRefreshing)} onClick={() => void refresh()} />
        </span>
        <PopPageButton page="monitors" />
      </PageTools>
      <Tabs label="Monitor views" at={tab} tabs={TABS.map(([id, name]) => ({ id, name, count: counts[id], tone: id === 'pipelines' && gates ? Tone.Warn : undefined }))} onPick={id => go({ screen: Screen.Monitors, tab: id })} />
      {tab === 'running' && (running.data ? <RunningView list={running.data.monitors} sel={route.id} /> : running.error ? <ReadError what="the monitors" why={running.error} /> : <Empty>Reading the monitors…</Empty>)}
      {tab === 'prs' && <PrsView data={prs.data} error={prs.error} confirmed={prs.confirmed} pipes={pipes.data?.pipelines ?? NO_PIPES} />}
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
  const own = pipesOfPr(pipes, p)
  return (
    <span class="pr-pipe">
      <Wheel tally={tally} />
      <PipeText tally={tally} pipes={own} />
      <PipeAct tally={tally} pipes={own} prUrl={p.url} />
    </span>
  )
}

function MonitorLink({ state, open }: { state: MonitorState; open: () => void }) {
  const look = state === MonitorState.Action ? STATE.needs : state === MonitorState.Stale ? STATE.stale : STATE.watching
  return (
    <button type="button" class="link" onClick={open}>
      <Badge look={look} />
    </button>
  )
}

type PrRowProps = { p: Pr; pipes: readonly Pipeline[]; monitor: MonitorState | undefined; isMarked: boolean; mark: (url: string, on: boolean) => void }
const PrRow = memo(({ p, pipes, monitor, isMarked, mark }: PrRowProps) => {
  const ref = `${p.repo} ${prRef(p.forge, p.number)}`
  return (
    <tr data-pr={p.url} class={[isMarked && 'marked', p.draft && 'draft'].filter(Boolean).join(' ') || undefined}>
      <td>
        <Check label={`Mark ${ref}`} disabled={!!p.monitorKey} on={isMarked} onChange={on => mark(p.url, on)} />
      </td>
      <td class="pr-cell">
        <span class="pr-ref">
          <Tag>{forgeName(p.forge)}</Tag>
          <span class="mono">{ref}</span>
          <OpenIcon url={p.url} label={`Open ${ref}`} />
        </span>
        <span>{p.title}</span>
        {p.reviewAgent && (
          <Ink class="pr-note" tone={p.reviewAgent.state === ReviewAgentState.Started ? Tone.Quiet : Tone.Warn}>
            {p.reviewAgent.note}
          </Ink>
        )}
      </td>
      <td>
        <PrPipeline p={p} pipes={pipes} />
      </td>
      <td class="sub ellipsis pr-reviews" title={reviewText(p.reviews)}>
        {reviewText(p.reviews)}
      </td>
      <Ink as="td" tone={p.branch.state === 'conflict' ? Tone.Danger : p.branch.state === 'behind' ? Tone.Caution : Tone.Quiet}><Marked>{branchText(p.branch)}</Marked></Ink>
      <td>
        {monitor ? (
          <MonitorLink state={monitor} open={() => go({ screen: Screen.Monitors, tab: 'running', id: p.monitorKey ?? undefined })} />
        ) : (
          <>
            <Button size="small" aria-label="Add a monitor" title="Add a monitor" onClick={() => mark(p.url, true)}>
              <Icon d={ICON.plus} size={12} width={2.2} />
              <span class="pr-add-text">Add a monitor</span>
            </Button>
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
})

const NONE: readonly Pr[] = []
const NO_PIPES: readonly Pipeline[] = []

const form = attachFrom('monitors')
const markedNow = (): ReadonlySet<string> => new Set(form.picks().marked)

function PrsView({ data, error, confirmed, pipes }: { data: PrList | null; error: string | null; confirmed: () => Promise<PrList | null>; pipes: readonly Pipeline[] }) {
  const { snapshot } = useLive()
  const [whose, setWhose] = useState<Whose>('mine')
  const [q, setQ] = useState('')
  form.useChanges()
  useSync(() => form.leave, [])
  const marked = markedNow()
  const setMarked = (urls: Iterable<string>) => form.pick({ marked: [...urls] })
  const unmark = (urls: readonly string[]) => setMarked([...markedNow()].filter(x => !urls.includes(x)))
  useEscape(() => marked.size && setMarked([]))
  const mark = useSteady((url: string, on: boolean) => (on ? setMarked(new Set([...markedNow(), url])) : unmark([url])))
  const all = useSameList(data?.prs ?? NONE, p => p.url)
  if (!data) return error ? <ReadError what="your PRs" why={error} /> : <Empty>Reading your PRs…</Empty>
  const ql = q.toLowerCase()
  const prs = all.filter(p => (whose === Whose.Mine ? p.mine : p.review) && (!ql || `${p.repo} ${p.number} ${p.title} ${p.head}`.toLowerCase().includes(ql)))
  const free = prs.filter(p => !p.monitorKey)
  const chosen = all.filter(p => marked.has(p.url) && !p.monitorKey)
  const unread = data.hosts.filter(h => !h.isOk || h.isPartial)
  const states = new Map(snapshot?.agents.flatMap(a => a.monitors.map(m => [m.key, m.state] as const)))
  return (
    <div class="prs">
      <section aria-label="Your PRs">
        <div class="prs-bar">
          <Seg label="Whose" value={whose} options={[Whose.Mine, Whose.Reviewer] as const} names={{ mine: `Mine ${countOf(data.counts.mine)}`, reviewer: `Reviewer ${countOf(data.counts.reviewer)}` }} onChange={setWhose} />
          <Search label="Filter PRs" value={q} onInput={setQ} width={220} />
          <span class="grow" />
          {unread.length > 0 && <span class="sub">This list may be incomplete.</span>}
          {unread.map(h => (
            <HostBanner key={h.host} h={h} after={() => void actOn('POST /v1/prs/refresh')} />
          ))}
        </div>
        <div class="prs-table">
          <table class="grid" aria-label="PRs">
            <thead>
              <tr>
                <th>
                  <Check label="Mark all" disabled={!free.length} on={free.length > 0 && free.every(p => marked.has(p.url))} onChange={on => setMarked(on ? free.map(p => p.url) : [])} />
                </th>
                <th>PR</th>
                <th>Pipeline</th>
                <th>Reviews</th>
                <th>Branch</th>
                <th>Monitor</th>
              </tr>
            </thead>
            <tbody>
              {prs.map(p => (
                <PrRow key={p.url} p={p} pipes={pipes} monitor={p.monitorKey ? states.get(p.monitorKey) : undefined} isMarked={marked.has(p.url)} mark={mark} />
              ))}
            </tbody>
          </table>
          {!prs.length && <Empty>{q ? `No PR matches “${q}”.` : 'No PRs here.'}</Empty>}
        </div>
      </section>
      <AttachForm form={form} prs={chosen} read={{ data, confirmed }} close={() => setMarked([])} onStarted={unmark} />
    </div>
  )
}
