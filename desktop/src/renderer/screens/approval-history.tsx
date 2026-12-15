import { useEffect, useRef, useState } from 'preact/hooks'
import { D, type PastAgent, enc, go, openAgent, opened, useApi, useLive, useNav, useSetting } from '../api.ts'
import { Empty, Search, Seg } from '../ui.tsx'
import { orderOf } from '../worknames.ts'
import { type ApprovalPage, type Outcome, type Row, type SettledApproval, eventKey, historyRows, resultOf, verdictOf, whenOf } from './approval-history-model.ts'

const PAGE = 500
const SEARCH_MS = 200

const LOOK: Record<Outcome, { glyph: string; color: string; wash: string; name: string }> = {
  done: { glyph: '✓', color: 'var(--green)', wash: 'rgba(166, 227, 95, 0.14)', name: 'done' },
  rejected: { glyph: '✕', color: 'var(--subtext1)', wash: 'var(--surface0)', name: 'rejected' },
  failed: { glyph: '!', color: 'var(--red)', wash: 'rgba(242, 100, 126, 0.14)', name: 'failed' },
  handed: { glyph: '↩', color: 'var(--sky)', wash: 'rgba(143, 211, 234, 0.14)', name: 'handed back' },
}

export function ApprovalsHead({ tab, children }: { tab: 'waiting' | 'history'; children?: string }) {
  const { snapshot } = useLive()
  const { data } = useApi<ApprovalPage>('/v1/approval-history?limit=1')
  const waiting = snapshot?.counts.proposals ?? 0
  return (
    <>
      <h1 style={{ margin: '0 6px 4px' }}>Approvals</h1>
      <Seg
        label="Show"
        value={tab}
        options={['waiting', 'history'] as const}
        names={{ waiting: `Waiting ${waiting}`, history: data ? `History ${data.total}` : 'History' }}
        onChange={v => void go({ screen: 'approvals', ...(v === 'history' ? { tab: 'history' } : {}) })}
      />
      {children && (
        <span class="sub" style={{ margin: '0 6px', fontSize: 12 }}>
          {children}
        </span>
      )}
    </>
  )
}

function useDebounced(value: string): string {
  const [late, setLate] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setLate(value), SEARCH_MS)
    return () => clearTimeout(timer)
  }, [value])
  return late
}

export function ApprovalHistory() {
  const { route } = useNav()
  const [q, setQ] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const needle = useDebounced(q.trim())
  const { data, error } = useApi<ApprovalPage>(`/v1/approval-history?limit=${limit}${needle ? `&q=${enc(needle)}` : ''}`)
  const last = useRef<ApprovalPage | null>(null)
  if (data) last.current = data
  const page = data ?? last.current
  const order = orderOf(useSetting('approvals.groupBy'))
  const list = historyRows(page?.approvals ?? [], order)
  const chosen = list.find(r => r.key === route.id) ?? list[0]
  return (
    <div class="page">
      <aside class="side" aria-label="Approvals history" style={{ width: 300, padding: '18px 12px' }}>
        <ApprovalsHead tab="history" />
        <Search label="Search history" placeholder="Search PR, ticket, agent or text" value={q} onInput={setQ} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {list.map(r => (
            <HistoryRow key={r.key} r={r} isOn={r.key === chosen?.key} />
          ))}
        </div>
        {page && page.total > page.approvals.length && (
          <button type="button" class="link more-btn" onClick={() => setLimit(n => n + PAGE)}>
            Show older
          </button>
        )}
      </aside>
      {chosen ? (
        <WorkTimeline key={chosen.key} row={chosen} isSearch={needle !== ''} />
      ) : (
        <Empty>{error ?? (!page ? 'Reading the history…' : needle ? 'Nothing in the history matches that.' : 'Nothing settled yet. What you approve or reject shows here for 90 days.')}</Empty>
      )}
    </div>
  )
}

const BY: Record<SettledApproval['by'], string> = { user: '', auto: 'by a setting', agent: 'by its agent' }
const upper = (...parts: string[]): string => parts.filter(Boolean).join(' · ').toUpperCase()

function HistoryRow({ r, isOn }: { r: Row; isOn: boolean }) {
  const { e, linked } = r
  const look = LOOK[e.outcome]
  return (
    <button type="button" class={`link row ${isOn ? 'sel' : ''}`} data-approval={r.key} aria-current={isOn ? 'page' : undefined} onClick={() => void go({ screen: 'approvals', tab: 'history', id: r.key })} style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 3, padding: '9px 10px', borderRadius: 8, textAlign: 'left' }}>
      <span class="sub" style={{ display: 'flex', gap: 8, fontSize: 11 }}>
        <span class="ellipsis grow" style={{ fontWeight: 700, letterSpacing: '.06em' }}>
          {upper(e.work.repo || linked.work.repo || 'Other', r.ticket)}
        </span>
        <span style={{ whiteSpace: 'nowrap' }}>{whenOf(e.settledAt)}</span>
      </span>
      <span class="ellipsis" title={r.name} style={{ fontWeight: 600 }}>
        {r.name}
      </span>
      <span style={{ display: 'flex', gap: 6, fontSize: 11.5 }}>
        <span class="ellipsis grow" title={`${e.title} (${verdictOf(e)})`} style={{ color: look.color }}>
          {look.glyph} {e.title}
        </span>
        {e.outcome !== 'rejected' && BY[e.by] && (
          <span class="sub" style={{ whiteSpace: 'nowrap' }}>
            {BY[e.by]}
          </span>
        )}
      </span>
    </button>
  )
}

const hasMore = (e: SettledApproval): boolean => Boolean(e.body || e.thread || e.commits.length)

function WorkTimeline({ row, isSearch }: { row: Row; isSearch: boolean }) {
  const t = row.linked
  const { snapshot } = useLive()
  const past = useApi<{ agents: PastAgent[] }>('/v1/history').data?.agents
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set())
  const flip = (key: string) => setFlipped(s => (s.has(key) ? new Set([...s].filter(x => x !== key)) : new Set([...s, key])))
  const ids = t.events.map(e => e.agentId)
  const agent = snapshot?.agents.find(a => ids.includes(a.id))
  const ended = agent ? undefined : past?.find(p => ids.includes(p.id))
  const auto = t.events.filter(e => e.by === 'auto').length
  const n = t.events.length
  return (
    <section aria-label="Timeline" data-testid="approval-timeline" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <header class="head" style={{ gap: 10, padding: '18px 22px 14px', borderBottom: '1px solid #1d2120' }}>
        <span class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
          <span class="sub ellipsis" style={{ fontSize: 11.5, fontWeight: 700, letterSpacing: '.06em' }}>
            {upper(t.work.repo || 'Other', t.name === t.work.ticket ? '' : t.work.ticket)}
          </span>
          <h2 class="clamp2" style={{ fontSize: 17, lineHeight: '22px' }}>
            {t.name}
          </h2>
          <span class="sub" style={{ fontSize: 12 }}>
            {[`${n} ${n === 1 ? 'approval' : 'approvals'}${isSearch ? ' found' : ''}`, auto ? `${auto} by a setting` : '', t.work.agent].filter(Boolean).join(' · ')}
          </span>
        </span>
        {t.prs
          .filter(p => p.url)
          .map(p => (
            <button key={p.url} type="button" class="b b-line" title={p.title} onClick={() => void D().open.url(p.url).then(opened)}>
              {t.prs.length > 1 ? p.ref : p.url.includes('/merge_requests/') ? 'MR' : 'PR'} ↗
            </button>
          ))}
        {(agent || ended) && (
          <button type="button" class="b b-line" onClick={() => void (agent ? openAgent(agent) : go({ screen: 'session', agentId: ended?.id }))}>
            Go to session
          </button>
        )}
      </header>
      <ol style={{ flex: 1, minHeight: 0, margin: 0, padding: '18px 22px 24px', overflow: 'auto', listStyle: 'none' }}>
        {t.events.map((e, i) => {
          const key = eventKey(e)
          return <Event key={key} e={e} pr={t.prs.length > 1 ? (e.work.mr?.ref ?? '') : ''} isChosen={key === row.key} isFirst={i === 0} isLast={i === n - 1} isOpen={hasMore(e) && (key === row.key) !== flipped.has(key)} toggle={() => flip(key)} />
        })}
      </ol>
    </section>
  )
}

type EventProps = { e: SettledApproval; pr: string; isChosen: boolean; isFirst: boolean; isLast: boolean; isOpen: boolean; toggle: () => void }

function Event({ e, pr, isChosen, isFirst, isLast, isOpen, toggle }: EventProps) {
  const at = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (isChosen && !isFirst) at.current?.scrollIntoView({ block: 'start' })
  }, [])
  const look = LOOK[e.outcome]
  const canOpen = hasMore(e)
  const head = (
    <>
      <span class="ellipsis" title={e.title} style={{ fontWeight: 600, fontSize: 14 }}>
        {pr ? `${pr} ` : ''}
        {e.title}
      </span>
      <span style={{ flex: '1 0 auto', fontSize: 12, whiteSpace: 'nowrap', color: look.color }}>
        {verdictOf(e)}
      </span>
      <span class="sub" title={new Date(e.settledAt).toLocaleString()} style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
        {whenOf(e.settledAt)}
        <span aria-hidden="true" style={{ display: 'inline-block', width: 14, textAlign: 'right' }}>
          {canOpen ? (isOpen ? '▾' : '▸') : ''}
        </span>
      </span>
    </>
  )
  return (
    <li ref={at} data-event={eventKey(e)} aria-current={isChosen ? 'true' : undefined} style={{ display: 'flex', gap: 14 }}>
      <span aria-hidden="true" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0 }}>
        <span class="glyph-box" style={{ borderRadius: 12, background: look.wash, color: look.color, boxShadow: isChosen ? '0 0 0 1px currentColor' : undefined }}>
          {look.glyph}
        </span>
        {!isLast && <span style={{ flex: 1, width: 1, minHeight: 16, background: 'var(--surface0)' }} />}
      </span>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4, padding: '2px 0 20px' }}>
        {canOpen ? (
          <button type="button" class="link past-event" aria-expanded={isOpen} onClick={toggle}>
            {head}
          </button>
        ) : (
          <div class="past-event">{head}</div>
        )}
        <span class="sub" style={{ overflowWrap: 'anywhere' }}>
          {resultOf(e)}
        </span>
        {isOpen && <More e={e} />}
      </div>
    </li>
  )
}

function More({ e }: { e: SettledApproval }) {
  const box = { padding: '10px 12px', borderRadius: 9, background: 'var(--mantle)', border: '1px solid var(--surface0)', lineHeight: '20px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
      {e.thread && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span class="lbl">{[e.thread.author ? `@${e.thread.author}` : 'The thread', e.thread.where].filter(Boolean).join(' · ')}</span>
          <div class="quote sub" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {e.thread.body}
          </div>
        </div>
      )}
      {e.body && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span class="lbl">
            {e.outcome === 'done' ? 'What was posted' : 'What it wanted to post'}
            {e.isEdited ? ' · you edited it first' : ''}
          </span>
          <div data-testid="settled-body" style={box}>
            {e.body}
          </div>
        </div>
      )}
      {e.commits.map(c => (
        <span key={c.sha} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px', borderRadius: 8, background: 'var(--mantle)', border: '1px solid #1d2120', opacity: c.isDropped ? 0.6 : 1 }}>
          <span class="mono" style={{ fontSize: 11.5, color: 'var(--yellow)' }}>
            {c.sha.slice(0, 7)}
          </span>
          <span class="ellipsis grow" title={c.subject}>
            {c.subject}
          </span>
          {c.isDropped && (
            <span class="sub" style={{ fontSize: 11 }}>
              dropped
            </span>
          )}
          <span class="mono" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
            <span style={{ color: 'var(--green)' }}>+{c.added}</span> <span style={{ color: 'var(--red)' }}>−{c.removed}</span>
          </span>
        </span>
      ))}
    </div>
  )
}
