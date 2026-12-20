import { useEffect, useState } from 'preact/hooks'
import { type AgentPr, type PastAgent, Screen, act, ago, ask, call, currentNav, enc, go, home, messageOf, pin, useApi } from '../api.ts'
import { countOf } from '../fold.ts'
import { ShowOlder, useDebounced, usePaged } from '../paging.tsx'
import { SideGroup } from '../sidegroup.tsx'
import { ICON, Icon } from '../ui.tsx'
import { OpenIn, WorkTree } from './family.tsx'
import { type MoreAction, MoreActions } from './moreactions.tsx'
import { RoleTag } from './roles.tsx'
import type { TicketOf } from './worklinks.ts'

export const HOW: Record<PastAgent['how'], { glyph: string; color: string; wash: string; name: string }> = {
  finished: { glyph: '✓', color: 'var(--ok)', wash: 'var(--ok-fill)', name: 'finished' },
  closed: { glyph: '■', color: 'var(--sub)', wash: 'var(--raised)', name: 'closed' },
  failed: { glyph: '✕', color: 'var(--danger)', wash: 'var(--danger-fill)', name: 'failed' },
}

const NEWEST = 5

type PastPage = { agents: PastAgent[]; total: number; helpers: number }

const HELPERS = 'dominus.sessions.past.helpers'
const KIND: Record<PastAgent['kind'], string> = { agent: '', monitor: 'monitor', drafter: 'drafter' }

const pastMatches = (p: PastAgent, ql: string): boolean => !ql || `${p.title} ${p.repo} ${p.worktree} ${p.branch} ${p.ticket}`.toLowerCase().includes(ql)

export function usePast(q: string) {
  const ql = q.trim().toLowerCase()
  const [isHelpers, setHelpers] = useState(() => localStorage.getItem(HELPERS) === 'on')
  const showHelpers = (on: boolean) => {
    localStorage.setItem(HELPERS, on ? 'on' : 'off')
    setHelpers(on)
  }
  return { ql, isHelpers, showHelpers, ...usePaged<PastPage>(isHelpers ? '/v1/history?helpers=1' : '/v1/history', useDebounced(ql), p => p.agents) }
}

export function usePastAgent(id: string | undefined, listed: readonly PastAgent[]): { past: PastAgent | undefined; isLoading: boolean } {
  const { data, isLoading } = useApi<PastPage>(id ? `/v1/history?ids=${enc(id)}` : null)
  if (!id) return { past: undefined, isLoading: false }
  return { past: data ? data.agents[0] : listed.find(p => p.id === id), isLoading }
}

export function PastGroup({ past: { ql, page, q, older, isHelpers, showHelpers }, live, selected }: { past: ReturnType<typeof usePast>; live: ReadonlySet<string>; selected?: string }) {
  if (!page || (!ql && !q && !page.total && !page.helpers)) return null
  const rows = page.agents.filter(p => !live.has(p.id) && pastMatches(p, ql))
  const isFound = q === ql
  const total = isFound ? page.total : rows.length
  const helpers = page.helpers > 0 && (
    <button type="button" class="link more-btn" aria-expanded={isHelpers} onClick={() => showHelpers(!isHelpers)}>
      {isHelpers ? 'Hide monitors and drafters' : `Show ${countOf(page.helpers)} monitors and drafters`}
    </button>
  )
  return (
    <SideGroup id="past" name="PAST" color="var(--sub)" rows={rows} count={countOf(total)} total={total} older={older && isFound && <ShowOlder older={older} />} foot={helpers} selected={selected} isSearching={Boolean(ql)} isShutAtFirst isTail first={NEWEST} more="older" empty={!isFound ? 'Searching…' : ql ? 'No past agent matches.' : 'No past agents.'}>
      {p => <PastRow key={p.id} p={p} isSelected={p.id === selected} />}
    </SideGroup>
  )
}

function PastRow({ p, isSelected }: { p: PastAgent; isSelected: boolean }) {
  const h = HOW[p.how]
  const where = [KIND[p.kind], p.ticket, p.worktree ? `${p.repo} ⑂ ${p.worktree}` : p.repo].filter(Boolean).join(' · ')
  return (
    <button type="button" class={`link row ${isSelected ? 'sel' : ''}`} data-past={p.id} aria-current={isSelected ? 'page' : undefined} onClick={() => void go({ screen: Screen.Session, agentId: p.id })} style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 1, padding: '6px 8px', borderRadius: 'var(--radius-md)' }}>
      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span title={h.name} style={{ color: h.color, fontSize: 'var(--text-xs)' }}>
          {h.glyph}
        </span>
        <RoleTag role={p.role} />
        <span class="ellipsis grow" style={{ fontWeight: 600 }}>
          {p.title}
        </span>
        <span class="sub" style={{ fontSize: 'var(--text-xs)' }}>
          {ago(p.endedAt)}
        </span>
      </span>
      <span class="mono ellipsis sub" style={{ paddingLeft: 17, fontSize: 'var(--text-xs)' }}>
        {where}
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
  if (r.isOk && currentNav().route.agentId === p.id) pin({ agentId: undefined })
}

export const Where = { Same: 'same', New: 'new' } as const
export type Where = (typeof Where)[keyof typeof Where]
export function PastView({ p }: { p: PastAgent }) {
  const h = HOW[p.how]
  const links = useApi<{ prs: AgentPr[]; tickets: TicketOf[] }>(`/v1/history/${enc(p.id)}/links`).data
  const [details, setDetails] = useState(false)
  const [busy, setBusy] = useState(false)
  const isNewOnly = !p.hasFolder && p.worktree !== ''
  const reopen = async (where: Where) => {
    setBusy(true)
    try {
      await act('POST', `/v1/history/${enc(p.id)}/reopen`, { where })
    } finally {
      setBusy(false)
    }
  }
  const more: MoreAction[] = p.worktree && p.hasFolder ? [{ label: 'Reopen in new worktree', short: 'Reopen in new worktree', sub: 'A fresh one on its branch', icon: ICON.plus, disabled: busy, onClick: () => void reopen(Where.New) }] : []
  return (
    <>
      <section aria-label="Past session" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <header class="head" style={{ gap: 10, padding: '14px 18px 10px' }}>
          <span class="glyph-box" style={{ width: 26, height: 26, background: h.wash, color: h.color }}>
            {h.glyph}
          </span>
          <span class="grow" style={{ display: 'flex', flexDirection: 'column' }}>
            <span class="agent-title" style={{ gap: 8 }}>
              <RoleTag role={p.role} />
              <h1 class="clamp2" style={{ fontSize: 'var(--text-xl)', lineHeight: '22px' }} data-testid="session-title">
                {p.title}
              </h1>
            </span>
            <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
              {h.name} · {when(p.startedAt)} → {when(p.endedAt)} · {ran(p)}
            </span>
          </span>
          <button type="button" class="b b-line only-narrow" aria-expanded={details} onClick={() => setDetails(d => !d)}>
            <Icon d={ICON.panel} size={14} width={2} />
            Details
          </button>
          <MoreActions links={more} last={{ label: 'Remove from History', short: 'Remove from History', sub: 'Its transcript stays on disk', icon: ICON.close, onClick: () => void remove(p) }} />
          <button type="button" class="b b-fill" disabled={busy || (!p.hasFolder && !isNewOnly)} title={p.hasFolder || isNewOnly ? undefined : 'Its folder no longer exists'} onClick={() => void reopen(isNewOnly ? Where.New : Where.Same)}>
            {isNewOnly ? 'Reopen in new worktree' : 'Reopen'}
          </button>
        </header>
        {!p.hasFolder && (
          <div role="alert" class="banner" style={{ margin: '0 18px 4px', background: 'var(--danger-wash)', borderColor: 'var(--danger-line)', color: 'var(--fg)' }}>
            <b style={{ color: 'var(--danger)' }}>{p.worktree ? 'Its worktree is gone.' : 'Its folder is gone, so it can’t be reopened.'}</b>{' '}
            <span class="sub">
              {home(p.cwd)} no longer exists.
              {p.worktree && ` Reopen in new worktree checks out ${p.branch || 'its branch'} in a fresh worktree there and carries on the same conversation.`}
            </span>
          </div>
        )}
        <Transcript id={p.id} />
      </section>
      <aside class={`stack inspector ${details ? 'open drawer' : ''}`} aria-label="Inspector">
        <button type="button" class="icon-btn only-narrow" aria-label="Hide details" onClick={() => setDetails(false)} style={{ position: 'absolute', top: 10, right: 10 }}>
          <Icon d={ICON.close} size={14} width={2} />
        </button>
        <WorkTree id={p.id} tickets={(links?.tickets ?? []).map(x => x.key)} prs={links?.prs ?? []} />
        <OpenIn folder={p.hasFolder ? p.cwd : null} />
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '76px minmax(0, 1fr)', gap: '7px 10px', fontSize: 'var(--text-md)' }}>
          <dt class="sub">Ended</dt>
          <dd style={{ margin: 0, color: h.color }}>{h.name}</dd>
          <dt class="sub">Started</dt>
          <dd style={{ margin: 0 }}>{when(p.startedAt)}</dd>
          <dt class="sub">Ran</dt>
          <dd style={{ margin: 0 }}>{ran(p)}</dd>
          <dt class="sub">Folder</dt>
          <dd class="mono" style={{ margin: 0, fontSize: 'var(--text-sm)', wordBreak: 'break-all' }}>
            {home(p.cwd)}
          </dd>
          {p.branch && (
            <>
              <dt class="sub">Branch</dt>
              <dd class="mono" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>
                {p.branch}
              </dd>
            </>
          )}
        </dl>
        <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
          Reopen carries on this conversation in its own folder. Reopen in new worktree makes a fresh one on its branch. Either way it runs with the shared settings and sandbox, and moves back up to the live groups.
        </span>
      </aside>
    </>
  )
}

const TurnRole = { User: 'user', Assistant: 'assistant', Tool: 'tool' } as const
type TurnRole = (typeof TurnRole)[keyof typeof TurnRole]
type Turn = { role: TurnRole; at: number; text: string }
type Page = { turns: Turn[]; nextCursor: string | null }

const PAGE = 200

export function Transcript({ id }: { id: string }) {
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
            <span aria-hidden="true">{t.role === TurnRole.User ? '>' : '●'}</span>
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
