import { useEffect, useState } from 'preact/hooks'
import { BoardPicker } from './boardpicker.tsx'
import { CreateTicket, Drafts, useDrafts } from './drafts.tsx'
import { type Agent, D, act, ago, enc, go, openAgent, opened, useApi, useLive, useNav, useOnce } from '../api.ts'
import { Empty, ICON, Icon, STATE, Switch, useEscape } from '../ui.tsx'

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
  const [creating, setCreating] = useState(false)
  const drafts = useDrafts().data
  const openDrafts = drafts?.drafts.filter(d => d.state !== 'filed').length ?? 0
  const pending = !!data && (data.fetch.state === 'loading' || data.setup.check.state === 'running' || (!data.board && data.setup.mcp === null) || (!data.board && !data.missing.length && data.fetch.state === 'idle'))
  useEffect(() => {
    if (!pending) return
    const id = setTimeout(reload, 1000)
    return () => clearTimeout(id)
  }, [pending, data])
  if (!data) return <Empty>{error ?? 'Reading the board…'}</Empty>
  const tab = route.tab === 'automation' || route.tab === 'drafts' || route.tab === 'history' ? route.tab : 'board'
  const inDrafts = tab === 'drafts' || tab === 'history'
  const agentOf = (id: string | null) => (id ? snapshot?.agents.find(a => a.id === id) : undefined)
  const chosen = tab === 'board' ? data.tickets.find(t => t.key === route.id) : undefined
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
          {data.board && (
            <button type="button" class="b b-fill" onClick={() => setCreating(true)}>
              <Icon d={ICON.plus} size={12} width={2.4} />
              Create ticket
            </button>
          )}
        </header>
        {data.board && (
          <div role="tablist" aria-label="Tickets views" class="tabs">
            <button type="button" role="tab" class="tab" aria-selected={tab === 'board'} onClick={() => go({ screen: 'tickets' })}>
              Board
            </button>
            <button type="button" role="tab" class="tab" aria-selected={inDrafts} onClick={() => go({ screen: 'tickets', tab: 'drafts' })}>
              Drafts {openDrafts > 0 && <span class="pill">{openDrafts}</span>}
            </button>
            <button type="button" role="tab" class="tab" aria-selected={tab === 'automation'} onClick={() => go({ screen: 'tickets', tab: 'automation' })}>
              Automation {data.rules.length > 0 && <span class="pill">{data.rules.length}</span>}
            </button>
          </div>
        )}
        {data.fetch.state === 'failed' && !data.missing.length && <div class="banner">{data.fetch.err ?? data.fetch.why ?? 'Jira did not answer.'}</div>}
        {data.board && inDrafts ? (
          <Drafts history={tab === 'history'} chosen={route.id} />
        ) : data.board && tab === 'automation' ? (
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
const ROLES = ['work', 'review', 'test'] as const
const RULE_GRID = { display: 'grid', gridTemplateColumns: '1.25fr 1fr 150px 64px', gap: 8, alignItems: 'center' }
const FIX_NAME = { fix: 'Fixes allowed', report: 'Reports only' }

function Automation({ columns, rules, saved }: { columns: Column[]; rules: Rule[]; saved: () => void }) {
  const [column, setColumn] = useState('')
  const [role, setRole] = useState<Role | ''>('')
  const [isFix, setIsFix] = useState(false)
  const [savedRule, setSavedRule] = useState('')
  const [busy, once] = useOnce()
  useEffect(() => {
    if (!savedRule) return
    const id = setTimeout(() => setSavedRule(''), 1600)
    return () => clearTimeout(id)
  }, [savedRule])
  const nameOf = (id: string) => columns.find(c => c.id === id)?.name ?? `a column no longer on the board (${id})`
  const idOf = (r: Rule) => `${r.column}:${r.role}`
  const isTaken = (r: Rule, except?: Rule) => rules.some(x => sameRule(x, r) && !(except && sameRule(x, except)))
  const save = (next: Rule[], changed?: Rule) =>
    once(() =>
      act('PUT', '/v1/tickets/rules', { rules: next }).then(r => {
        saved()
        if (r.isOk && changed) setSavedRule(idOf(changed))
        return r.isOk
      }),
    )
  const change = (r: Rule, edit: Partial<Rule>) => {
    const next = { ...r, ...edit }
    const rule = { ...next, isFix: next.role !== 'work' && next.isFix }
    if (isTaken(rule, r)) return
    void save(
      rules.map(x => (sameRule(x, r) ? rule : x)),
      rule,
    )
  }
  const draft: Rule | null = column && role ? { column, role, isFix: role !== 'work' && isFix } : null
  const canAdd = !!draft && !isTaken(draft)
  const add = () => {
    if (!draft || !canAdd) return
    void save([...rules, draft], draft).then(isOk => {
      if (!isOk) return
      setColumn('')
      setRole('')
      setIsFix(false)
    })
  }
  const ordered = columns
    .map(c => c.id)
    .concat(rules.map(r => r.column).filter(id => !columns.some(c => c.id === id)))
    .filter((id, i, all) => all.indexOf(id) === i)
    .flatMap(id => rules.filter(r => r.column === id))
  const columnOptions = (r: Rule | null, current?: string) => (
    <>
      {columns.map(c => {
        const taken = !!r && isTaken({ ...r, column: c.id }, r)
        return (
          <option key={c.id} value={c.id} disabled={taken}>
            {taken ? `${c.name} · already starts the ${ROLE_NAME[r.role].toLowerCase()}` : c.name}
          </option>
        )
      })}
      {current && !columns.some(c => c.id === current) && <option value={current}>{nameOf(current)}</option>}
    </>
  )
  const roleOptions = (col: string, except?: Rule) =>
    ROLES.map(x => {
      const taken = !!col && isTaken({ column: col, role: x, isFix: false }, except)
      return (
        <option key={x} value={x} disabled={taken}>
          {taken ? `${ROLE_NAME[x].toLowerCase()} · already set for ${nameOf(col)}` : ROLE_NAME[x].toLowerCase()}
        </option>
      )
    })
  return (
    <div class="stack" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 18, overflow: 'auto', maxWidth: 760 }}>
      <section aria-label="Rules" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <span style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h2 style={{ fontSize: 15 }}>Rules</h2>
          <p class="sub">When you move a ticket into a column on this board, start an agent on it, as Start would in its drawer. A ticket that already has that agent doesn't get a second one, and moves made in Jira start nothing.</p>
        </span>
        <div data-rules style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div class="lbl" aria-hidden="true" style={{ ...RULE_GRID, padding: '0 12px 4px' }}>
            <span>When a ticket enters</span>
            <span>Start the</span>
            <span>Fixes</span>
            <span />
          </div>
          {ordered.map(r => (
            <div key={idOf(r)} data-rule={idOf(r)} class="rule-row" style={{ ...RULE_GRID, padding: '5px 8px 5px 4px', border: `1px solid ${savedRule === idOf(r) ? 'var(--patina)' : 'var(--surface0)'}`, borderRadius: 9 }}>
              <span>
                <select class="field ghost" aria-label="Column" value={r.column} disabled={busy} onChange={e => change(r, { column: (e.target as HTMLSelectElement).value })}>
                  {columnOptions(r, r.column)}
                </select>
              </span>
              <span>
                <select class="field ghost" aria-label="Agent" value={r.role} disabled={busy} onChange={e => change(r, { role: (e.target as HTMLSelectElement).value as Role })}>
                  {roleOptions(r.column, r)}
                </select>
              </span>
              <span>
                {r.role === 'work' ? (
                  <span class="sub" style={{ paddingLeft: 10 }} title="The worker always makes changes">
                    —
                  </span>
                ) : (
                  <select class="field ghost sub-pick" aria-label="Fixes" value={r.isFix ? 'fix' : 'report'} disabled={busy} onChange={e => change(r, { isFix: (e.target as HTMLSelectElement).value === 'fix' })}>
                    <option value="report">{FIX_NAME.report}</option>
                    <option value="fix">{FIX_NAME.fix}</option>
                  </select>
                )}
              </span>
              <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 2 }}>
                {savedRule === idOf(r) && (
                  <span aria-hidden="true" title="Saved" style={{ color: 'var(--patina)', display: 'flex' }}>
                    <Icon d={ICON.check} size={14} width={2.6} />
                  </span>
                )}
                <button type="button" class="icon-btn" disabled={busy} aria-label={`Remove the rule for ${nameOf(r.column)} and the ${ROLE_NAME[r.role].toLowerCase()}`} title="Remove rule" onClick={() => void save(rules.filter(x => !sameRule(x, r)))}>
                  <Icon d={ICON.close} size={14} width={2.2} />
                </button>
              </span>
            </div>
          ))}
          <div
            data-rule-add
            style={{ ...RULE_GRID, marginTop: 4, padding: '5px 8px 5px 4px', border: `1px dashed ${column || role ? 'var(--patina)' : 'var(--surface1)'}`, borderRadius: 9, background: column || role ? '#121615' : 'transparent' }}
          >
            <span>
              <select class="field rule-pick" aria-label="New rule's column" value={column} disabled={!columns.length} onChange={e => setColumn((e.target as HTMLSelectElement).value)}>
                <option value="" disabled>
                  Pick a column
                </option>
                {columnOptions(role ? { column: '', role, isFix: false } : null)}
              </select>
            </span>
            <span>
              <select class="field rule-pick" aria-label="New rule's agent" value={role} onChange={e => setRole((e.target as HTMLSelectElement).value as Role)}>
                <option value="" disabled>
                  Pick an agent
                </option>
                {roleOptions(column)}
              </select>
            </span>
            <span>
              {role && role !== 'work' && (
                <select class="field rule-pick" aria-label="New rule's fixes" value={isFix ? 'fix' : 'report'} onChange={e => setIsFix((e.target as HTMLSelectElement).value === 'fix')}>
                  <option value="report">{FIX_NAME.report}</option>
                  <option value="fix">{FIX_NAME.fix}</option>
                </select>
              )}
            </span>
            <span style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" class="b b-fill" aria-label="Add rule" disabled={busy || !canAdd} onClick={add}>
                Add
              </button>
            </span>
          </div>
        </div>
      </section>
    </div>
  )
}
