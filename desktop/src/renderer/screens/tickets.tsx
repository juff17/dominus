import { useEffect, useState } from 'preact/hooks'
import { BoardPicker } from './boardpicker.tsx'
import { useBoardRefresh } from './board-refresh.ts'
import { CreateTicket, Drafts, useDrafts } from './drafts.tsx'
import { TICKET_ROLE } from './role-model.ts'
import { RoleTag } from './roles.tsx'
import { type Column, Phase, ROLE_NAME, type Role } from './ticket-model.ts'
import { type Agent, Screen, State, act, ago, go, useApi, useLive, useNav } from '../api.ts'
import { Empty, ICON, Icon, Search } from '../ui.tsx'
import { type MoreAction, MoreActions } from './moreactions.tsx'
import { statusLine } from './ticket-pr.tsx'
import { TicketSheet, failedWhy } from './ticket-sheet.tsx'
import type { Ended, TicketPr } from './ticket-trail.ts'
import { DraftState } from './draft-model.ts'
import { PopPageButton } from './popout.tsx'
import { useTicketMoves } from './ticket-moves.ts'
import { onBoard, statusOf } from './ticket-search.ts'

export const Lane = { Unassigned: 'unassigned', Mine: 'mine' } as const
export type Lane = (typeof Lane)[keyof typeof Lane]
export type Ticket = { key: string; title: string; url: string; column: string; type: string; priority?: string; points?: number; parent?: string; updated?: string; assignee?: { id?: string; name?: string }; lane: Lane; isMoving: boolean; startFailed: { role: Role; message: string; at: number } | null; agents: Record<Role, string | null>; pr?: TicketPr | null; ended?: Partial<Record<Role, Ended>> }
const CheckState = { Idle: 'idle', Running: 'running', Ok: 'ok', Failed: 'failed' } as const
type CheckState = (typeof CheckState)[keyof typeof CheckState]
type Check = { state: CheckState; name?: string; why?: string; err?: string }
export const FetchState = { Idle: 'idle', Loading: 'loading', Failed: 'failed' } as const
type FetchState = (typeof FetchState)[keyof typeof FetchState]
export type View = {
  showDone: boolean
  missing: string[]
  setup: { env: Record<string, boolean>; envFile: string; board: string; boardName: string; mcp: boolean | null; check: Check }
  fetch: { state: FetchState; why?: string; err?: string }
  fetchedAt: number
  board: { id: string; name: string; sprint: { name: string; ends?: string } | null; columns: Column[] } | null
  tickets: Ticket[]
}
export const columnName = (v: View, t: Ticket): string => v.board?.columns.find(c => c.id === t.column)?.name ?? ''
type Lead = readonly [Role, Agent | undefined]
export function leadOf(t: Ticket, agentOf: (id: string | null) => Agent | undefined): Lead | undefined {
  const agents = (Object.keys(t.agents) as Role[]).map(r => [r, agentOf(t.agents[r])] as const).filter(([, a]) => a)
  return agents.find(([, a]) => a?.state === State.Needs) ?? agents.find(([, a]) => a?.state === State.Working) ?? agents[0]
}
export const inColumn = (column: string, c: Column): boolean => column === c.id || column === c.name

export function Tickets() {
  const { route } = useNav()
  const { snapshot } = useLive()
  const { data, error, reload } = useApi<View>('/v1/tickets')
  const [picking, setPicking] = useState(false)
  const { columnOf, isMoving, isOver, cardProps, columnProps } = useTicketMoves<Lane>(reload)
  const [creating, setCreating] = useState(false)
  const [q, setQ] = useState('')
  const drafts = useDrafts().data
  const openDrafts = drafts?.drafts.filter(d => d.state !== DraftState.Filed).length ?? 0
  const pending = !!data && (data.fetch.state === FetchState.Loading || data.setup.check.state === CheckState.Running || (!data.board && data.setup.mcp === null) || (!data.board && !data.missing.length && data.fetch.state === FetchState.Idle))
  useEffect(() => {
    if (!pending) return
    const id = setTimeout(reload, 1000)
    return () => clearTimeout(id)
  }, [pending, data])
  const tab = route.tab === 'drafts' || route.tab === 'history' ? route.tab : 'board'
  useBoardRefresh(!!data?.board && tab === 'board', data?.fetchedAt ?? 0)
  if (!data) return <Empty>{error ?? 'Reading the board…'}</Empty>
  const inDrafts = tab === 'drafts' || tab === 'history'
  const agentOf = (id: string | null) => (id ? snapshot?.agents.find(a => a.id === id) : undefined)
  const chosen = tab === 'board' ? data.tickets.find(t => t.key === route.id) : undefined
  const matching = data.tickets.filter(t => onBoard(t, statusOf(columnOf(t), data.board?.columns ?? []), q))
  const ends = data.board?.sprint?.ends ? ` · ends ${new Date(data.board.sprint.ends).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : ''
  const menu: MoreAction[] = [
    { label: 'Refresh', short: 'Refresh', sub: data.fetchedAt ? `Read ${ago(data.fetchedAt)} ago` : undefined, icon: ICON.refresh, onClick: () => void act('POST', '/v1/tickets/refresh') },
    { label: data.board ? 'Choose another board' : 'Choose a board', short: 'Board…', sub: data.board ? `Now on ${data.board.name}` : undefined, icon: ICON.board, onClick: () => setPicking(true) },
  ]
  return (
    <div class="page">
      <main class="main" aria-label="Tickets">
        <header class="head">
          <h1>Tickets</h1>
          {data.board && (
            <span class="sub">
              {data.board.name}
              {data.board.sprint ? ` · ${data.board.sprint.name}${ends}` : ' · no sprint running'}
            </span>
          )}
          <span class="grow" />
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
            {data.fetch.state === FetchState.Loading ? 'reading…' : data.fetchedAt ? `read ${ago(data.fetchedAt)} ago` : ''}
          </span>
          {data.board && !inDrafts && <Search label="Filter tickets" placeholder="Filter by key, title, assignee, status" value={q} onInput={setQ} width={260} />}
          <MoreActions links={menu} />
          {data.board && (
            <button type="button" class="b b-fill" onClick={() => setCreating(true)}>
              <Icon d={ICON.plus} size={12} width={2.4} />
              Create ticket
            </button>
          )}
          <PopPageButton page="tickets" />
        </header>
        {data.board && (
          <div role="tablist" aria-label="Tickets views" class="tabs">
            <button type="button" role="tab" class="tab" aria-selected={tab === 'board'} onClick={() => go({ screen: Screen.Tickets })}>
              Board
            </button>
            <button type="button" role="tab" class="tab" aria-selected={inDrafts} onClick={() => go({ screen: Screen.Tickets, tab: 'drafts' })}>
              Drafts {openDrafts > 0 && <span class="pill">{openDrafts}</span>}
            </button>
          </div>
        )}
        {data.fetch.state === FetchState.Failed && !data.missing.length && <div class="banner">{data.fetch.err ?? data.fetch.why ?? 'Jira did not answer.'}</div>}
        {data.board && inDrafts ? (
          <Drafts history={tab === 'history'} chosen={route.id} />
        ) : data.board && q.trim() && !matching.length ? (
          <Empty>No ticket matches “{q.trim()}”.</Empty>
        ) : data.board ? (
          <div class="stack" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 14, overflow: 'auto' }}>
            {(['unassigned', 'mine'] as const).map(lane => {
              const rows = matching.filter(t => t.lane === lane)
              const cols = data.board?.columns ?? []
              return (
                <section key={lane} aria-label={lane === Lane.Mine ? 'Mine' : 'Unassigned'} style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: lane === Lane.Mine ? '1.2 1 0' : '1 1 0' }}>
                  <h2 class="sub" style={{ fontSize: 'var(--text-xs)', fontWeight: 600, letterSpacing: '.06em' }}>
                    {lane === Lane.Mine ? 'MINE' : 'UNASSIGNED'} · {rows.length}
                  </h2>
                  <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols.length || 1}, minmax(180px, 1fr))`, gap: 10 }}>
                    {cols.map(c => {
                      const cards = rows.filter(t => inColumn(columnOf(t), c))
                      return (
                        // biome-ignore lint/a11y/useSemanticElements: a board column that takes dropped cards, not a form's fieldset
                        <div
                          key={c.id}
                          role="group"
                          aria-label={c.name}
                          data-column={c.id}
                          {...columnProps(lane, c.id)}
                          style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: 'var(--radius-lg)', background: 'var(--panel)', minWidth: 0, outline: isOver(lane, c.id) ? '1px dashed var(--accent)' : undefined, outlineOffset: -1 }}
                        >
                          <span style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--text-sm)', fontWeight: 600 }}>
                            <span>{c.name}</span>
                            <span class="pill">{cards.length}</span>
                          </span>
                          {(c.phase !== Phase.Done || data.showDone) &&
                            cards.map(t => {
                              const lead = leadOf(t, agentOf)
                              const line = statusLine(t, lead)
                              const on = t.key === chosen?.key
                              const moving = isMoving(t)
                              return (
                                <button
                                  type="button"
                                  key={t.key}
                                  class="link card"
                                  data-ticket={t.key}
                                  data-moving={moving || undefined}
                                  {...cardProps(t)}
                                  onClick={() => go({ screen: Screen.Tickets, id: t.key })}
                                  style={{ gap: 5, padding: '9px 10px', opacity: moving ? 0.6 : undefined, cursor: moving ? 'progress' : 'grab', background: on ? 'var(--selected)' : undefined, borderColor: on ? 'var(--accent)' : lead?.[1]?.state === State.Needs ? 'var(--warn-line)' : undefined }}
                                >
                                  <span style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 'var(--text-sm)' }}>
                                    <span class="mono" style={{ color: 'var(--accent)', fontWeight: 600 }}>
                                      {t.key}
                                    </span>
                                    <span class="sub">{t.type}</span>
                                    <span class="grow" />
                                    {t.points !== undefined && <span class="sub">{t.points} pts</span>}
                                  </span>
                                  <span style={{ fontWeight: 500 }}>{t.title}</span>
                                  <span data-status-line class="ellipsis" style={{ fontSize: 'var(--text-sm)', color: moving ? 'var(--sub)' : line.color }} title={moving ? undefined : line.role ? `${line.text} · ${ROLE_NAME[line.role]}` : line.text}>
                                    {moving ? 'moving in Jira…' : line.text}
                                    {!moving && line.role && (
                                      <>
                                        {' '}
                                        <RoleTag role={TICKET_ROLE[line.role]} />
                                      </>
                                    )}
                                  </span>
                                  {t.startFailed && !t.agents[t.startFailed.role] && (
                                    <span data-start-failed={t.startFailed.role} title={t.startFailed.message} style={{ fontSize: 'var(--text-sm)', color: 'var(--danger)', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
                                      ✗ {ROLE_NAME[t.startFailed.role]} didn't start: {failedWhy(t)}
                                    </span>
                                  )}
                                </button>
                              )
                            })}
                          {c.phase === Phase.Done && !data.showDone && cards.length > 0 && (
                            <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
                              {cards.length} done
                            </span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </section>
              )
            })}
          </div>
        ) : (
          data.missing.length > 0 ? <Setup v={data} pick={() => setPicking(true)} /> : data.fetch.state !== FetchState.Failed && <Empty>Reading the board…</Empty>
        )}
      </main>
      {chosen && (
        <div class="ticket-over">
          <TicketSheet key={chosen.key} t={chosen} column={columnName(data, chosen)} agentOf={agentOf} close={() => void go({ screen: Screen.Tickets })} />
        </div>
      )}
      {picking && <BoardPicker close={() => setPicking(false)} />}
      {creating && <CreateTicket close={() => setCreating(false)} />}
    </div>
  )
}

const JIRA_KEYS = ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN'] as const
const JIRA_NAME: Record<(typeof JIRA_KEYS)[number], string> = { JIRA_SITE: 'Jira site', JIRA_EMAIL: 'Jira email', JIRA_API_TOKEN: 'Jira API token' }

const MARK = {
  ok: { glyph: '✓', color: 'var(--ok)' },
  warn: { glyph: '!', color: 'var(--caution)' },
  no: { glyph: '✗', color: 'var(--danger)' },
  wait: { glyph: '…', color: 'var(--sub)' },
}

function Setup({ v, pick }: { v: View; pick: () => void }) {
  const u = v.setup
  const keysMissing = JIRA_KEYS.filter(k => !u.env[k])
  const c = u.check
  const check: [keyof typeof MARK, string] =
    c.state === CheckState.Ok
      ? ['ok', `Jira says you are ${c.name ?? ''}`]
      : c.state === CheckState.Failed
        ? ['no', c.why === 'auth' ? `Jira refused the token: ${c.err ?? ''}. Check its scopes below.` : `Couldn't reach Jira: ${c.err ?? ''}`]
        : ['wait', c.state === CheckState.Running ? 'Asking Jira who you are…' : 'Not run yet']
  const rows: [string, keyof typeof MARK, string][] = [
    ...JIRA_KEYS.map(k => [JIRA_NAME[k], u.env[k] ? 'ok' : 'no', u.env[k] ? 'set' : 'not set: Settings › Jira'] as [string, keyof typeof MARK, string]),
    ['Team board', u.board ? 'ok' : 'no', u.board ? u.boardName || `board ${u.board}` : 'not chosen'],
    ['Atlassian MCP', u.mcp === true ? 'ok' : u.mcp === null ? 'wait' : 'warn', u.mcp === true ? 'set up' : u.mcp === null ? 'checking…' : "not found as \"atlassian\" or the Atlassian plugin: you can browse, but agents can't assign or move tickets"],
    ...(keysMissing.length ? [] : [['Test call', ...check] as [string, keyof typeof MARK, string]]),
  ]
  return (
    <section aria-label="Set up Tickets" class="stack" style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 760, overflow: 'auto' }}>
      <h2 style={{ fontSize: 'var(--text-lg)' }}>{v.missing.length ? 'Tickets needs a few things before it can show your board' : 'Tickets is ready'}</h2>
      <p class="sub">
        Set the Jira site, email and API token in Settings › Jira. The site and email are kept in <span class="mono">{u.envFile}</span>, the token in your system keyring when there is one, and it is never shown.
      </p>
      <div class="card" style={{ display: 'grid', gridTemplateColumns: '20px minmax(120px, max-content) minmax(0, 1fr)', gap: '10px 12px', alignItems: 'baseline' }}>
        {rows.map(([name, m, text]) => (
          <div key={name} data-setup={name} style={{ display: 'contents' }}>
            <span style={{ color: MARK[m].color, fontWeight: 700 }}>{MARK[m].glyph}</span>
            <span>{name}</span>
            <span style={{ color: m === 'no' && name === 'Test call' ? 'var(--danger)' : 'var(--sub)', minWidth: 0 }}>{text}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" class="b b-accent" disabled={keysMissing.length > 0} onClick={pick} title={keysMissing.length ? 'Set the Jira login in Settings › Jira first' : undefined}>
          Pick a board…
        </button>
        <button type="button" class={keysMissing.length ? 'b b-accent' : 'b b-line'} onClick={() => go({ screen: Screen.Settings, id: 'jira' })}>
          Set up Jira in Settings…
        </button>
        <button type="button" class="b b-line" onClick={() => void act('POST', '/v1/tickets/refresh')}>
          Check again
        </button>
      </div>
    </section>
  )
}
