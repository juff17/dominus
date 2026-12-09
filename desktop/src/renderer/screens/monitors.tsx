// Monitors: the ones running, your PRs and MRs to attach one to, pipelines
// and their manual gates, and a new log watcher.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { D, act, ago, ask, currentNav, enc, go, home, openAgent, opened, pin, stopMonitor, useApi, useIdempotencyKey, useLive, useNav, useOnce } from '../api.ts'
import { nameOf } from './board.tsx'
import { Empty, Search, Seg, Thumbs, useEscape, usePasted } from '../ui.tsx'
import { fitEffort, modelEfforts } from '../../../../backend/settings/models.ts'

const STATE_GLYPH = { action: '▲', watching: '◉', stale: '◌', ended: '✓' } as const
const STATE_COLOR = { action: 'var(--peach)', watching: 'var(--rose)', stale: 'var(--subtext0)', ended: 'var(--subtext0)' } as const
const KIND = { pr: 'PR', pipe: 'PIPE', logs: 'LOGS', other: 'OTHER' } as const

type Running = { key: string; agentId: string; kind: keyof typeof KIND; group: 'needs' | 'watching' | 'ended'; state: keyof typeof STATE_GLYPH; title: string; target: string; url?: string; forge: string | null; startedAt: number; lastEvent: { line: string; tag: string; at: number } | null; ended: { reason: string; at: number } | null; waits: string[]; handed?: string[]; standIn?: 'left' | 'gone' | 'handed' | null }
type Pr = { forge: 'gh' | 'gl'; host: string; repo: string; number: number; url: string; title: string; draft: boolean; head: string; base: string; pipeline: { state: string; job?: string; done?: number; total?: number }; reviews: { approvedBy?: string[]; required?: number; changes?: boolean; threads?: number }; branch: { state: string; behind: number | null }; mine: boolean; review: boolean; monitorKey: string | null; autoStartWaits?: string | null; reviewAgent: { state: 'started' | 'no-clone' | 'failed'; note: string } | null }
type PrList = { hosts: { forge: string; host: string; at: number; isOk: boolean; why?: string }[]; counts: { mine: number; reviewer: number }; isRefreshing: boolean; attach?: Attach; prs: Pr[] }
type Attach = { model: string; effort: string; watch: { pipeline: boolean; comments: boolean; rebase: boolean; ping: boolean }; until: string; models: string[]; efforts: string[] }
type Gate = { key: string; id: string; kind: string; name: string; stage?: string; env?: string; sha?: string; url?: string; isSkipped?: boolean }
type Pipeline = { key: string; forge: string; project: string; url: string; ref: string; sha?: string; trigger?: string; state: string; stages: { name: string; state: string; done?: number; total?: number }[]; gates: Gate[]; failed?: string; at?: number; isAged?: boolean; pr?: string; prRef?: string }
type PipeList = { hosts: { at: number }[]; isRefreshing: boolean; waiting: number; dismissed: string[]; pipelines: Pipeline[] }
// A skipped gate waits for no one.
const waitingGates = (p: Pipeline): Gate[] => p.gates.filter(g => !g.isSkipped)

const TABS = [
  ['running', 'Running'],
  ['prs', 'PRs'],
  ['pipelines', 'Pipelines'],
  ['logs', '+ Log watcher'],
] as const

export function Monitors() {
  const { route } = useNav()
  const tab = (route.tab as (typeof TABS)[number][0]) ?? 'running'
  const running = useApi<{ monitors: Running[] }>('/v1/monitors')
  const prs = useApi<PrList>('/v1/prs')
  const pipes = useApi<PipeList>('/v1/pipelines')
  const { snapshot } = useLive()
  const live = running.data?.monitors.filter(m => m.group !== 'ended') ?? []
  // dominusd counts them: no skipped gate, no aged pipeline.
  const gates = pipes.data?.waiting ?? 0
  const count = (id: string) => (id === 'running' ? String(live.length) : id === 'prs' ? String(prs.data?.prs.filter(p => p.mine).length ?? '') : id === 'pipelines' ? (gates ? `⏸ ${gates}` : String(pipes.data?.pipelines.filter(p => !p.isAged).length ?? '')) : '')
  const toApprove = snapshot?.counts.proposals ?? 0
  return (
    <main class="main" aria-label="Monitors">
      <header class="head">
        <h1>Monitors</h1>
        {tab === 'pipelines' ? gates > 0 && <span style={{ color: 'var(--peach)' }}>⏸ {gates} waiting for you</span> : toApprove > 0 && <span style={{ color: 'var(--peach)' }}>▲ {toApprove} to approve</span>}
        {tab === 'logs' && <span class="sub">New log watcher</span>}
      </header>
      <nav aria-label="Monitor views" class="tabs">
        {TABS.map(([id, name]) => (
          <button type="button" key={id} class="link tab" aria-current={tab === id ? 'page' : undefined} onClick={() => go({ screen: 'monitors', tab: id })}>
            {name} {count(id) && <span class="pill" style={id === 'pipelines' && gates ? { background: 'rgba(255, 160, 77, 0.16)', color: 'var(--peach)' } : undefined}>{count(id)}</span>}
          </button>
        ))}
      </nav>
      {tab === 'running' && <RunningView list={running.data?.monitors ?? []} sel={route.id} />}
      {tab === 'prs' && <PrsView data={prs.data} reload={prs.reload} />}
      {tab === 'pipelines' && <PipelinesView data={pipes.data} />}
      {tab === 'logs' && <LogsView />}
    </main>
  )
}

function RunningView({ list, sel }: { list: Running[]; sel?: string }) {
  const { snapshot } = useLive()
  // Pinned once shown, as Approvals and Session are: a monitor coming into
  // Needs you, or the one shown ending, never swaps what Stop or Open act on.
  const first = list.find(m => m.group === 'needs') ?? list[0]
  const chosen = sel ? list.find(m => m.key === sel) : first
  useEffect(() => {
    if (!sel && first) pin({ id: first.key })
  }, [sel, first?.key])
  if (!list.length) return <Empty>No monitors running. Attach one to a PR, watch a pipeline, or start a log watcher.</Empty>
  const groups = [
    ['needs', '▲ NEEDS YOU', 'var(--peach)'],
    ['watching', '◉ WATCHING', 'var(--rose)'],
    ['ended', '✓ ENDED', 'var(--subtext0)'],
  ] as const
  const agent = snapshot?.agents.find(a => a.id === chosen?.agentId)
  const mon = agent?.monitors.find(m => m.key === chosen?.key)
  const waits = (snapshot?.proposals ?? []).filter(p => chosen?.waits.includes(p.id))
  const handed = (snapshot?.handed ?? []).filter(p => chosen?.handed?.includes(p.id))
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16 }}>
      <section class="stack" aria-label="Running monitors" style={{ width: 'clamp(260px, 34%, 420px)', flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 14, overflow: 'auto' }}>
        {groups.map(([g, name, color]) => {
          const rows = list.filter(m => m.group === g)
          if (!rows.length) return null
          return (
            <div key={g} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <h2 style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.06em', color, padding: '0 8px' }}>{name}</h2>
              {rows.map(m => (
                <button type="button" key={m.key} class={`link row ${m.key === chosen?.key ? 'sel' : ''}`} aria-current={m.key === chosen?.key ? 'page' : undefined} data-monitor={m.key} onClick={() => go({ screen: 'monitors', tab: 'running', id: m.key })} style={{ display: 'grid', gridTemplateColumns: '18px 46px minmax(0,1fr) auto', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 8 }}>
                  <span style={{ color: STATE_COLOR[m.state] }}>{STATE_GLYPH[m.state]}</span>
                  {/* Its own width: stretched to the grid column, the pill
                      ran past its text. */}
                  <span class="kind" style={{ justifySelf: 'start' }}>
                    {KIND[m.kind]}
                  </span>
                  <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                    <span class="ellipsis" style={{ fontWeight: 600 }}>
                      {m.target || m.title}
                    </span>
                    <span class="ellipsis sub" style={{ fontSize: 11.5 }}>
                      {m.ended ? m.ended.reason : (m.lastEvent?.line ?? '')}
                    </span>
                  </span>
                  <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', fontSize: 11 }}>
                    <span class="sub">{ago(m.lastEvent?.at ?? m.startedAt)}</span>
                    {m.waits.length > 0 && <span style={{ color: 'var(--peach)' }}>▲ {m.waits.length} to approve</span>}
                  </span>
                </button>
              ))}
            </div>
          )
        })}
      </section>
      {!chosen && sel && <Empty>That monitor has gone. Pick another on the left.</Empty>}
      {chosen && (
        <aside class="stack" aria-label="Selected monitor" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16, padding: 16, borderRadius: 12, background: 'var(--mantle)', overflow: 'auto' }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
            <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span class="kind">{KIND[chosen.kind]}</span>
                <span class="sub mono" style={{ fontSize: 12 }}>
                  {chosen.target}
                </span>
              </span>
              <h2 style={{ fontSize: 17 }}>{mon?.description ?? chosen.title}</h2>
              {agent && (
                <span class="sub" style={{ fontSize: 12 }}>
                  {agent.branch ? `${agent.branch} · ` : ''}⑂ {home(agent.cwd)}
                </span>
              )}
            </div>
            {agent && (
              <button type="button" class="b b-accent" onClick={() => openAgent(agent)}>
                Open session
              </button>
            )}
            {chosen.url && (
              <button type="button" class="b b-line" onClick={() => void D().open.url(chosen.url as string).then(opened)}>
                {chosen.kind === 'pr' ? 'PR ↗' : 'Open ↗'}
              </button>
            )}
            {chosen.group !== 'ended' && !chosen.standIn && (
              <button type="button" class="b b-danger" onClick={() => void stopMonitor({ key: chosen.key, description: mon?.description ?? chosen.title }, agent ? nameOf(agent) : chosen.title)}>
                Stop
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 12.5 }}>
            {agent?.model && (
              <span>
                <span class="sub">model</span> {agent.model}
              </span>
            )}
            {mon?.kind && (
              <span>
                <span class="sub">kind</span> {mon.kind}
              </span>
            )}
            <span>
              <span class="sub">age</span> {ago(chosen.startedAt)}
            </span>
            {chosen.ended && (
              <span>
                <span class="sub">ended</span> {chosen.ended.reason}
              </span>
            )}
          </div>
          {waits.length > 0 && (
            <section aria-label="Waiting for you" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <h3 style={{ fontSize: 13 }}>Waiting for you · {waits.length}</h3>
              {waits.map(p => (
                <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'rgba(255, 160, 77, 0.07)', border: '1px solid rgba(255, 160, 77, 0.35)' }}>
                  <span style={{ color: 'var(--peach)', fontWeight: 700 }}>▲</span>
                  <span class="grow">
                    <b>{p.title}</b> <span class="sub">· {ago(p.at)} ago</span>
                  </span>
                  <button type="button" class="b b-accent" onClick={() => go({ screen: 'approvals', id: p.id })}>
                    Review
                  </button>
                </div>
              ))}
            </section>
          )}
          {handed.length > 0 && (
            <section aria-label="Handed back" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <h3 style={{ fontSize: 13 }}>Handed back · {handed.length}</h3>
              {handed.map(p => (
                <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'var(--surface0)' }}>
                  <span class="sub">↩</span>
                  <span class="grow">
                    <b>{p.title}</b> <span class="sub">· approved, the session does it now</span>
                  </span>
                </div>
              ))}
            </section>
          )}
          <section aria-label="Events" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h3 style={{ fontSize: 13 }}>Events</h3>
            {mon?.event || chosen.lastEvent ? (
              <div style={{ display: 'grid', gridTemplateColumns: '70px minmax(0,1fr)', gap: 10, fontSize: 12.5 }}>
                <span class="sub">{ago((mon?.event ?? chosen.lastEvent)?.at)} ago</span>
                <span>
                  <span class="mono sub">[{(mon?.event ?? chosen.lastEvent)?.tag}]</span> {(mon?.event ?? chosen.lastEvent)?.line}
                </span>
              </div>
            ) : (
              <span class="sub">Nothing yet.</span>
            )}
          </section>
        </aside>
      )}
    </div>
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

function PrsView({ data, reload }: { data: PrList | null; reload: () => void }) {
  const { snapshot } = useLive()
  const [busy, once] = useOnce()
  const keyOf = useIdempotencyKey()
  const [whose, setWhose] = useState<'mine' | 'reviewer'>('mine')
  const [q, setQ] = useState('')
  const [marked, setMarked] = useState<Set<string>>(new Set())
  // Escape closes the attach drawer, as its × does.
  useEscape(() => setMarked(m => (m.size ? new Set() : m)))
  const [watch, setWatch] = useState({ pipeline: true, comments: true, rebase: true, ping: false })
  const [until, setUntil] = useState<'merged' | 'pipeline' | '8h' | '24h'>('merged')
  const [model, setModel] = useState('sonnet')
  const [effort, setEffort] = useState('medium')
  const [brief, setBrief] = useState('')
  // The drawer starts as Settings › Monitors says: dominusd sends the defaults and the choices with the list.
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
  if (!data) return <Empty>Reading your PRs and MRs…</Empty>
  const ql = q.toLowerCase()
  const prs = data.prs.filter(p => (whose === 'mine' ? p.mine : p.review) && (!ql || `${p.repo} ${p.number} ${p.title} ${p.head}`.toLowerCase().includes(ql)))
  const fetched = Math.max(0, ...data.hosts.map(h => h.at))
  // A PR another client attached a monitor to since you marked it isn't
  // sent again: a second babysitter would start on it.
  const chosen = data.prs.filter(p => marked.has(p.url) && !p.monitorKey)
  const mark = (url: string, on: boolean) => setMarked(m => (on ? new Set([...m, url]) : new Set([...m].filter(x => x !== url))))
  const refresh = async () => {
    await act('POST', '/v1/prs/refresh')
    reload()
  }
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
      <section aria-label="Your PRs and MRs" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Seg label="Whose" value={whose} options={['mine', 'reviewer'] as const} names={{ mine: `Mine ${data.counts.mine}`, reviewer: `Reviewer ${data.counts.reviewer}` }} onChange={setWhose} />
          <Search label="Filter PRs" placeholder="Filter" value={q} onInput={setQ} width={220} />
          <span class="grow" />
          {data.hosts.filter(h => !h.isOk).map(h => (
            <span key={h.host} class="banner" style={{ padding: '2px 8px', fontSize: 12 }}>
              {h.host}: {h.why ?? 'not read'}
            </span>
          ))}
          <span class="sub" style={{ fontSize: 12 }}>
            {data.isRefreshing ? 'fetching…' : fetched ? `fetched ${ago(fetched)} ago` : ''}
          </span>
          <button type="button" class="b b-line" onClick={() => void refresh()}>
            Refresh
          </button>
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
                const ref = `${p.repo} ${p.forge === 'gl' ? '!' : '#'}${p.number}`
                const mon = p.monitorKey ? snapshot?.agents.flatMap(a => a.monitors).find(m => m.key === p.monitorKey) : null
                return (
                  <tr key={p.url} data-pr={p.url} style={{ background: marked.has(p.url) ? 'rgba(95, 204, 169, 0.07)' : undefined, opacity: p.draft ? 0.55 : 1 }}>
                    <td>
                      <input type="checkbox" aria-label={`Mark ${ref}`} disabled={!!p.monitorKey} checked={marked.has(p.url)} onChange={e => mark(p.url, (e.target as HTMLInputElement).checked)} />
                    </td>
                    {/* The ref over its title, the title wrapping, Pipeline and
                        Reviews cutting their text: so the Monitor
                        column stays on screen beside the attach drawer and in
                        a small window. */}
                    <td style={{ whiteSpace: 'normal', minWidth: 170 }}>
                      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span class="kind">{p.forge}</span>
                        <button type="button" class="link mono" style={{ fontSize: 12 }} onClick={() => void D().open.url(p.url).then(opened)}>
                          {ref}
                        </button>
                      </span>
                      <span style={{ display: 'block', marginTop: 2 }}>{p.title}</span>
                      {/* The review agent Settings › PRs starts on its own, or why none did. */}
                      {p.reviewAgent && (
                        <span class="sub" style={{ display: 'block', marginTop: 2, fontSize: 12, color: p.reviewAgent.state === 'started' ? 'var(--patina)' : 'var(--yellow)' }}>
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
                    <td style={{ color: mon ? (mon.state === 'action' ? 'var(--peach)' : 'var(--rose)') : 'var(--patina)' }}>
                      {mon ? (
                        <button type="button" class="link" onClick={() => go({ screen: 'monitors', tab: 'running', id: mon.key })}>{mon.state === 'action' ? '▲ needs you' : mon.state === 'stale' ? '◌ stale' : '◉ watching'}</button>
                      ) : (
                        <>
                          <button type="button" class="link" onClick={() => mark(p.url, true)}>+ attach</button>
                          {/* Why Settings' auto-start hasn't started one yet. */}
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
          {!prs.length && <Empty>No PRs or MRs here.</Empty>}
        </div>
      </section>
      {chosen.length > 0 && (
        <aside aria-label="Attach a monitor" class="drawer" style={{ width: 340, borderRadius: 12, border: '1px solid var(--surface0)' }}>
          <header style={{ display: 'flex', alignItems: 'center', padding: '14px 16px', borderBottom: '1px solid var(--surface0)' }}>
            <h2 class="grow" style={{ fontSize: 15 }}>
              Attach to {chosen.length} PR{chosen.length > 1 ? 's' : ''}
            </h2>
            <button type="button" class="icon-btn" aria-label="Close" onClick={() => setMarked(new Set())}>
              ×
            </button>
          </header>
          <div class="stack" style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: 16, overflow: 'auto' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {chosen.map(p => (
                <div key={p.url} style={{ display: 'flex', flexDirection: 'column', padding: '6px 8px', borderRadius: 8, background: 'var(--base)' }}>
                  <span class="mono" style={{ fontSize: 12 }}>
                    {p.forge} {p.repo} {p.forge === 'gl' ? '!' : '#'}
                    {p.number}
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
              <Seg label="Until" value={until} options={['merged', 'pipeline', '8h', '24h'] as const} names={{ pipeline: 'passes' }} onChange={setUntil} />
              <span class="lbl">Model</span>
              <Seg label="Model" value={model} options={attach?.models ?? [model]} onChange={m => (setModel(m), setEffort(e => fitEffort(m, e)))} />
              <span class="lbl">Effort</span>
              <Seg label="Effort" value={effort} options={modelEfforts(attach?.efforts ?? [effort], model)} onChange={setEffort} />
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span class="lbl">Brief (optional)</span>
              <textarea class="textarea" rows={3} placeholder="Anything the babysitter should know." value={brief} onInput={e => setBrief((e.target as HTMLTextAreaElement).value)} />
            </label>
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

const STAGE: Record<string, [string, string, string]> = {
  passed: ['✓', 'var(--green)', 'rgba(166, 227, 95, 0.12)'],
  success: ['✓', 'var(--green)', 'rgba(166, 227, 95, 0.12)'],
  failed: ['✗', 'var(--red)', 'rgba(242, 100, 126, 0.14)'],
  running: ['◐', 'var(--blue)', 'rgba(134, 175, 226, 0.14)'],
  manual: ['⏸', 'var(--peach)', 'rgba(255, 160, 77, 0.16)'],
  pending: ['○', 'var(--subtext0)', '#1d2120'],
  canceled: ['⊘', 'var(--overlay1)', '#1d2120'],
  skipped: ['⊘', 'var(--overlay1)', '#1d2120'],
}
const stageOf = (s: string) => STAGE[s] ?? ['·', 'var(--subtext0)', '#1d2120']

function PipelinesView({ data }: { data: PipeList | null }) {
  const [busy, once] = useOnce()
  const keyOf = useIdempotencyKey()
  const [q, setQ] = useState('')
  // Settings › Monitors' "pipelines from PR monitors", which says whether
  // dominusd reads those at all: not this window's own.
  const settings = useApi<{ sections: { rows: { key?: string; value?: unknown }[] }[] }>('/v1/settings')
  const fromPrs = settings.data?.sections.flatMap(x => x.rows).find(r => r.key === 'monitors.pipelines.fromPrs')?.value !== false
  const setFromPrs = (on: boolean) => void act('PATCH', '/v1/settings', { 'monitors.pipelines.fromPrs': on })
  // What this window hid, newest last, for Undo: hiding is dominusd's
  // dismiss, so it stays hidden.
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
  const shown = data.pipelines.filter(p => !p.isAged && (fromPrs || !p.pr) && (!ql || `${p.project} ${p.ref} ${p.stages.map(s => s.name).join(' ')} ${p.gates.map(g => `${g.name} ${g.env ?? ''}`).join(' ')}`.toLowerCase().includes(ql)))
  const groups: [string, Pipeline[]][] = [
    ['NOT FROM A PR', shown.filter(p => !p.pr)],
    ['FROM WATCHED PRS', shown.filter(p => p.pr)],
  ]
  const fetched = Math.max(0, ...data.hosts.map(h => h.at))
  const watchStart = async () => {
    const start = { target: link.trim() }
    const res = await once(() => act('POST', '/v1/monitors/pipeline', start, keyOf(start)))
    if (res?.isOk) setLink('')
  }
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Search label="Filter pipelines" placeholder="Project, ref, job, environment" value={q} onInput={setQ} width={280} />
        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={fromPrs} onChange={e => setFromPrs((e.target as HTMLInputElement).checked)} style={{ accentColor: 'var(--patina)' }} />
          From PR monitors
        </label>
        <span class="grow" />
        {hidden.length > 0 && (
          <span class="sub" style={{ fontSize: 12 }}>
            {hidden.length} hidden ·{' '}
            <button type="button" class="link" style={{ color: 'var(--patina)' }} onClick={undo}>
              Undo last
            </button>
          </span>
        )}
        <span class="sub" style={{ fontSize: 12 }}>
          {data.isRefreshing ? 'fetching…' : fetched ? `fetched ${ago(fetched)} ago` : ''}
        </span>
        <button type="button" class="b b-line" onClick={() => void act('POST', '/v1/prs/refresh')}>
          Refresh
        </button>
      </div>
      <div class="stack" style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        {groups.map(([name, rows]) =>
          rows.length ? (
            <section key={name} aria-label={name} style={{ display: 'flex', flexDirection: 'column', flexShrink: 0, gap: 8 }}>
              <h2 class="sub" style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.06em' }}>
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
                        {p.prRef ?? p.ref}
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
                      {p.pr ? `via ${p.prRef ?? 'PR'}` : ''}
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
        {!shown.length && <Empty>No pipelines to show.</Empty>}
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

type Sources = { folder: string; sources: { id: 'docker' | 'kubernetes' | 'elastic'; isAvailable: boolean; blockedBy: string | null }[]; envs: string[]; protectedEnvs: string[]; levels: string[]; fors: string[]; models: string[]; efforts: string[]; defaults: { level: string; for: string; model: string; effort: string } }
const SOURCE_NAME = { docker: 'Docker', kubernetes: 'Kubernetes', elastic: 'Elastic' }
// Local logs are Docker's; every other environment's are a cluster's or
// Elastic's. No environment yet
// rules nothing out.
const fitsEnv = (env: string, source: string) => !env || (env === 'local' ? source === 'docker' : source !== 'docker')

function LogsView() {
  const { snapshot } = useLive()
  const [busy, once] = useOnce()
  const keyOf = useIdempotencyKey()
  const folders = useApi<{ folders: { path: string }[] }>('/v1/folders?limit=8')
  const [folder, setFolder] = useState('')
  useEffect(() => {
    if (!folder) setFolder(snapshot?.agents.find(a => !a.isWatcher)?.cwd ?? folders.data?.folders[0]?.path ?? '')
  }, [folders.data, snapshot])
  const [draft, setDraft] = useState<string | null>(null)
  const src = useApi<Sources>(folder ? `/v1/logs/sources?folder=${enc(folder)}` : null)
  const [env, setEnv] = useState('')
  const [source, setSource] = useState<Sources['sources'][number]['id'] | ''>('')
  const [watchFor, setWatchFor] = useState('')
  const { images, paste, remove } = usePasted('agent')
  const [level, setLevel] = useState('')
  const [forTime, setFor] = useState('')
  const [model, setModel] = useState('')
  const [effort, setEffort] = useState('')
  const d = src.data
  useEffect(() => {
    if (!d) return
    setLevel(l => l || d.defaults.level)
    setFor(f => f || d.defaults.for)
    setModel(m => m || d.defaults.model)
    setEffort(e => e || d.defaults.effort)
    // Only one that can read the environment chosen: docker is never
    // blocked, and would win for staging otherwise.
    setSource(s => (s && d.sources.find(x => x.id === s)?.isAvailable && fitsEnv(env, s) ? s : (d.sources.find(x => x.isAvailable && fitsEnv(env, x.id))?.id ?? '')))
  }, [d])
  const preview = useMemo(() => ['/log-watcher watch', `Environment: ${env || '—'}`, `Source: ${source ? SOURCE_NAME[source] : '—'}`, `Folder: ${home(folder)}`, `Level: ${level}`, `For: ${forTime}`, '', 'Watch for:', watchFor || '—'].join('\n'), [env, source, folder, level, forTime, watchFor])
  if (!d) return <Empty>Reading where logs can come from…</Empty>
  // A choice of environment keeps the source only
  // if it can read that environment, else takes the first one that can.
  const pickEnv = (e: string) => {
    setEnv(e)
    if (!source || !fitsEnv(e, source)) setSource(d.sources.find(x => x.isAvailable && fitsEnv(e, x.id))?.id ?? '')
  }
  const start = async () => {
    const isProtected = d.protectedEnvs.includes(env)
    if (isProtected && !(await ask(`${env} is protected. Watch its logs anyway?`, 'Watch anyway'))) return
    const start = { env, source, folder, level, for: forTime, watchFor, model, effort, isProtected, images: images.map(({ path }, i) => ({ n: i + 1, path })) }
    const res = await once(() => act('POST', '/v1/monitors/logs', start, keyOf(start)))
    // To Running only if you're still on Logs: the start can take a while.
    if (res?.isOk && currentNav().route.screen === 'monitors' && currentNav().route.tab === 'logs') go({ screen: 'monitors', tab: 'running' })
  }
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16, overflow: 'auto' }}>
      <form aria-label="New log watcher" onSubmit={e => e.preventDefault()} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span class="lbl">Folder</span>
          {/* Kept as typed while you type (onInput); every snapshot redraws this
              screen, and a value set only on blur was put back under the caret. */}
          <input aria-label="Folder" class="field mono" value={draft ?? home(folder)} onInput={e => setDraft((e.target as HTMLInputElement).value)} onBlur={() => draft !== null && (setFolder(draft), setDraft(null))} style={{ outline: 'none', fontSize: 12.5 }} />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span class="lbl">Environment</span>
          <div role="radiogroup" aria-label="Environment" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {d.envs.map(e => {
              const on = e === env
              const prot = d.protectedEnvs.includes(e)
              return (
                // biome-ignore lint/a11y/useSemanticElements: a segmented control: buttons with role radio, as WAI-ARIA describes, styled as one bar
                <button type="button" key={e} role="radio" aria-checked={on} onClick={() => pickEnv(e)} class="mono" style={{ height: 28, padding: '0 12px', borderRadius: 999, border: `1px solid ${on ? 'var(--patina)' : prot ? 'rgba(242, 100, 126, 0.6)' : 'var(--surface1)'}`, background: on ? 'rgba(95, 204, 169, 0.14)' : 'transparent', color: on ? 'var(--patina)' : prot ? 'var(--red)' : 'var(--text)', fontSize: 12 }}>
                  {e}
                </button>
              )
            })}
          </div>
          <span class="sub" style={{ fontSize: 12 }}>
            From Settings › Monitors › Environments. Red ones are protected and ask once more.
          </span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span class="lbl">Source</span>
          <div role="radiogroup" aria-label="Source" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {d.sources.map(s => {
              const on = s.id === source
              const fits = fitsEnv(env, s.id)
              return (
                // biome-ignore lint/a11y/useSemanticElements: a segmented control: buttons with role radio, as WAI-ARIA describes, styled as one bar
                <button type="button" key={s.id} role="radio" aria-checked={on} disabled={!s.isAvailable || !fits} onClick={() => setSource(s.id)} style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, padding: '10px 14px', borderRadius: 10, minWidth: 180, border: `1px solid ${on ? 'var(--patina)' : 'var(--surface0)'}`, background: on ? 'rgba(95, 204, 169, 0.10)' : 'var(--mantle)', textAlign: 'left' }}>
                  <b>{SOURCE_NAME[s.id]}</b>
                  <span class="sub" style={{ fontSize: 11.5 }}>
                    {!s.isAvailable ? `no ${s.blockedBy}` : fits ? 'available' : env === 'local' ? 'not for local' : 'local only'}
                  </span>
                </button>
              )
            })}
          </div>
          <span class="sub" style={{ fontSize: 12 }}>
            Only files are read to decide this. Nothing reaches a cluster or Elastic until it starts.
          </span>
        </div>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span class="lbl">
            Watch for <span class="muted">· required</span>
          </span>
          <textarea
            class="textarea"
            rows={4}
            aria-label="Watch for"
            value={watchFor}
            onInput={e => setWatchFor((e.target as HTMLTextAreaElement).value)}
            onPaste={e => void paste(e)}
          />
          <Thumbs images={images} remove={remove} />
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: '70px 1fr', gap: '12px 14px', alignItems: 'center' }}>
          <span class="lbl">Level</span>
          <Seg label="Level" value={level} options={d.levels} names={{ error: 'errors only', warn: 'warn and up', info: 'info and up' }} onChange={setLevel} />
          <span class="lbl">For</span>
          <Seg label="For" value={forTime} options={d.fors} onChange={setFor} />
          <span class="lbl">Model</span>
          <Seg label="Model" value={model} options={d?.models ?? [model]} onChange={m => (setModel(m), setEffort(e => fitEffort(m, e)))} />
          <span class="lbl">Effort</span>
          <Seg label="Effort" value={effort} options={modelEfforts(d?.efforts ?? [effort], model)} onChange={setEffort} />
        </div>
      </form>
      <aside aria-label="What starts" style={{ width: 340, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 10, padding: 16, borderRadius: 12, background: 'var(--mantle)', alignSelf: 'flex-start' }}>
        <h2 style={{ fontSize: 15 }}>What starts</h2>
        <span class="sub" style={{ fontSize: 12 }}>
          A background log-watcher, read-only, in this folder.
        </span>
        <pre class="mono" style={{ margin: 0, padding: 12, borderRadius: 8, background: 'var(--crust)', fontSize: 11.5, lineHeight: '17px', whiteSpace: 'pre-wrap', color: 'var(--subtext0)' }}>
          {preview}
        </pre>
        <button type="button" class="b b-fill b-big" disabled={busy || !env || !source || !watchFor.trim()} onClick={() => void start()}>
          Start watching
        </button>
      </aside>
    </div>
  )
}
