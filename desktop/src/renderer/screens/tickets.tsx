// Tickets: your team's sprint board from Jira, unassigned and yours, and a
// worker, reviewer and tester to start on a ticket.

import { useState } from 'preact/hooks'
import { type Agent, D, act, ago, call, enc, go, messageOf, openAgent, useApi, useLive, useNav } from '../api.ts'
import { autoFocus, Empty, Seg, STATE } from '../ui.tsx'

type Role = 'work' | 'review' | 'test'
type Ticket = { key: string; title: string; url: string; column: string; type: string; priority?: string; points?: number; parent?: string; lane: 'unassigned' | 'mine'; agents: Record<Role, string | null> }
type Column = { id: string; name: string; phase: 'todo' | 'doing' | 'done' }
type View = {
  missing: string[]
  fetch: { state: 'idle' | 'loading' | 'failed'; why?: string; err?: string }
  fetchedAt: number
  board: { id: string; name: string; sprint: { name: string; ends?: string } | null; columns: Column[] } | null
  tickets: Ticket[]
}
const ROLE_NAME: Record<Role, string> = { work: 'Worker', review: 'Reviewer', test: 'Tester' }

export function Tickets() {
  const { route } = useNav()
  const { snapshot } = useLive()
  const { data, error } = useApi<View>('/v1/tickets')
  const [picking, setPicking] = useState(false)
  if (!data) return <Empty>{error ?? 'Reading the board…'}</Empty>
  const agentOf = (id: string | null) => (id ? snapshot?.agents.find(a => a.id === id) : undefined)
  const chosen = data.tickets.find(t => t.key === route.id)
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
        {data.missing.length > 0 && !data.board && (
          <div class="banner">
            Tickets needs {data.missing.join(', ')} before it can read Jira. Set {data.missing.length > 1 ? 'them' : 'it'} in{' '}
            <button type="button" class="link" style={{ color: 'var(--patina)' }} onClick={() => go({ screen: 'settings', id: 'tickets' })}>
              Settings › Tickets
            </button>
            , or pick a board.
          </div>
        )}
        {data.fetch.state === 'failed' && <div class="banner">{data.fetch.err ?? data.fetch.why ?? 'Jira did not answer.'}</div>}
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
                      const cards = rows.filter(t => t.column === c.id || t.column === c.name)
                      return (
                        <div key={c.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: 10, background: 'var(--mantle)', minWidth: 0 }}>
                          <span style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600 }}>
                            <span>{c.name}</span>
                            <span class="pill">{cards.length}</span>
                          </span>
                          {c.phase !== 'done' &&
                            cards.map(t => {
                              const agents = (Object.keys(t.agents) as Role[]).map(r => [r, agentOf(t.agents[r])] as const).filter(([, a]) => a)
                              const lead = agents.find(([, a]) => a?.state === 'needs') ?? agents.find(([, a]) => a?.state === 'working') ?? agents[0]
                              const s = lead?.[1] ? STATE[lead[1].state] : null
                              const on = t.key === chosen?.key
                              return (
                                <button type="button" key={t.key} class="link card" data-ticket={t.key} onClick={() => go({ screen: 'tickets', id: t.key })} style={{ gap: 5, padding: '9px 10px', background: on ? '#1f2625' : undefined, borderColor: on ? 'var(--patina)' : lead?.[1]?.state === 'needs' ? 'rgba(255, 160, 77, 0.5)' : undefined }}>
                                  <span style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11.5 }}>
                                    <span class="mono" style={{ color: 'var(--patina)', fontWeight: 600 }}>
                                      {t.key}
                                    </span>
                                    <span class="sub">{t.type}</span>
                                    <span class="grow" />
                                    {t.points !== undefined && <span class="sub">{t.points} pts</span>}
                                  </span>
                                  <span style={{ fontWeight: 500 }}>{t.title}</span>
                                  <span style={{ fontSize: 11.5, color: s?.color ?? 'var(--subtext0)' }}>{lead?.[1] ? `${s?.glyph} ${s?.name} · ${ROLE_NAME[lead[0]].toLowerCase()}` : [t.priority, t.parent].filter(Boolean).join(' · ')}</span>
                                </button>
                              )
                            })}
                          {c.phase === 'done' && cards.length > 0 && (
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
          !data.missing.length && <Empty>No board yet. Pick one with Board….</Empty>
        )}
      </main>
      {chosen && <Drawer t={chosen} agentOf={agentOf} />}
      {picking && <BoardPicker close={() => setPicking(false)} />}
    </div>
  )
}

function Drawer({ t, agentOf }: { t: Ticket; agentOf: (id: string | null) => Agent | undefined }) {
  const [isFix, setIsFix] = useState<Record<Role, boolean>>({ work: true, review: true, test: true })
  return (
    <aside aria-label={t.key} class="drawer" style={{ width: 360 }}>
      <header style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '18px 18px 14px', borderBottom: '1px solid var(--surface0)' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
          <span class="mono" style={{ color: 'var(--patina)', fontWeight: 600 }}>
            {t.key}
          </span>
          <span class="sub">{[t.type, t.points !== undefined ? `${t.points} pts` : '', t.priority].filter(Boolean).join(' · ')}</span>
          <span class="grow" />
          <button type="button" class="link" style={{ color: 'var(--patina)' }} onClick={() => void D().open.url(t.url)}>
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
                  {role !== 'work' && <Seg label={`${ROLE_NAME[role]} may`} value={isFix[role] ? 'fix' : 'feedback'} options={['fix', 'feedback'] as const} names={{ fix: 'Fixes allowed', feedback: 'Feedback only' }} onChange={v => setIsFix(x => ({ ...x, [role]: v === 'fix' }))} />}
                  <span class="grow" />
                  <button type="button" class="b b-fill" onClick={() => void act('POST', `/v1/tickets/${enc(t.key)}/agents`, role === 'work' ? { role } : { role, isFix: isFix[role] })}>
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
  const search = async () => {
    setWhy('')
    setBoards(null)
    const r = await call<{ boards: { id: string; name: string; project?: string }[] }>('GET', `/v1/tickets/boards?q=${enc(q)}`)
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
      <button type="button" class="scrim" aria-label="Close" tabIndex={-1} onClick={close} />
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
