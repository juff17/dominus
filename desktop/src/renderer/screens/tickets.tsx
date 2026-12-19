import { useEffect, useState } from 'preact/hooks'
import { PromptBox } from '../dictation/promptbox.tsx'
import { BoardPicker } from './boardpicker.tsx'
import { CreateTicket, Drafts, useDrafts } from './drafts.tsx'
import { TICKET_ROLE } from './role-model.ts'
import { RoleTag } from './roles.tsx'
import { type Column, Phase, ROLE_NAME, Role } from './ticket-model.ts'
import { type Agent, D, Screen, State, act, ago, enc, go, openAgent, opened, useApi, useLive, useNav, useOnce } from '../api.ts'
import { Empty, ICON, Icon, STATE, Search, Switch, useEscape } from '../ui.tsx'
import { EnvironmentFacts, EnvironmentMenu, useEnvironments } from './environments.tsx'
import { type MoreAction, MoreActions } from './moreactions.tsx'
import { PrSection, endedText, reopenAgent, statusLine } from './ticket-pr.tsx'
import { type Ended, type TicketPr, howOf } from './ticket-trail.ts'
import { DraftState } from './draft-model.ts'
import { PopPageButton } from './popout.tsx'
import { onBoard, statusOf } from './ticket-search.ts'

export const Lane = { Unassigned: 'unassigned', Mine: 'mine' } as const
type Lane = (typeof Lane)[keyof typeof Lane]
export type Ticket = { key: string; title: string; url: string; column: string; type: string; priority?: string; points?: number; parent?: string; assignee?: { id?: string; name?: string }; lane: Lane; isMoving: boolean; startFailed: { role: Role; message: string; at: number } | null; agents: Record<Role, string | null>; pr?: TicketPr | null; ended?: Partial<Record<Role, Ended>> }
const CheckState = { Idle: 'idle', Running: 'running', Ok: 'ok', Failed: 'failed' } as const
type CheckState = (typeof CheckState)[keyof typeof CheckState]
type Check = { state: CheckState; name?: string; why?: string; err?: string }
const FetchState = { Idle: 'idle', Loading: 'loading', Failed: 'failed' } as const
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
type Drag = { key: string; lane: Ticket['lane']; column: string }

export function Tickets() {
  const { route } = useNav()
  const { snapshot } = useLive()
  const { data, error, reload } = useApi<View>('/v1/tickets')
  const [picking, setPicking] = useState(false)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [over, setOver] = useState('')
  const [placed, setPlaced] = useState<Record<string, string>>({})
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
  if (!data) return <Empty>{error ?? 'Reading the board…'}</Empty>
  const tab = route.tab === 'drafts' || route.tab === 'history' ? route.tab : 'board'
  const inDrafts = tab === 'drafts' || tab === 'history'
  const agentOf = (id: string | null) => (id ? snapshot?.agents.find(a => a.id === id) : undefined)
  const chosen = tab === 'board' ? data.tickets.find(t => t.key === route.id) : undefined
  const columnOf = (t: Ticket) => placed[t.key] ?? t.column
  const matching = data.tickets.filter(t => onBoard(t, statusOf(columnOf(t), data.board?.columns ?? []), q))
  const takes = (lane: Ticket['lane'], column: string) => !!drag && drag.lane === lane && drag.column !== column
  const drop = (d: Drag, column: string) => {
    setPlaced(p => ({ ...p, [d.key]: column }))
    void act('POST', `/v1/tickets/${enc(d.key)}/move`, { columnId: column }).finally(() => {
      setPlaced(p => {
        const rest = { ...p }
        delete rest[d.key]
        return rest
      })
      reload()
    })
  }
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
          <span class="sub" style={{ fontSize: 12 }}>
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
                  <h2 class="sub" style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.06em' }}>
                    {lane === Lane.Mine ? 'MINE' : 'UNASSIGNED'} · {rows.length}
                  </h2>
                  <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols.length || 1}, minmax(180px, 1fr))`, gap: 10 }}>
                    {cols.map(c => {
                      const cards = rows.filter(t => columnOf(t) === c.id || columnOf(t) === c.name)
                      const spot = `${lane}:${c.id}`
                      return (
                        // biome-ignore lint/a11y/useSemanticElements: a board column that takes dropped cards, not a form's fieldset
                        <div
                          key={c.id}
                          role="group"
                          aria-label={c.name}
                          data-column={c.id}
                          onDragOver={e => {
                            if (!takes(lane, c.id)) return
                            e.preventDefault()
                            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
                            if (over !== spot) setOver(spot)
                          }}
                          onDragLeave={e => {
                            if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null) && over === spot) setOver('')
                          }}
                          onDrop={e => {
                            e.preventDefault()
                            const d = drag
                            setDrag(null)
                            setOver('')
                            if (d && takes(lane, c.id)) drop(d, c.id)
                          }}
                          style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: 10, background: 'var(--mantle)', minWidth: 0, outline: over === spot ? '1px dashed var(--patina)' : undefined, outlineOffset: -1 }}
                        >
                          <span style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600 }}>
                            <span>{c.name}</span>
                            <span class="pill">{cards.length}</span>
                          </span>
                          {(c.phase !== Phase.Done || data.showDone) &&
                            cards.map(t => {
                              const agents = (Object.keys(t.agents) as Role[]).map(r => [r, agentOf(t.agents[r])] as const).filter(([, a]) => a)
                              const lead = agents.find(([, a]) => a?.state === State.Needs) ?? agents.find(([, a]) => a?.state === State.Working) ?? agents[0]
                              const line = statusLine(t, lead)
                              const on = t.key === chosen?.key
                              const moving = t.isMoving || t.key in placed
                              return (
                                <button
                                  type="button"
                                  key={t.key}
                                  class="link card"
                                  data-ticket={t.key}
                                  data-moving={moving || undefined}
                                  draggable={!moving}
                                  onDragStart={e => {
                                    e.dataTransfer?.setData('text/plain', t.key)
                                    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
                                    setDrag({ key: t.key, lane, column: columnOf(t) })
                                  }}
                                  onDragEnd={() => {
                                    setDrag(null)
                                    setOver('')
                                  }}
                                  onClick={() => go({ screen: Screen.Tickets, id: t.key })}
                                  style={{ gap: 5, padding: '9px 10px', opacity: moving ? 0.6 : undefined, cursor: moving ? 'progress' : 'grab', background: on ? '#1f2625' : undefined, borderColor: on ? 'var(--patina)' : lead?.[1]?.state === State.Needs ? 'rgba(255, 160, 77, 0.5)' : undefined }}
                                >
                                  <span style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11.5 }}>
                                    <span class="mono" style={{ color: 'var(--patina)', fontWeight: 600 }}>
                                      {t.key}
                                    </span>
                                    <span class="sub">{t.type}</span>
                                    <span class="grow" />
                                    {t.points !== undefined && <span class="sub">{t.points} pts</span>}
                                  </span>
                                  <span style={{ fontWeight: 500 }}>{t.title}</span>
                                  <span data-status-line class="ellipsis" style={{ fontSize: 11.5, color: moving ? 'var(--subtext0)' : line.color }} title={moving ? undefined : line.role ? `${line.text} · ${ROLE_NAME[line.role]}` : line.text}>
                                    {moving ? 'moving in Jira…' : line.text}
                                    {!moving && line.role && (
                                      <>
                                        {' '}
                                        <RoleTag role={TICKET_ROLE[line.role]} />
                                      </>
                                    )}
                                  </span>
                                  {t.startFailed && !t.agents[t.startFailed.role] && (
                                    <span data-start-failed={t.startFailed.role} title={t.startFailed.message} style={{ fontSize: 11.5, color: 'var(--red)', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
                                      ✗ {ROLE_NAME[t.startFailed.role]} didn't start: {failedWhy(t)}
                                    </span>
                                  )}
                                </button>
                              )
                            })}
                          {c.phase === Phase.Done && !data.showDone && cards.length > 0 && (
                            <span class="sub" style={{ fontSize: 12 }}>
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
      {chosen && <Drawer key={chosen.key} t={chosen} agentOf={agentOf} />}
      {picking && <BoardPicker close={() => setPicking(false)} />}
      {creating && <CreateTicket close={() => setCreating(false)} />}
    </div>
  )
}

const JIRA_KEYS = ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN'] as const
const JIRA_NAME: Record<(typeof JIRA_KEYS)[number], string> = { JIRA_SITE: 'Jira site', JIRA_EMAIL: 'Jira email', JIRA_API_TOKEN: 'Jira API token' }

const MARK = {
  ok: { glyph: '✓', color: 'var(--green)' },
  warn: { glyph: '!', color: 'var(--yellow)' },
  no: { glyph: '✗', color: 'var(--red)' },
  wait: { glyph: '…', color: 'var(--subtext0)' },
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
      <h2 style={{ fontSize: 15 }}>{v.missing.length ? 'Tickets needs a few things before it can show your board' : 'Tickets is ready'}</h2>
      <p class="sub">
        Set the Jira site, email and API token in Settings › Jira. The site and email are kept in <span class="mono">{u.envFile}</span>, the token in your system keyring when there is one, and it is never shown.
      </p>
      <div class="card" style={{ display: 'grid', gridTemplateColumns: '20px minmax(120px, max-content) minmax(0, 1fr)', gap: '10px 12px', alignItems: 'baseline' }}>
        {rows.map(([name, m, text]) => (
          <div key={name} data-setup={name} style={{ display: 'contents' }}>
            <span style={{ color: MARK[m].color, fontWeight: 700 }}>{MARK[m].glyph}</span>
            <span>{name}</span>
            <span style={{ color: m === 'no' && name === 'Test call' ? 'var(--red)' : 'var(--subtext0)', minWidth: 0 }}>{text}</span>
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

export function Drawer({ t, agentOf, close = () => void go({ screen: Screen.Tickets }) }: { t: Ticket; agentOf: (id: string | null) => Agent | undefined; close?: () => void }) {
  const [isFix, setIsFix] = useState<Record<Role, boolean>>({ work: true, review: true, test: true })
  const [busy, once] = useOnce()
  const [details, setDetails] = useState<Partial<Record<Role, string>>>({})
  const environments = useEnvironments()
  const [environmentId, setEnvironmentId] = useState('')
  const environment = environments.isAllowed ? environments.list.find(e => e.id === environmentId) : undefined
  const setDetail = (role: Role, text: string | undefined) => setDetails(x => ({ ...x, [role]: text }))
  useEscape(() => (Object.values(details).some(x => x !== undefined) ? setDetails({}) : close()))
  const start = (role: Role) =>
    void once(async () => {
      const context = details[role] ?? ''
      const r = await act('POST', `/v1/tickets/${enc(t.key)}/agents`, { role, ...(role === Role.Work ? {} : { isFix: isFix[role] }), ...(context.trim() ? { context } : {}), ...(role === Role.Test && environment ? { environmentId: environment.id } : {}) })
      if (r.isOk) setDetail(role, undefined)
    })
  return (
    <aside aria-label={t.key} class="drawer" style={{ width: 360 }}>
      <header style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '18px 18px 14px', borderBottom: '1px solid var(--surface0)' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
          <span class="mono" style={{ color: 'var(--patina)', fontWeight: 600 }}>
            {t.key}
          </span>
          <span class="sub">{[t.type, t.points !== undefined ? `${t.points} pts` : '', t.priority].filter(Boolean).join(' · ')}</span>
          <span class="grow" />
          <button type="button" class="b b-line" onClick={() => void D().open.url(t.url).then(opened)}>
            Jira ↗
          </button>
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            ×
          </button>
        </span>
        <h2 style={{ fontSize: 16 }}>{t.title}</h2>
      </header>
      {t.pr && <PrSection pr={t.pr} />}
      <section aria-label="Agents" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 18 }}>
        <h3 style={{ fontSize: 13 }}>Agents</h3>
        {(['work', 'review', 'test'] as const).map(role => {
          const a = agentOf(t.agents[role])
          const s = a ? (a.isStopped ? STATE.stopped : STATE[a.state]) : null
          const e = a ? undefined : t.ended?.[role]
          const h = e ? howOf(e) : null
          const name = ROLE_NAME[role].toLowerCase()
          const detail = details[role]
          const isOpen = detail !== undefined
          return (
            <div key={role} data-role={role} style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', borderRadius: 10, background: 'var(--base)', border: `1px solid ${a?.state === State.Needs ? 'rgba(255, 160, 77, 0.5)' : 'var(--surface0)'}` }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ color: s?.color ?? h?.color ?? 'var(--subtext0)', width: 14 }}>{s?.glyph ?? h?.glyph ?? '○'}</span>
                <span class="grow" style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                  <span style={{ display: 'flex' }}>
                    <RoleTag role={TICKET_ROLE[role]} />
                  </span>
                  <span class="sub" style={{ display: 'flex', gap: 5, minWidth: 0, fontSize: 11.5 }}>
                    <span class="ellipsis" data-ended={e?.how} title={e && endedText(e)}>
                      {a ? `${s?.name}${a.branch ? ` · ⑂ ${a.branch}` : ''}` : e ? endedText(e) : 'Not started'}
                    </span>
                    {!a && (
                      <>
                        <span aria-hidden="true">·</span>
                        <button type="button" class="link quiet-link" aria-expanded={isOpen} aria-label={`${isOpen ? 'Remove' : 'Add'} details for the ${name}`} onClick={() => setDetail(role, isOpen ? undefined : '')}>
                          {isOpen ? 'Remove details' : 'Add details'}
                        </button>
                      </>
                    )}
                  </span>
                </span>
                {a && (
                  <button type="button" class="b b-line" onClick={() => openAgent(a)}>
                    Open
                  </button>
                )}
                {e?.id && (
                  <button type="button" class="b b-line" disabled={busy || !e.hasFolder} title={e.hasFolder ? undefined : 'Its worktree is gone, so it can only be reopened from History'} onClick={() => void once(() => reopenAgent(t.key, role))}>
                    Reopen
                  </button>
                )}
              </div>
              {!a && t.startFailed?.role === role && (
                <span class="sub" style={{ fontSize: 11.5, color: 'var(--red)' }}>
                  A rule couldn't start it: {failedWhy(t)}
                </span>
              )}
              {!a && isOpen && <DetailsField ticket={t.key} role={role} text={detail} set={text => setDetail(role, text)} />}
              {!a && role === Role.Test && environment && <EnvironmentFacts e={environment} leavesSandbox={environments.leavesSandbox} />}
              {!a && (
                <div style={{ display: 'flex', alignItems: 'center', gap: role === Role.Test ? 5 : 8 }}>
                  {role !== Role.Work && <FixSwitch role={role} on={isFix[role]} set={v => setIsFix(x => ({ ...x, [role]: v }))} />}
                  <span class="grow" />
                  {role === Role.Test && environments.isLoaded && <EnvironmentMenu list={environments.list} isAllowed={environments.isAllowed} value={environment?.id ?? ''} set={setEnvironmentId} />}
                  <button type="button" class="b b-fill" disabled={busy} onClick={() => start(role)}>
                    Start {name}
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </section>
    </aside>
  )
}

function FixSwitch({ role, on, set }: { role: Role; on: boolean; set: (v: boolean) => void }) {
  return (
    <Switch label={`${ROLE_NAME[role]} may fix`} on={on} onChange={set}>
      Fixes allowed
    </Switch>
  )
}

type Chip = { id: string; label: string; text: string }

function DetailsField({ ticket, role, text, set }: { ticket: string; role: Role; text: string; set: (text: string) => void }) {
  const { data } = useApi<{ max: number; chips: Chip[] }>(`/v1/tickets/${enc(ticket)}/context?role=${role}`)
  const max = data?.max ?? 2000
  const name = ROLE_NAME[role].toLowerCase()
  const add = (c: Chip) => set((text.trim() ? `${text.trimEnd()}\n\n${c.text}` : c.text).slice(0, max))
  return (
    <div data-details={role} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <label class="lbl" for={`context-${role}`}>
        What should the {name} know that the ticket doesn't say?
      </label>
      <PromptBox id={`context-${role}`} label={`What should the ${name} know that the ticket doesn't say?`} rows={4} maxLength={max} isFocused placeholder="Optional" value={text} onChange={set} />
      {!!data?.chips.length && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {data.chips.map(c => (
            <button type="button" key={c.id} class="b b-line" data-chip={c.id} title={c.text} disabled={text.includes(c.text)} onClick={() => add(c)}>
              + {c.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const failedWhy = (t: Ticket): string => {
  const m = t.startFailed?.message ?? ''
  return m.startsWith(`${t.key}: `) ? m.slice(t.key.length + 2) : m
}
