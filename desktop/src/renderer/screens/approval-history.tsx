import { useState } from 'preact/hooks'
import { type PastAgent, Screen, enc, go, openAgent, useApi, useLive, useNav, useSetting } from '../api.ts'
import { countOf } from '../fold.ts'
import { ShowOlder, useDebounced, usePaged } from '../paging.tsx'
import { Empty, Search, Seg } from '../ui.tsx'
import { orderOf } from '../worknames.ts'
import { type ApprovalPage, By, Outcome, type SettledApproval, type Timeline, eventKey, resultOf, timelines, verdictOf, whenOf } from './approval-history-model.ts'
import { type MoreAction, MoreActions } from './moreactions.tsx'
import { Scheduled } from './approvals-scheduled.tsx'
import { ForgeComment } from './draft-markdown.tsx'
import { prLink, sessionLink, ticketLinks, useTicketOf } from './worklinks.ts'
import { PopPageButton } from './popout.tsx'

const MOST_SESSIONS = 50

const LOOK: Record<Outcome, { glyph: string; color: string; wash: string; name: string }> = {
  done: { glyph: '✓', color: 'var(--ok)', wash: 'var(--ok-fill)', name: 'done' },
  rejected: { glyph: '✕', color: 'var(--soft)', wash: 'var(--raised)', name: 'rejected' },
  failed: { glyph: '!', color: 'var(--danger)', wash: 'var(--danger-fill)', name: 'failed' },
  handed: { glyph: '↩', color: 'var(--note)', wash: 'var(--note-fill)', name: 'handed back' },
}

export const ApprovalsTab = { Waiting: 'waiting', History: 'history' } as const
export type ApprovalsTab = (typeof ApprovalsTab)[keyof typeof ApprovalsTab]
export function ApprovalsHead({ tab, children }: { tab: ApprovalsTab; children?: string }) {
  const { snapshot } = useLive()
  const { data } = useApi<ApprovalPage>('/v1/approval-history?limit=1')
  const waiting = snapshot?.counts.proposals ?? 0
  return (
    <>
      <span class="side-title">
        <h1>Approvals</h1>
        <PopPageButton page="approvals" />
      </span>
      <Seg
        label="Show"
        value={tab}
        options={[ApprovalsTab.Waiting, ApprovalsTab.History] as const}
        names={{ waiting: `Waiting ${waiting}`, history: data ? `History ${countOf(data.total)}` : 'History' }}
        onChange={v => void go({ screen: Screen.Approvals, ...(v === ApprovalsTab.History ? { tab: 'history' } : {}) })}
      />
      {children && (
        <span class="sub" style={{ margin: '0 6px', fontSize: 'var(--text-sm)' }}>
          {children}
        </span>
      )}
      {tab === 'waiting' && Boolean(snapshot?.scheduled?.length) && <Scheduled list={snapshot?.scheduled ?? []} />}
    </>
  )
}

export function ApprovalHistory() {
  const { route } = useNav()
  const [q, setQ] = useState('')
  const needle = useDebounced(q.trim())
  const { page, error, older } = usePaged<ApprovalPage>('/v1/approval-history?whole=true', needle, p => p.approvals)
  const order = orderOf(useSetting('approvals.groupBy'))
  const list = timelines(page?.approvals ?? [], order)
  const chosen = list.find(t => t.key === route.id) ?? list[0]
  return (
    <div class="page">
      <aside class="side" aria-label="Approvals history" style={{ width: 300, padding: '18px 12px' }}>
        <ApprovalsHead tab={ApprovalsTab.History} />
        <Search label="Search history" placeholder="Search PR, ticket, agent or text" value={q} onInput={setQ} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {list.map(t => (
            <WorkRow key={t.key} t={t} isOn={t.key === chosen?.key} />
          ))}
        </div>
        {older && <ShowOlder older={older} />}
      </aside>
      {chosen ? (
        <WorkTimeline key={chosen.key} t={chosen} isSearch={needle !== ''} />
      ) : (
        <Empty>{error ?? (!page ? 'Reading the history…' : needle ? 'Nothing in the history matches that.' : 'Nothing settled yet. What you approve or reject shows here for 90 days.')}</Empty>
      )}
    </div>
  )
}

function WorkRow({ t, isOn }: { t: Timeline; isOn: boolean }) {
  return (
    <button type="button" class={`link row ${isOn ? 'sel' : ''}`} data-timeline={t.key} aria-current={isOn ? 'page' : undefined} onClick={() => void go({ screen: Screen.Approvals, tab: 'history', id: t.key })} style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 3, padding: '9px 10px', borderRadius: 'var(--radius-md)', textAlign: 'left' }}>
      <span class="sub" style={{ display: 'flex', gap: 8, fontSize: 'var(--text-xs)' }}>
        <span class="ellipsis grow" style={{ fontWeight: 700, letterSpacing: '.06em' }}>
          {(t.repo || 'Other').toUpperCase()}
        </span>
        <span style={{ whiteSpace: 'nowrap' }}>{whenOf(t.events[0].settledAt)}</span>
      </span>
      <span class="ellipsis" title={t.name} style={{ fontWeight: 600 }}>
        {t.name}
      </span>
      <span style={{ display: 'flex', flexWrap: 'wrap', gap: '0 10px', fontSize: 'var(--text-sm)' }}>
        {t.counts.map(c => (
          <span key={c.outcome} style={{ color: LOOK[c.outcome].color }}>
            {c.n} {LOOK[c.outcome].name}
          </span>
        ))}
      </span>
    </button>
  )
}

const hasMore = (e: SettledApproval): boolean => Boolean(e.body || e.thread || e.commits.length)

function WorkTimeline({ t, isSearch }: { t: Timeline; isSearch: boolean }) {
  const { snapshot } = useLive()
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set())
  const flip = (key: string) => setFlipped(s => (s.has(key) ? new Set([...s].filter(x => x !== key)) : new Set([...s, key])))
  const ids = t.events.map(e => e.agentId)
  const agent = snapshot?.agents.find(a => ids.includes(a.id))
  const sessions = [...new Set(ids.filter(id => id !== null))].slice(0, MOST_SESSIONS)
  const ended = useApi<{ agents: PastAgent[] }>(!agent && sessions.length ? `/v1/history?limit=1&ids=${sessions.map(enc).join(',')}` : null).data?.agents[0]
  const ticketOf = useTicketOf()
  const { mr, ticket } = t.work
  const links: MoreAction[] = [
    ...(agent ? [sessionLink(agent.title, () => void openAgent(agent))] : ended ? [sessionLink(ended.title, () => void go({ screen: Screen.Session, agentId: ended.id }))] : []),
    ...(mr?.url ? [prLink(mr.ref, mr.url)] : []),
    ...ticketLinks(ticketOf(ticket)),
  ]
  const auto = t.events.filter(e => e.by === By.Auto).length
  const n = t.events.length
  return (
    <section aria-label="Timeline" data-testid="approval-timeline" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <header class="head" style={{ gap: 10, padding: '18px 22px 14px', borderBottom: '1px solid var(--hairline)' }}>
        <span class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
          <span class="sub ellipsis" style={{ fontSize: 'var(--text-sm)', fontWeight: 700, letterSpacing: '.06em' }}>
            {(t.repo || 'Other').toUpperCase()}
          </span>
          <h2 class="clamp2" style={{ fontSize: 'var(--text-xl)', lineHeight: '22px' }}>
            {t.name}
          </h2>
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
            {[`${n} ${n === 1 ? 'approval' : 'approvals'}${isSearch ? ' found' : ''}`, auto ? `${auto} by a setting` : '', t.work.agent].filter(Boolean).join(' · ')}
          </span>
        </span>
        <MoreActions links={links} />
      </header>
      <ol style={{ flex: 1, minHeight: 0, margin: 0, padding: '18px 22px 24px', overflow: 'auto', listStyle: 'none' }}>
        {t.events.map((e, i) => {
          const key = eventKey(e)
          return <Event key={key} e={e} isLast={i === n - 1} isOpen={hasMore(e) && (i === 0) !== flipped.has(key)} toggle={() => flip(key)} />
        })}
      </ol>
    </section>
  )
}

function Event({ e, isLast, isOpen, toggle }: { e: SettledApproval; isLast: boolean; isOpen: boolean; toggle: () => void }) {
  const look = LOOK[e.outcome]
  const canOpen = hasMore(e)
  const head = (
    <>
      <span class="ellipsis" title={e.title} style={{ fontWeight: 600, fontSize: 'var(--text-md)' }}>
        {e.title}
      </span>
      <span style={{ flex: '1 0 auto', fontSize: 'var(--text-sm)', whiteSpace: 'nowrap', color: look.color }}>
        {verdictOf(e)}
      </span>
      <span class="sub" title={new Date(e.settledAt).toLocaleString()} style={{ fontSize: 'var(--text-sm)', whiteSpace: 'nowrap' }}>
        {whenOf(e.settledAt)}
        <span aria-hidden="true" style={{ display: 'inline-block', width: 14, textAlign: 'right' }}>
          {canOpen ? (isOpen ? '▾' : '▸') : ''}
        </span>
      </span>
    </>
  )
  return (
    <li data-event={eventKey(e)} style={{ display: 'flex', gap: 14 }}>
      <span aria-hidden="true" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0 }}>
        <span class="glyph-box" style={{ borderRadius: 'var(--radius-lg)', background: look.wash, color: look.color }}>
          {look.glyph}
        </span>
        {!isLast && <span style={{ flex: 1, width: 1, minHeight: 16, background: 'var(--raised)' }} />}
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
  const box = { padding: '10px 12px', borderRadius: 'var(--radius-md)', background: 'var(--panel)', border: '1px solid var(--raised)', lineHeight: '20px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
      {e.thread && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span class="lbl">{[e.thread.author ? `@${e.thread.author}` : 'The thread', e.thread.where].filter(Boolean).join(' · ')}</span>
          <div class="quote forge-comment">
            <ForgeComment body={e.thread.body} />
          </div>
        </div>
      )}
      {e.body && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span class="lbl">
            {e.outcome === Outcome.Done ? 'What was posted' : 'What it wanted to post'}
            {e.isEdited ? ' · you edited it first' : ''}
          </span>
          <div data-testid="settled-body" style={box}>
            {e.body}
          </div>
        </div>
      )}
      {e.commits.map(c => (
        <span key={c.sha} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px', borderRadius: 'var(--radius-md)', background: 'var(--panel)', border: '1px solid var(--hairline)', opacity: c.isDropped ? 0.6 : 1 }}>
          <span class="mono" style={{ fontSize: 'var(--text-sm)', color: 'var(--caution)' }}>
            {c.sha.slice(0, 7)}
          </span>
          <span class="ellipsis grow" title={c.subject}>
            {c.subject}
          </span>
          {c.isDropped && (
            <span class="sub" style={{ fontSize: 'var(--text-xs)' }}>
              dropped
            </span>
          )}
          <span class="mono" style={{ fontSize: 'var(--text-xs)', whiteSpace: 'nowrap' }}>
            <span style={{ color: 'var(--ok)' }}>+{c.added}</span> <span style={{ color: 'var(--danger)' }}>−{c.removed}</span>
          </span>
        </span>
      ))}
    </div>
  )
}
