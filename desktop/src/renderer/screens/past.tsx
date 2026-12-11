import { useEffect, useState } from 'preact/hooks'
import { type PastAgent, act, ago, ask, call, enc, go, home, messageOf } from '../api.ts'
import { ICON, Icon } from '../ui.tsx'

export const HOW: Record<PastAgent['how'], { glyph: string; color: string; wash: string; name: string }> = {
  finished: { glyph: '✓', color: 'var(--green)', wash: 'rgba(166, 227, 95, 0.14)', name: 'finished' },
  closed: { glyph: '■', color: 'var(--subtext0)', wash: 'var(--surface0)', name: 'closed' },
  failed: { glyph: '✕', color: 'var(--red)', wash: 'rgba(242, 100, 126, 0.14)', name: 'failed' },
}

const NEWEST = 5

export const pastMatches = (p: PastAgent, ql: string): boolean => !ql || `${p.title} ${p.repo} ${p.worktree} ${p.branch} ${p.ticket}`.toLowerCase().includes(ql)

export function PastGroup({ list, total, selected, isSearching }: { list: PastAgent[]; total: number; selected?: string; isSearching: boolean }) {
  const [isExpanded, setExpanded] = useState(false)
  const [isAll, setAll] = useState(false)
  if (!total) return null
  const isOpen = isExpanded || isSearching
  const shown = isSearching || isAll ? list : list.slice(0, NEWEST)
  const more = list.length - shown.length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingTop: 8, borderTop: '1px dashed var(--surface0)' }}>
      <button type="button" class="link" aria-expanded={isOpen} onClick={() => setExpanded(!isOpen)} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', fontSize: 11, fontWeight: 600, letterSpacing: '.06em', color: 'var(--subtext0)' }}>
        <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 3, strokeLinecap: 'round', transform: isOpen ? undefined : 'rotate(-90deg)' }}>
          <path d="M6 9l6 6 6-6" />
        </svg>
        <span class="grow" style={{ textAlign: 'left' }}>
          PAST
        </span>
        <span class="mono" style={{ fontWeight: 400 }}>
          {isSearching ? list.length : total}
        </span>
      </button>
      {isOpen && shown.map(p => <PastRow key={p.id} p={p} isSelected={p.id === selected} />)}
      {isOpen && isSearching && !list.length && (
        <span class="sub" style={{ padding: '4px 8px', fontSize: 12 }}>
          No past agent matches.
        </span>
      )}
      {isOpen && more > 0 && (
        <button type="button" class="link" onClick={() => setAll(true)} style={{ height: 28, padding: '0 8px', textAlign: 'left', color: 'var(--patina)', fontWeight: 600, fontSize: 12 }}>
          Show {more} older
        </button>
      )}
    </div>
  )
}

function PastRow({ p, isSelected }: { p: PastAgent; isSelected: boolean }) {
  const h = HOW[p.how]
  const where = p.worktree ? `${p.repo} ⑂ ${p.worktree}` : p.repo
  return (
    <button type="button" class={`link row ${isSelected ? 'sel' : ''}`} data-past={p.id} aria-current={isSelected ? 'page' : undefined} onClick={() => void go({ screen: 'session', agentId: p.id })} style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 1, padding: '6px 8px', borderRadius: 8 }}>
      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span title={h.name} style={{ color: h.color, fontSize: 11 }}>
          {h.glyph}
        </span>
        <span class="ellipsis grow" style={{ fontWeight: 600 }}>
          {p.title}
        </span>
        <span class="sub" style={{ fontSize: 11 }}>
          {ago(p.endedAt)}
        </span>
      </span>
      <span class="mono ellipsis sub" style={{ paddingLeft: 17, fontSize: 11 }}>
        {p.ticket ? `${p.ticket} · ${where}` : where}
      </span>
    </button>
  )
}

const when = (ms: number): string => new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })

function ran(p: PastAgent): string {
  const m = Math.max(0, Math.round((p.endedAt - p.startedAt) / 60_000))
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
}

async function remove(p: PastAgent): Promise<void> {
  if (!(await ask(`Remove ${p.title} from History? Its transcript stays on disk.`, 'Remove'))) return
  const r = await act('DELETE', `/v1/history/${enc(p.id)}`)
  if (r.isOk) void go({ screen: 'session' })
}

export function PastView({ p }: { p: PastAgent }) {
  const h = HOW[p.how]
  const [busy, setBusy] = useState(false)
  const reopen = async (where: 'same' | 'new') => {
    setBusy(true)
    try {
      await act('POST', `/v1/history/${enc(p.id)}/reopen`, { where })
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <section aria-label="Past session" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <header class="head" style={{ gap: 10, padding: '14px 18px 10px' }}>
          <span class="glyph-box" style={{ width: 26, height: 26, background: h.wash, color: h.color }}>
            {h.glyph}
          </span>
          <span style={{ display: 'flex', flexDirection: 'column' }}>
            <h1 style={{ fontSize: 17, lineHeight: '22px' }} data-testid="session-title">
              {p.title}
            </h1>
            <span class="sub" style={{ fontSize: 12 }}>
              {h.name} · {when(p.startedAt)} → {when(p.endedAt)} · {ran(p)}
            </span>
          </span>
          {p.worktree && <span class="chip" style={{ color: 'var(--text)' }}>⑂ {p.branch || p.worktree}</span>}
          {!p.worktree && p.branch && <span class="chip" style={{ color: 'var(--text)' }}>⎇ {p.branch}</span>}
          <span class="grow" />
          <button type="button" class="b b-line" onClick={() => void remove(p)}>
            Remove from History
          </button>
          {p.worktree && (
            <button type="button" class="b b-line" disabled={busy} onClick={() => void reopen('new')}>
              Reopen in new worktree
            </button>
          )}
          <button type="button" class="b b-fill" disabled={busy || !p.hasFolder} title={p.hasFolder ? undefined : 'Its folder no longer exists'} onClick={() => void reopen('same')}>
            Reopen
          </button>
        </header>
        {!p.hasFolder && (
          <div role="alert" class="banner" style={{ margin: '0 18px 4px', background: 'rgba(242, 100, 126, .1)', borderColor: 'rgba(242, 100, 126, .45)', color: 'var(--text)' }}>
            <b style={{ color: 'var(--red)' }}>{p.worktree ? 'Its worktree is gone, so Reopen is off.' : 'Its folder is gone, so it can’t be reopened.'}</b>{' '}
            <span class="sub">
              {home(p.cwd)} no longer exists.
              {p.worktree && ` Reopen in new worktree checks out ${p.branch || 'its branch'} in a fresh worktree there and carries on the same conversation.`}
            </span>
          </div>
        )}
        <Transcript id={p.id} />
      </section>
      <aside class="stack inspector" aria-label="Inspector">
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '76px minmax(0, 1fr)', gap: '7px 10px', fontSize: 12.5 }}>
          <dt class="sub">Ended</dt>
          <dd style={{ margin: 0, color: h.color }}>{h.name}</dd>
          <dt class="sub">Started</dt>
          <dd style={{ margin: 0 }}>{when(p.startedAt)}</dd>
          <dt class="sub">Ran</dt>
          <dd style={{ margin: 0 }}>{ran(p)}</dd>
          <dt class="sub">Folder</dt>
          <dd class="mono" style={{ margin: 0, fontSize: 11.5, wordBreak: 'break-all' }}>
            {home(p.cwd)}
          </dd>
          {p.branch && (
            <>
              <dt class="sub">Branch</dt>
              <dd class="mono" style={{ margin: 0, fontSize: 11.5 }}>
                {p.branch}
              </dd>
            </>
          )}
        </dl>
        {p.ticket && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: 10, background: 'var(--mantle)', border: '1px solid var(--surface0)' }}>
            <b>Ticket</b>
            <button type="button" class="link" onClick={() => go({ screen: 'tickets', id: p.ticket })} style={{ color: 'var(--patina)', fontWeight: 600 }}>
              {p.ticket}
            </button>
          </div>
        )}
        <span class="sub" style={{ fontSize: 12 }}>
          Reopen carries on this conversation in its own folder. Reopen in new worktree makes a fresh one on its branch. Either way it runs with the shared settings and sandbox, and moves back up to the live groups.
        </span>
      </aside>
    </>
  )
}

type Turn = { role: 'user' | 'assistant' | 'tool'; at: number; text: string }
type Page = { turns: Turn[]; nextCursor: string | null }

const PAGE = 200

function Transcript({ id }: { id: string }) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [why, setWhy] = useState('')
  const load = (from: string | null, kept: Turn[]) => {
    void call<Page>('GET', `/v1/history/${enc(id)}/transcript?limit=${PAGE}${from ? `&cursor=${enc(from)}` : ''}`).then(r => {
      if (r.status !== 200) return setWhy(messageOf(r).message)
      setTurns([...[...r.body.turns].reverse(), ...kept])
      setCursor(r.body.nextCursor)
    })
  }
  useEffect(() => {
    setTurns([])
    setWhy('')
    load(null, [])
  }, [id])
  return (
    <div class="transcript" role="log" aria-label="Transcript, read-only">
      <div class="transcript-bar">
        <Icon d={ICON.lock} size={13} width={2} />
        <span class="grow">Transcript · read-only</span>
      </div>
      <div class="transcript-body">
        {cursor && (
          <button type="button" class="b b-line" style={{ alignSelf: 'center' }} onClick={() => load(cursor, turns)}>
            Load earlier
          </button>
        )}
        {why && <span class="sub">{why}</span>}
        {turns.map((t, i) => (
          <div key={`${t.at}-${i}`} class={`turn turn-${t.role}`}>
            <span aria-hidden="true">{t.role === 'user' ? '>' : '●'}</span>
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
