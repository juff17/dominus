import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { BoardPicker } from './boardpicker.tsx'
import { useBoardRefresh } from './board-refresh.ts'
import { CreateTicket, Drafts, useDrafts } from './drafts.tsx'
import { TICKET_ROLE } from './role-model.ts'
import { RoleTag } from './roles.tsx'
import { type Column, Phase, ROLE_NAME, type Role } from './ticket-model.ts'
import { type Agent, Screen, State, act, ago, go, useApi, useLive, useNav } from '../api.ts'
import { Badge, Banner, Ink, Pill, Tag } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { type Look, STATE, Tone, lookOf } from '../states.ts'
import { Glyph, ICON, Marked } from '../icons.tsx'
import { Empty, Search, useClickAway } from '../ui.tsx'
import { type MoreAction, MoreActions } from './moreactions.tsx'
import { statusLine } from './ticket-pr.tsx'
import type { Line } from './ticket-trail.ts'
import { TicketSheet, failedWhy } from './ticket-sheet.tsx'
import type { Ended, TicketPr } from './ticket-trail.ts'
import { DraftState } from './draft-model.ts'
import { PopPageButton } from './popout.tsx'
import { useTicketMoves } from './ticket-moves.ts'
import { onBoard, statusOf } from './ticket-search.ts'
import { Button, IconButton } from '../button.tsx'
import { PageTools } from '../pagetools.tsx'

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
type CardDrag = ReturnType<ReturnType<typeof useTicketMoves>['cardProps']>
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
  if (!data) return error ? <ReadError what="the board" why={error} /> : <Empty>Reading the board…</Empty>
  const inDrafts = tab === 'drafts' || tab === 'history'
  const agentOf = (id: string | null) => (id ? snapshot?.agents.find(a => a.id === id) : undefined)
  const chosen = tab === 'board' ? data.tickets.find(t => t.key === route.id) : undefined
  const closeTicket = () => void go({ screen: Screen.Tickets })
  const matching = data.tickets.filter(t => onBoard(t, statusOf(columnOf(t), data.board?.columns ?? []), q))
  const ends = data.board?.sprint?.ends ? ` · ends ${new Date(data.board.sprint.ends).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : ''
  const menu: MoreAction[] = [{ label: 'Choose a board', short: 'Choose a board', icon: ICON.board, onClick: () => setPicking(true) }]
  const isReading = data.fetch.state === FetchState.Loading
  const isSetup = !data.board && data.missing.length > 0
  return (
    <div class="page">
      <main class="main" aria-label="Tickets">
        <PageTools>
          {data.board && (
            <span class="sub">
              {data.board.name}
              {data.board.sprint ? ` · ${data.board.sprint.name}${ends}` : ' · no sprint running'}
            </span>
          )}
          <span class="grow" />
          <span class="said ticket-read">
            {isReading ? 'reading…' : data.fetchedAt ? `read ${ago(data.fetchedAt)} ago` : ''}
            <IconButton icon={ICON.refresh} label="Refresh" disabled={isReading} onClick={() => void act('POST', '/v1/tickets/refresh')} />
          </span>
          {data.board && !inDrafts && <Search label="Filter tickets" value={q} onInput={setQ} width={210} />}
          <MoreActions isFolded links={isSetup ? [] : menu} />
          {data.board && (
            <Button icon={ICON.plus} onClick={() => setCreating(true)}>
              Create ticket
            </Button>
          )}
          <PopPageButton page="tickets" />
        </PageTools>
        {data.board && (
          <div role="tablist" aria-label="Tickets views" class="tabs">
            <button type="button" role="tab" class="tab" aria-selected={tab === 'board'} onClick={() => go({ screen: Screen.Tickets })}>
              Board
            </button>
            <button type="button" role="tab" class="tab" aria-selected={inDrafts} onClick={() => go({ screen: Screen.Tickets, tab: 'drafts' })}>
              Drafts {openDrafts > 0 && <Pill>{openDrafts}</Pill>}
            </button>
          </div>
        )}
        {data.fetch.state === FetchState.Failed && !data.missing.length && <Banner tone={Tone.Danger}>Couldn’t read the board: {data.fetch.err ?? data.fetch.why ?? 'Jira did not answer.'}</Banner>}
        {data.board && inDrafts ? (
          <Drafts history={tab === 'history'} chosen={route.id} />
        ) : data.board && q.trim() && !matching.length ? (
          <Empty>No ticket matches “{q.trim()}”.</Empty>
        ) : data.board ? (
          <div class="stack ticket-board">
            {(['unassigned', 'mine'] as const).map(lane => {
              const rows = matching.filter(t => t.lane === lane)
              const cols = data.board?.columns ?? []
              return (
                <section key={lane} aria-label={lane === Lane.Mine ? 'Mine' : 'Unassigned'}>
                  <h2 class="side-label">
                    {lane === Lane.Mine ? 'Mine' : 'Unassigned'} <Pill>{rows.length}</Pill>
                  </h2>
                  <div class="ticket-lanes">
                    {cols.map(c => {
                      const cards = rows.filter(t => inColumn(columnOf(t), c))
                      return (
                        // biome-ignore lint/a11y/useSemanticElements: a board column that takes dropped cards, not a form's fieldset
                        <div key={c.id} role="group" aria-label={c.name} data-column={c.id} {...columnProps(lane, c.id)} class="lane" data-over={isOver(lane, c.id) || undefined}>
                          <h3 class="sect">
                            <span class="ellipsis" title={c.name}>
                              {c.name}
                            </span>
                            <Pill>{cards.length}</Pill>
                          </h3>
                          {c.phase !== Phase.Done || data.showDone ? cards.map(t => <TicketCard key={t.key} t={t} lead={leadOf(t, agentOf)} isOn={t.key === chosen?.key} isMoving={isMoving(t)} drag={cardProps(t)} />) : cards.length > 0 && <span class="said">{cards.length} done</span>}
                        </div>
                      )
                    })}
                  </div>
                </section>
              )
            })}
          </div>
        ) : (
          isSetup ? <Setup v={data} pick={() => setPicking(true)} /> : data.fetch.state !== FetchState.Failed && <Empty>Reading the board…</Empty>
        )}
      </main>
      {chosen && (
        <TicketOver close={closeTicket}>
          <TicketSheet key={chosen.key} t={chosen} column={columnName(data, chosen)} agentOf={agentOf} close={closeTicket} />
        </TicketOver>
      )}
      {picking && <BoardPicker close={() => setPicking(false)} />}
      {creating && <CreateTicket close={() => setCreating(false)} />}
    </div>
  )
}

function TicketOver({ close, children }: { close: () => void; children: ComponentChildren }) {
  const me = useRef<HTMLDivElement>(null)
  useClickAway(me, true, close)
  return (
    <div ref={me} class="over ticket-over">
      {children}
    </div>
  )
}

export const TicketParent = ({ name }: { name?: string }) =>
  name ? (
    <span class="ticket-parent">
      <Tag title={`Parent: ${name}`}>
        <span class="ellipsis">{name}</span>
      </Tag>
    </span>
  ) : null

function StatusLine({ line }: { line: Line }) {
  if (line.role)
    return (
      <Badge isSmall tone={line.tone}>
        <Marked>{line.text}</Marked>
      </Badge>
    )
  return (
    <span class="ellipsis in-tone" data-tone={line.tone}>
      <Marked>{line.text}</Marked>
    </span>
  )
}

function TicketCard({ t, lead, isOn, isMoving, drag }: { t: Ticket; lead: Lead | undefined; isOn: boolean; isMoving: boolean; drag: CardDrag }) {
  const line = statusLine(t, lead)
  return (
    <button type="button" class={`card ticket-card${isOn ? ' sel' : ''}`} data-ticket={t.key} data-moving={isMoving || undefined} data-tone={lead?.[1]?.state === State.Needs ? Tone.Warn : undefined} {...drag} onClick={() => go({ screen: Screen.Tickets, id: t.key })}>
      <span class="ticket-row">
        <span class="mono ticket-key">{t.key}</span>
        <span class="sub">{t.type}</span>
        <span class="grow" />
        {t.points !== undefined && <span class="sub">{t.points} pts</span>}
      </span>
      <span class="ticket-title">{t.title}</span>
      <TicketParent name={t.parent} />
      {(isMoving || line.text) && (
        <span data-status-line class="ticket-line" title={isMoving ? undefined : line.role ? `${line.text} · ${ROLE_NAME[line.role]}` : line.text}>
          {isMoving ? (
            <span class="sub">moving in Jira…</span>
          ) : (
            <StatusLine line={line} />
          )}
          {!isMoving && line.role && <RoleTag role={TICKET_ROLE[line.role]} />}
        </span>
      )}
      {t.startFailed && !t.agents[t.startFailed.role] && (
        <span data-start-failed={t.startFailed.role} title={t.startFailed.message} class="clamp2 ticket-failed">
          <Glyph mark={STATE.failed.glyph} /> {ROLE_NAME[t.startFailed.role]} didn’t start: {failedWhy(t)}
        </span>
      )}
    </button>
  )
}

const JIRA_KEYS = ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN'] as const
const JIRA_NAME: Record<(typeof JIRA_KEYS)[number], string> = { JIRA_SITE: 'Jira site', JIRA_EMAIL: 'Jira email', JIRA_API_TOKEN: 'Jira API token' }

const Mark = { Ok: 'ok', Warn: 'warn', No: 'no', Wait: 'wait' } as const
type Mark = (typeof Mark)[keyof typeof Mark]
const MARK: Record<Mark, Look> = {
  ok: lookOf('✓', Tone.Ok, 'Set'),
  warn: lookOf('▲', Tone.Warn, 'Warning'),
  no: lookOf('✗', Tone.Danger, 'Missing'),
  wait: lookOf('◌', Tone.Quiet, 'Waiting'),
}

function Setup({ v, pick }: { v: View; pick: () => void }) {
  const u = v.setup
  const keysMissing = JIRA_KEYS.filter(k => !u.env[k])
  const c = u.check
  const check: [Mark, string] =
    c.state === CheckState.Ok
      ? ['ok', `Jira says you are ${c.name ?? ''}`]
      : c.state === CheckState.Failed
        ? ['no', c.why === 'auth' ? `Jira refused the token: ${c.err ?? ''}. Check its scopes in Settings › Jira.` : `Couldn’t reach Jira: ${c.err ?? ''}`]
        : ['wait', c.state === CheckState.Running ? 'Asking Jira who you are…' : 'Not run yet']
  const rows: [string, Mark, string][] = [
    ...JIRA_KEYS.map(k => [JIRA_NAME[k], u.env[k] ? 'ok' : 'no', u.env[k] ? 'set' : 'not set: Settings › Jira'] as [string, Mark, string]),
    ['Team board', u.board ? 'ok' : 'no', u.board ? u.boardName || `board ${u.board}` : 'not chosen'],
    ['Atlassian MCP', u.mcp === true ? 'ok' : u.mcp === null ? 'wait' : 'warn', u.mcp === true ? 'set up' : u.mcp === null ? 'checking…' : "not found as \"atlassian\" or the Atlassian plugin: you can browse, but agents can’t assign or move tickets"],
    ...(keysMissing.length ? [] : [['Test call', ...check] as [string, Mark, string]]),
  ]
  const isReady = !keysMissing.length
  const choose = (
    <Button key="board" kind={isReady ? 'main' : undefined} disabled={!isReady} onClick={pick} title={isReady ? undefined : 'Set the Jira login in Settings › Jira first'}>
      Choose a board
    </Button>
  )
  const jira = (
    <Button key="jira" kind={isReady ? undefined : 'main'} onClick={() => go({ screen: Screen.Settings, id: 'jira' })}>
      Set up Jira in Settings…
    </Button>
  )
  return (
    <section aria-label="Set up Tickets" class="stack ticket-setup">
      <h2 class="pane-title">{v.missing.length ? 'Tickets needs a few things before it can show your board' : 'Tickets is ready'}</h2>
      <p class="sub">
        Set the Jira site, email and API token in Settings › Jira. The site and email are kept in <span class="mono">{u.envFile}</span>, the token in your system keyring when there is one, and it is never shown.
      </p>
      <div class="card">
        {rows.map(([name, m, text]) => (
          <div key={name} data-setup={name}>
            <Ink as="b" color={MARK[m].color}><Glyph mark={MARK[m].glyph} /></Ink>
            <span>{name}</span>
            <Ink class="sub" color={m === Mark.No && name === 'Test call' ? MARK.no.color : undefined}>{text}</Ink>
          </div>
        ))}
      </div>
      <div class="ticket-chips">
        <Button onClick={() => void act('POST', '/v1/tickets/refresh')}>
          Check again
        </Button>
        {isReady ? [jira, choose] : [choose, jira]}
      </div>
    </section>
  )
}
