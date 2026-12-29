import { useState } from 'preact/hooks'
import { type PastAgent, Screen, enc, go, openAgent, useApi, useLive, useNav, useSetting } from '../api.ts'
import { countOf } from '../fold.ts'
import { GlyphBox, Pill } from '../parts.tsx'
import { ShowOlder, useDebounced, usePaged } from '../paging.tsx'
import { ReadError } from '../readerror.tsx'
import { type Look, STATE, Tone, lookOf } from '../states.ts'
import { Chevron, ICON } from '../icons.tsx'
import { Empty, Search } from '../ui.tsx'
import { orderOf } from '../worknames.ts'
import { type ApprovalPage, By, Outcome, type SettledApproval, type Timeline, eventKey, resultOf, timelines, verdictOf, whenOf } from './approval-history-model.ts'
import { HANDED } from './approval-look.ts'
import { CommitRow, DetailHead, IconBox, Thread } from './approval-parts.tsx'
import { ForgeText, TicketMarkdown } from './draft-markdown.tsx'
import { Scheduled } from './approvals-scheduled.tsx'
import { type MoreAction, MoreActions } from './moreactions.tsx'
import { prLink, sessionLink, ticketLinks, useTicketOf } from './worklinks.ts'
import { PopPageButton } from './popout.tsx'
import { PageTools } from '../pagetools.tsx'

const MOST_SESSIONS = 50

const LOOK: Record<Outcome, Look> = { done: STATE.done, rejected: lookOf('✕', Tone.Quiet, 'Rejected'), failed: STATE.failed, handed: HANDED }

export const ApprovalsTab = { Waiting: 'waiting', History: 'history' } as const
export type ApprovalsTab = (typeof ApprovalsTab)[keyof typeof ApprovalsTab]
export function ApprovalsHead({ tab, children }: { tab: ApprovalsTab; children?: string }) {
  const { snapshot } = useLive()
  const { data } = useApi<ApprovalPage>('/v1/approval-history?limit=1')
  const waiting = snapshot?.counts.proposals ?? 0
  return (
    <>
      <PageTools>
        <span class="grow" />
        <PopPageButton page="approvals" />
      </PageTools>
      <nav aria-label="Approval views" class="tabs">
        <Tab name="Waiting" isOn={tab === ApprovalsTab.Waiting} count={String(waiting)} tone={waiting ? Tone.Warn : undefined} onClick={() => void go({ screen: Screen.Approvals })} />
        <Tab name="History" isOn={tab === ApprovalsTab.History} count={data ? countOf(data.total) : ''} onClick={() => void go({ screen: Screen.Approvals, tab: ApprovalsTab.History })} />
      </nav>
      {children && <span class="sub ap-lead">{children}</span>}
      {tab === ApprovalsTab.Waiting && Boolean(snapshot?.scheduled?.length) && <Scheduled list={snapshot?.scheduled ?? []} />}
    </>
  )
}

function Tab({ name, isOn, count, tone, onClick }: { name: string; isOn: boolean; count: string; tone?: Tone; onClick: () => void }) {
  return (
    <button type="button" class="link tab" aria-current={isOn ? 'page' : undefined} onClick={onClick}>
      {name} {count && <Pill tone={tone}>{count}</Pill>}
    </button>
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
      <aside class="side ap-side" aria-label="Approvals history">
        <ApprovalsHead tab={ApprovalsTab.History} />
        <Search label="Filter history" value={q} onInput={setQ} />
        <div class="ap-group">
          {list.map(t => (
            <WorkRow key={t.key} t={t} isOn={t.key === chosen?.key} />
          ))}
        </div>
        {older && <ShowOlder older={older} />}
      </aside>
      {chosen ? (
        <WorkTimeline key={chosen.key} t={chosen} isSearch={needle !== ''} />
      ) : error ? (
        <ReadError what="the history" why={error} />
      ) : (
        <Empty>{!page ? 'Reading the history…' : needle ? `No history matches “${needle}”.` : 'Nothing settled yet. What you approve or reject shows here for 90 days.'}</Empty>
      )}
    </div>
  )
}

function WorkRow({ t, isOn }: { t: Timeline; isOn: boolean }) {
  return (
    <button type="button" class={`link side-row ap-did${isOn ? ' sel' : ''}`} data-timeline={t.key} aria-current={isOn ? 'page' : undefined} onClick={() => void go({ screen: Screen.Approvals, tab: ApprovalsTab.History, id: t.key })}>
      <span class="ap-did-top">
        <span class="side-label ellipsis grow">{t.repo || 'Other'}</span>
        <span class="age">{whenOf(t.events[0].settledAt)}</span>
      </span>
      <b class="ellipsis" title={t.name}>
        {t.name}
      </b>
      <span class="ap-counts">
        {t.counts.map(c => (
          <span key={c.outcome} class="in-tone" data-tone={LOOK[c.outcome].tone}>
            {c.n} {LOOK[c.outcome].name.toLowerCase()}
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
    <section aria-label="Timeline" data-testid="approval-timeline" class="ap-detail">
      <DetailHead box={<IconBox icon={ICON.approvals} tone={Tone.Quiet} isBig />} repo={t.repo || 'Other'} title={t.name} isClamped sub={[`${n} ${n === 1 ? 'approval' : 'approvals'}${isSearch ? ' found' : ''}`, auto ? `${auto} by a setting` : '', t.work.agent]}>
        <MoreActions links={links} />
      </DetailHead>
      <ol class="ap-events">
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
      <b class="ellipsis" title={e.title}>
        {e.title}
      </b>
      <span class="in-tone" data-tone={look.tone}>
        {verdictOf(e)}
      </span>
      <span class="age" title={new Date(e.settledAt).toLocaleString()}>
        {whenOf(e.settledAt)}
      </span>
    </>
  )
  return (
    <li data-event={eventKey(e)}>
      <span class={`ap-rail${isLast ? ' last' : ''}`}>
        <GlyphBox look={look} />
      </span>
      <div class="ap-event">
        {canOpen ? (
          <button type="button" class="link past-event" aria-expanded={isOpen} onClick={toggle}>
            <Chevron isShut={!isOpen} />
            {head}
          </button>
        ) : (
          <div class="past-event">{head}</div>
        )}
        <span class="sub">{resultOf(e)}</span>
        {isOpen && <More e={e} />}
      </div>
    </li>
  )
}

function More({ e }: { e: SettledApproval }) {
  const Shown = e.kind === 'jira' ? TicketMarkdown : ForgeText
  return (
    <div class="ap-more">
      {e.thread && <Thread thread={e.thread} />}
      {e.body && (
        <div class="ap-part">
          <span class="lbl">
            {e.outcome === Outcome.Done ? 'What was posted' : 'What it wanted to post'}
            {e.isEdited ? ' · you edited it first' : ''}
          </span>
          <div data-testid="settled-body" class="panel">
            <Shown body={e.body} label="Posted text" />
          </div>
        </div>
      )}
      {e.commits.map(c => (
        <CommitRow key={c.sha} c={c} isDropped={c.isDropped} />
      ))}
    </div>
  )
}
