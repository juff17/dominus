// Tickets: your team's sprint board from Jira, unassigned and yours, and a
// worker, reviewer and tester to start on a ticket. A card dragged to another
// column of its lane moves the ticket in Jira too.

import { useEffect, useRef, useState } from 'preact/hooks'
import { type Agent, D, act, ago, call, enc, go, messageOf, openAgent, opened, useApi, useLive, useNav, useOnce } from '../api.ts'
import { autoFocus, Empty, Scrim, STATE, Switch, useEscape } from '../ui.tsx'

// Why the main process couldn't open it (no editor, not a web link), said.

type Role = 'work' | 'review' | 'test'
type Ticket = { key: string; title: string; url: string; column: string; type: string; priority?: string; points?: number; parent?: string; lane: 'unassigned' | 'mine'; isMoving: boolean; agents: Record<Role, string | null> }
type Column = { id: string; name: string; phase: 'todo' | 'doing' | 'done' }
type Check = { state: 'idle' | 'running' | 'ok' | 'failed'; name?: string; why?: string; err?: string }
type View = {
  showDone: boolean
  missing: string[]
  // Whether each .env key is set, never its value.
  setup: { env: Record<string, boolean>; envFile: string; board: string; team: string; mcp: boolean | null; check: Check }
  fetch: { state: 'idle' | 'loading' | 'failed'; why?: string; err?: string }
  fetchedAt: number
  board: { id: string; name: string; sprint: { name: string; ends?: string } | null; columns: Column[] } | null
  tickets: Ticket[]
}
const ROLE_NAME: Record<Role, string> = { work: 'Worker', review: 'Reviewer', test: 'Tester' }
type Drag = { key: string; lane: Ticket['lane']; column: string }

export function Tickets() {
  const { route } = useNav()
  const { snapshot } = useLive()
  const { data, error, reload } = useApi<View>('/v1/tickets')
  const [picking, setPicking] = useState(false)
  // The card being dragged, and the column it's over (`lane:column`).
  const [drag, setDrag] = useState<Drag | null>(null)
  const [over, setOver] = useState('')
  // Cards dropped on a column, shown there until dominusd answers the move;
  // its own view then says where they are.
  const [placed, setPlaced] = useState<Record<string, string>>({})
  // dominusd reads Jira in the background and says nothing when it's done,
  // so the screen asks again while a read, the check or the MCP lookup runs.
  // The lookup runs only for Setup, with no board: with one, an MCP answer
  // that aged out of its cache stays unknown, and would poll for ever.
  const pending = !!data && (data.fetch.state === 'loading' || data.setup.check.state === 'running' || (!data.board && data.setup.mcp === null) || (!data.board && !data.missing.length && data.fetch.state === 'idle'))
  useEffect(() => {
    if (!pending) return
    const id = setTimeout(reload, 1000)
    return () => clearTimeout(id)
  }, [pending, data])
  if (!data) return <Empty>{error ?? 'Reading the board…'}</Empty>
  const agentOf = (id: string | null) => (id ? snapshot?.agents.find(a => a.id === id) : undefined)
  const chosen = data.tickets.find(t => t.key === route.id)
  const columnOf = (t: Ticket) => placed[t.key] ?? t.column
  // A drop counts only on another column of the card's own lane: the lane is
  // the assignee's, which a drag doesn't change.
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
        {data.fetch.state === 'failed' && !data.missing.length && <div class="banner">{data.fetch.err ?? data.fetch.why ?? 'Jira did not answer.'}</div>}
        {data.board ? (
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
                            // Leaving for one of its own cards is still over it.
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
                          {/* Done folds to a count unless Settings › Tickets says show it. */}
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

// The lines to put in .env: fixed text, never the file's
// own values.
const ENV_TEMPLATE = [
  '# in .env (install copied it from .env.example):',
  'JIRA_SITE=https://<site>.atlassian.net',
  'JIRA_EMAIL=you@company.com',
  'JIRA_API_TOKEN=          # a scoped token with:',
  '#   read:jira-work  read:jira-user  read:project:jira',
  '#   read:board-scope:jira-software  read:board-scope.admin:jira-software',
  '#   read:sprint:jira-software  read:issue-details:jira  read:jql:jira',
  '#   write:comment:jira  write:attachment:jira   (the comments you approve)',
  '#   write:jira-work   (moving a ticket you drag to another column)',
  'JIRA_TOKEN_KIND=scoped   # scoped | classic',
]

const MARK = {
  ok: { glyph: '✓', color: 'var(--green)' },
  warn: { glyph: '!', color: 'var(--yellow)' },
  no: { glyph: '✗', color: 'var(--red)' },
  wait: { glyph: '…', color: 'var(--subtext0)' },
}

// Setup walks the .env keys, the board, the
// Atlassian MCP and a test call, until there's a board to show.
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
    ...JIRA_KEYS.map(k => [k, u.env[k] ? 'ok' : 'no', u.env[k] ? 'set in .env' : 'not set in .env'] as [string, keyof typeof MARK, string]),
    ['Team board', u.board ? 'ok' : 'no', u.board ? `board ${u.board}` : 'not chosen'],
    ['Atlassian MCP', u.mcp === true ? 'ok' : u.mcp === null ? 'wait' : 'warn', u.mcp === true ? 'set up' : u.mcp === null ? 'checking…' : "not found as \"atlassian\" or the Atlassian plugin: you can browse, but agents can't assign or move tickets"],
    ...(keysMissing.length ? [] : [['Test call', ...check] as [string, keyof typeof MARK, string]]),
  ]
  return (
    <section aria-label="Set up Tickets" class="stack" style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 760, overflow: 'auto' }}>
      <h2 style={{ fontSize: 15 }}>{v.missing.length ? 'Tickets needs a few things before it can show your board' : 'Tickets is ready'}</h2>
      <p class="sub">
        Credentials live in <span class="mono">{u.envFile}</span>, never in Settings.
      </p>
      <div class="card" style={{ display: 'grid', gridTemplateColumns: '20px minmax(120px, max-content) minmax(0, 1fr)', gap: '10px 12px', alignItems: 'baseline' }}>
        {rows.map(([name, m, text]) => (
          <div key={name} data-setup={name} style={{ display: 'contents' }}>
            <span style={{ color: MARK[m].color, fontWeight: 700 }}>{MARK[m].glyph}</span>
            <span class={name.startsWith('JIRA_') ? 'mono' : ''}>{name}</span>
            <span style={{ color: m === 'no' && name === 'Test call' ? 'var(--red)' : 'var(--subtext0)', minWidth: 0 }}>{text}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" class="b b-accent" disabled={keysMissing.length > 0} onClick={pick} title={keysMissing.length ? 'Set the Jira keys in .env first' : undefined}>
          Pick a board…
        </button>
        <button type="button" class="b b-line" onClick={() => void D().open.env(u.envFile).then(opened)}>
          Open .env
        </button>
        <button type="button" class="b b-line" onClick={() => void act('POST', '/v1/tickets/refresh')}>
          Check again
        </button>
      </div>
      {(keysMissing.length > 0 || c.why === 'auth') && (
        <pre class="mono card" style={{ margin: 0, gap: 0, fontSize: 12, lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {ENV_TEMPLATE.map(l => (
            <div key={l} style={{ color: l.startsWith('#') ? 'var(--overlay1)' : 'var(--text)' }}>
              {l}
            </div>
          ))}
        </pre>
      )}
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

function BoardPicker({ close }: { close: () => void }) {
  const [q, setQ] = useState('')
  const [boards, setBoards] = useState<{ id: string; name: string; project?: string }[] | null>(null)
  const [why, setWhy] = useState('')
  // Only the newest search's answer shows: an older one that comes back
  // last would replace it.
  const asked = useRef(0)
  const search = async () => {
    const mine = ++asked.current
    setWhy('')
    setBoards(null)
    const r = await call<{ boards: { id: string; name: string; project?: string }[] }>('GET', `/v1/tickets/boards?q=${enc(q)}`)
    if (mine !== asked.current) return
    if (r.status === 200) setBoards(r.body.boards)
    else setWhy(messageOf(r).message)
  }
  const pick = async (b: { id: string; name: string; project?: string }) => {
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
            style={{ display: 'flex', gap: 8 }}
            onSubmit={e => {
              e.preventDefault()
              void search()
            }}
          >
            <input aria-label="Board name" class="field grow" ref={autoFocus} placeholder="Part of the board's name" value={q} onInput={e => setQ((e.target as HTMLInputElement).value)} style={{ outline: 'none' }} />
            <button type="submit" class="b b-accent">
              Search
            </button>
          </form>
          {why && <div class="banner">{why}</div>}
          <div class="stack" role="listbox" aria-label="Boards" style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 360, overflow: 'auto' }}>
            {boards?.map(b => (
              <button type="button" key={b.id} role="option" class="link row" onClick={() => void pick(b)} style={{ display: 'flex', gap: 10, padding: '8px 10px', borderRadius: 8 }}>
                <span class="grow">{b.name}</span>
                <span class="sub mono" style={{ fontSize: 11.5 }}>
                  {b.project} · {b.id}
                </span>
              </button>
            ))}
            {boards && !boards.length && <span class="sub">No board's name has that in it.</span>}
          </div>
        </div>
      </div>
    </>
  )
}
