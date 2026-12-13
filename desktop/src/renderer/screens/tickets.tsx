import { useEffect, useRef, useState } from 'preact/hooks'
import { type Agent, D, act, ago, call, enc, go, messageOf, openAgent, opened, useApi, useLive, useNav, useOnce } from '../api.ts'
import { autoFocus, Empty, ICON, Icon, Scrim, STATE, Switch, useEscape } from '../ui.tsx'

type Role = 'work' | 'review' | 'test'
type Ticket = { key: string; title: string; url: string; column: string; type: string; priority?: string; points?: number; parent?: string; lane: 'unassigned' | 'mine'; isMoving: boolean; startFailed: { role: Role; message: string; at: number } | null; agents: Record<Role, string | null> }
type Rule = { column: string; role: Role; isFix: boolean }
type Column = { id: string; name: string; phase: 'todo' | 'doing' | 'done' }
type Check = { state: 'idle' | 'running' | 'ok' | 'failed'; name?: string; why?: string; err?: string }
type View = {
  showDone: boolean
  missing: string[]
  setup: { env: Record<string, boolean>; envFile: string; board: string; boardName: string; mcp: boolean | null; check: Check }
  fetch: { state: 'idle' | 'loading' | 'failed'; why?: string; err?: string }
  fetchedAt: number
  board: { id: string; name: string; sprint: { name: string; ends?: string } | null; columns: Column[] } | null
  rules: Rule[]
  tickets: Ticket[]
}
const ROLE_NAME: Record<Role, string> = { work: 'Worker', review: 'Reviewer', test: 'Tester' }
type Drag = { key: string; lane: Ticket['lane']; column: string }

export function Tickets() {
  const { route } = useNav()
  const { snapshot } = useLive()
  const { data, error, reload } = useApi<View>('/v1/tickets')
  const [picking, setPicking] = useState(false)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [over, setOver] = useState('')
  const [placed, setPlaced] = useState<Record<string, string>>({})
  const pending = !!data && (data.fetch.state === 'loading' || data.setup.check.state === 'running' || (!data.board && data.setup.mcp === null) || (!data.board && !data.missing.length && data.fetch.state === 'idle'))
  useEffect(() => {
    if (!pending) return
    const id = setTimeout(reload, 1000)
    return () => clearTimeout(id)
  }, [pending, data])
  if (!data) return <Empty>{error ?? 'Reading the board…'}</Empty>
  const tab = route.tab === 'automation' ? 'automation' : 'board'
  const agentOf = (id: string | null) => (id ? snapshot?.agents.find(a => a.id === id) : undefined)
  const chosen = data.tickets.find(t => t.key === route.id)
  const columnOf = (t: Ticket) => placed[t.key] ?? t.column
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
            {data.fetch.state === 'loading' ? 'reading…' : data.fetchedAt ? `read ${ago(data.fetchedAt)} ago` : ''}
          </span>
          <button type="button" class="b b-line" onClick={() => void act('POST', '/v1/tickets/refresh')}>
            Refresh
          </button>
          <button type="button" class="b b-line" onClick={() => setPicking(true)}>
            Board…
          </button>
        </header>
        {data.board && (
          <div role="tablist" aria-label="Tickets views" class="tabs">
            <button type="button" role="tab" class="tab" aria-selected={tab === 'board'} onClick={() => go({ screen: 'tickets' })}>
              Board
            </button>
            <button type="button" role="tab" class="tab" aria-selected={tab === 'automation'} onClick={() => go({ screen: 'tickets', tab: 'automation' })}>
              Automation {data.rules.length > 0 && <span class="pill">{data.rules.length}</span>}
            </button>
          </div>
        )}
        {data.fetch.state === 'failed' && !data.missing.length && <div class="banner">{data.fetch.err ?? data.fetch.why ?? 'Jira did not answer.'}</div>}
        {data.board && tab === 'automation' ? (
          <Automation columns={data.board.columns} rules={data.rules} saved={reload} />
        ) : data.board ? (
          <div class="stack" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 14, overflow: 'auto' }}>
            {(['unassigned', 'mine'] as const).map(lane => {
              const rows = data.tickets.filter(t => t.lane === lane)
              const cols = data.board?.columns ?? []
              return (
                <section key={lane} aria-label={lane === 'mine' ? 'Mine' : 'Unassigned'} style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: lane === 'mine' ? '1.2 1 0' : '1 1 0' }}>
                  <h2 class="sub" style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.06em' }}>
                    {lane === 'mine' ? 'MINE' : 'UNASSIGNED'} · {rows.length}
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
                          {(c.phase !== 'done' || data.showDone) &&
                            cards.map(t => {
                              const agents = (Object.keys(t.agents) as Role[]).map(r => [r, agentOf(t.agents[r])] as const).filter(([, a]) => a)
                              const lead = agents.find(([, a]) => a?.state === 'needs') ?? agents.find(([, a]) => a?.state === 'working') ?? agents[0]
                              const s = lead?.[1] ? STATE[lead[1].state] : null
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
                                  onClick={() => go({ screen: 'tickets', id: t.key })}
                                  style={{ gap: 5, padding: '9px 10px', opacity: moving ? 0.6 : undefined, cursor: moving ? 'progress' : 'grab', background: on ? '#1f2625' : undefined, borderColor: on ? 'var(--patina)' : lead?.[1]?.state === 'needs' ? 'rgba(255, 160, 77, 0.5)' : undefined }}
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
                                  <span style={{ fontSize: 11.5, color: moving ? 'var(--subtext0)' : (s?.color ?? 'var(--subtext0)') }}>{moving ? 'moving in Jira…' : lead?.[1] ? `${s?.glyph} ${s?.name} · ${ROLE_NAME[lead[0]].toLowerCase()}` : [t.priority, t.parent].filter(Boolean).join(' · ')}</span>
                                  {t.startFailed && !t.agents[t.startFailed.role] && (
                                    <span data-start-failed={t.startFailed.role} title={t.startFailed.message} style={{ fontSize: 11.5, color: 'var(--red)', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
                                      ✗ {ROLE_NAME[t.startFailed.role]} didn't start: {failedWhy(t)}
                                    </span>
                                  )}
                                </button>
                              )
                            })}
                          {c.phase === 'done' && !data.showDone && cards.length > 0 && (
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
          data.missing.length > 0 ? <Setup v={data} pick={() => setPicking(true)} /> : data.fetch.state !== 'failed' && <Empty>Reading the board…</Empty>
        )}
      </main>
      {chosen && <Drawer key={chosen.key} t={chosen} agentOf={agentOf} />}
      {picking && <BoardPicker close={() => setPicking(false)} />}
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
    c.state === 'ok'
      ? ['ok', `Jira says you are ${c.name ?? ''}`]
      : c.state === 'failed'
        ? ['no', c.why === 'auth' ? `Jira refused the token: ${c.err ?? ''}. Check its scopes below.` : `Couldn't reach Jira: ${c.err ?? ''}`]
        : ['wait', c.state === 'running' ? 'Asking Jira who you are…' : 'Not run yet']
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
        <button type="button" class={keysMissing.length ? 'b b-accent' : 'b b-line'} onClick={() => go({ screen: 'settings', id: 'jira' })}>
          Set up Jira in Settings…
        </button>
        <button type="button" class="b b-line" onClick={() => void act('POST', '/v1/tickets/refresh')}>
          Check again
        </button>
      </div>
    </section>
  )
}

function Drawer({ t, agentOf }: { t: Ticket; agentOf: (id: string | null) => Agent | undefined }) {
  const [isFix, setIsFix] = useState<Record<Role, boolean>>({ work: true, review: true, test: true })
  const [busy, once] = useOnce()
  useEscape(() => go({ screen: 'tickets' }))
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
          <button type="button" class="icon-btn" aria-label="Close" onClick={() => go({ screen: 'tickets' })}>
            ×
          </button>
        </span>
        <h2 style={{ fontSize: 16 }}>{t.title}</h2>
      </header>
      <section aria-label="Agents" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 18 }}>
        <h3 style={{ fontSize: 13 }}>Agents</h3>
        {(['work', 'review', 'test'] as const).map(role => {
          const a = agentOf(t.agents[role])
          const s = a ? (a.isStopped ? STATE.stopped : STATE[a.state]) : null
          return (
            <div key={role} data-role={role} style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', borderRadius: 10, background: 'var(--base)', border: `1px solid ${a?.state === 'needs' ? 'rgba(255, 160, 77, 0.5)' : 'var(--surface0)'}` }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ color: s?.color ?? 'var(--subtext0)', width: 14 }}>{s?.glyph ?? '○'}</span>
                <span class="grow" style={{ display: 'flex', flexDirection: 'column' }}>
                  <b>{ROLE_NAME[role]}</b>
                  <span class="sub ellipsis" style={{ fontSize: 11.5 }}>
                    {a ? `${s?.name}${a.branch ? ` · ⑂ ${a.branch}` : ''}` : 'Not started'}
                  </span>
                </span>
                {a && (
                  <button type="button" class="b b-line" onClick={() => openAgent(a)}>
                    Open
                  </button>
                )}
              </div>
              {!a && t.startFailed?.role === role && (
                <span class="sub" style={{ fontSize: 11.5, color: 'var(--red)' }}>
                  A rule couldn't start it: {failedWhy(t)}
                </span>
              )}
              {!a && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {role !== 'work' && (
                    <Switch label={`${ROLE_NAME[role]} may fix`} on={isFix[role]} onChange={v => setIsFix(x => ({ ...x, [role]: v }))}>
                      Fixes allowed
                    </Switch>
                  )}
                  <span class="grow" />
                  <button type="button" class="b b-fill" disabled={busy} onClick={() => void once(() => act('POST', `/v1/tickets/${enc(t.key)}/agents`, role === 'work' ? { role } : { role, isFix: isFix[role] }))}>
                    Start {ROLE_NAME[role].toLowerCase()}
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

const failedWhy = (t: Ticket): string => {
  const m = t.startFailed?.message ?? ''
  return m.startsWith(`${t.key}: `) ? m.slice(t.key.length + 2) : m
}

const sameRule = (a: Rule, b: Rule) => a.column === b.column && a.role === b.role

function Automation({ columns, rules, saved }: { columns: Column[]; rules: Rule[]; saved: () => void }) {
  const [column, setColumn] = useState(columns.find(c => c.phase === 'doing')?.id ?? columns[0]?.id ?? '')
  const [role, setRole] = useState<Role>('review')
  const [isFix, setIsFix] = useState(true)
  const [isAdding, setIsAdding] = useState(false)
  const [busy, once] = useOnce()
  const nameOf = (id: string) => columns.find(c => c.id === id)?.name ?? `a column no longer on the board (${id})`
  const save = (next: Rule[]) =>
    once(() =>
      act('PUT', '/v1/tickets/rules', { rules: next }).then(r => {
        saved()
        return r.isOk
      }),
    )
  const draft: Rule = { column, role, isFix: role !== 'work' && isFix }
  const taken = rules.some(r => sameRule(r, draft))
  return (
    <div class="stack" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 18, overflow: 'auto', maxWidth: 760 }}>
      <section aria-label="Rules" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20 }}>
          <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h2 style={{ fontSize: 15 }}>Rules</h2>
            <p class="sub">When you move a ticket into a column on this board, start an agent on it, as Start would in its drawer. A ticket that already has that agent doesn't get a second one, and moves made in Jira start nothing.</p>
          </span>
          {rules.length > 0 && (
            <button type="button" class="b b-line" disabled={isAdding} onClick={() => setIsAdding(true)}>
              <Icon d={ICON.plus} size={12} width={2.4} />
              Add rule
            </button>
          )}
        </div>
        {!rules.length && !isAdding && (
          <div data-rules-empty style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 10, padding: '18px 20px', border: '1px dashed var(--surface1)', borderRadius: 12 }}>
            <b style={{ fontWeight: 600 }}>No automation rules</b>
            <span class="sub" style={{ fontSize: 12.5 }}>
              Moving a ticket starts no agent. Add a rule to start a worker, reviewer or tester when a ticket enters a column.
            </span>
            <button type="button" class="b b-fill" disabled={!columns.length} onClick={() => setIsAdding(true)}>
              <Icon d={ICON.plus} size={12} width={2.4} />
              Add rule
            </button>
          </div>
        )}
        {rules.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {columns
              .map(c => c.id)
              .concat(rules.map(r => r.column).filter(id => !columns.some(c => c.id === id)))
              .flatMap(id => rules.filter(r => r.column === id))
              .map(r => (
                <div key={`${r.column}:${r.role}`} class="card" data-rule={`${r.column}:${r.role}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: '10px 12px' }}>
                  <span class="grow">
                    When a ticket enters <b>{nameOf(r.column)}</b>, start the <b>{ROLE_NAME[r.role].toLowerCase()}</b>
                    {r.role !== 'work' && <span class="sub">{r.isFix ? ' · fixes allowed' : ' · reports only'}</span>}
                  </span>
                  <button type="button" class="icon-btn" disabled={busy} aria-label={`Remove the rule for ${nameOf(r.column)} and the ${ROLE_NAME[r.role].toLowerCase()}`} title="Remove rule" onClick={() => void save(rules.filter(x => !sameRule(x, r)))}>
                    <Icon d={ICON.close} size={14} width={2.2} />
                  </button>
                </div>
              ))}
          </div>
        )}
        {isAdding && (
          <form
            aria-label="Add a rule"
            style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '16px 16px 14px', border: '1px solid var(--patina)', borderRadius: 12, background: '#121615' }}
            onSubmit={e => {
              e.preventDefault()
              if (!taken && column) void save([...rules, draft]).then(isOk => isOk && setIsAdding(false))
            }}
          >
            <b style={{ fontWeight: 600, fontSize: 14 }}>New rule</b>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
              <span>When a ticket enters</span>
              <select class="field" aria-label="Column" value={column} onChange={e => setColumn((e.target as HTMLSelectElement).value)}>
                {columns.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <span>start the</span>
              <select class="field" aria-label="Agent" value={role} onChange={e => setRole((e.target as HTMLSelectElement).value as Role)}>
                {(['work', 'review', 'test'] as const).map(r => (
                  <option key={r} value={r}>
                    {ROLE_NAME[r].toLowerCase()}
                  </option>
                ))}
              </select>
              {role !== 'work' && (
                <Switch label="Rule's agent may fix" on={isFix} onChange={setIsFix}>
                  Fixes allowed
                </Switch>
              )}
            </div>
            {taken && (
              <span class="sub" style={{ fontSize: 12, color: 'var(--yellow)' }}>
                That column already starts this agent.
              </span>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 12, borderTop: '1px solid var(--surface0)' }}>
              <span class="grow" />
              <button type="button" class="b b-line" onClick={() => setIsAdding(false)}>
                Cancel
              </button>
              <button type="submit" class="b b-fill" disabled={busy || taken || !column}>
                Save rule
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  )
}

type BoardChoice = { id: string; name: string; project?: string }
type BoardList = { boards: BoardChoice[] } | { why: string }

const BOARDS_FOR_MS = 5 * 60 * 1000
let boardList: { at: number; got: Promise<BoardList> } | null = null

const askBoards = (q: string): Promise<BoardList> =>
  call<{ boards: BoardChoice[] }>('GET', `/v1/tickets/boards?q=${enc(q)}`).then(r => (r.status === 200 ? { boards: r.body.boards } : { why: messageOf(r).message }))

// Every board Jira lists, read once and kept a few minutes, so the picker opens with them all.
export function loadBoards(): Promise<BoardList> {
  if (boardList && Date.now() - boardList.at < BOARDS_FOR_MS) return boardList.got
  const got = askBoards('')
  const mine = { at: Date.now(), got }
  boardList = mine
  void got.then(v => {
    if ('why' in v && boardList === mine) boardList = null
  })
  return got
}

const matches = (b: BoardChoice, words: string): boolean => `${b.name} ${b.project ?? ''}`.toLowerCase().includes(words)

export function BoardPicker({ close }: { close: () => void }) {
  const [q, setQ] = useState('')
  const [all, setAll] = useState<BoardChoice[] | null>(null)
  const [found, setFound] = useState<BoardChoice[] | null>(null)
  const [why, setWhy] = useState('')
  const asked = useRef(0)
  useEffect(() => {
    void loadBoards().then(v => ('why' in v ? setWhy(v.why) : setAll(v.boards)))
  }, [])
  const words = q.trim().toLowerCase()
  const near = all ? all.filter(b => !words || matches(b, words)) : null
  useEffect(() => {
    setFound(null)
    if (!words || !near || near.length) return
    const mine = ++asked.current
    const timer = setTimeout(() => {
      void askBoards(words).then(v => {
        if (mine !== asked.current) return
        if ('why' in v) setWhy(v.why)
        else setFound(v.boards)
      })
    }, 300)
    return () => clearTimeout(timer)
  }, [words, all])
  const shown = near?.length ? near : found
  const pick = async (b: BoardChoice) => {
    const res = await act('PUT', '/v1/tickets/board', { boardId: b.id, name: b.name, project: b.project })
    if (res.isOk) {
      close()
      void act('POST', '/v1/tickets/refresh')
    }
  }
  return (
    <>
      <Scrim close={close} />
      <div role="dialog" aria-modal="true" aria-label="Pick a board" class="dialog" style={{ top: 120, transform: 'translateX(-50%)', width: 'min(520px, 92vw)' }}>
        <header>
          <h2 class="grow" style={{ fontSize: 15 }}>
            Pick a board
          </h2>
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            ×
          </button>
        </header>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 16 }}>
          <form
            onSubmit={e => {
              e.preventDefault()
              if (shown?.length === 1) void pick(shown[0])
            }}
          >
            <input aria-label="Board name" class="field" ref={autoFocus} placeholder="Type part of the board's name" value={q} onInput={e => setQ((e.target as HTMLInputElement).value)} style={{ width: '100%', outline: 'none' }} />
          </form>
          {why && <div class="banner">{why}</div>}
          <div class="stack" role="listbox" aria-label="Boards" style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 360, overflow: 'auto' }}>
            {!all && !why && <span class="sub">Reading your boards from Jira…</span>}
            {shown?.map(b => (
              <button type="button" key={b.id} role="option" class="link row" onClick={() => void pick(b)} style={{ display: 'flex', gap: 10, padding: '8px 10px', borderRadius: 8 }}>
                <span class="grow">{b.name}</span>
                <span class="sub mono" style={{ fontSize: 11.5 }}>
                  {b.project}
                </span>
              </button>
            ))}
            {words && near && !near.length && !found && <span class="sub">Looking in Jira…</span>}
            {words && near && !near.length && found && !found.length && <span class="sub">No board's name has that in it.</span>}
          </div>
        </div>
      </div>
    </>
  )
}
