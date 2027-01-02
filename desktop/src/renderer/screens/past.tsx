import { memo } from 'preact/compat'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { holds } from '../../../../backend/core/find.ts'
import { type PastAgent, Screen, ask, currentNav, go, home, messageOf, pin, useLive } from '../api.ts'
import { type Got, actOn, send, urlOf, useGotIf, useGotLast } from '../endpoints.ts'
import { useRetry } from '../effects.ts'
import { countOf } from '../fold.ts'
import { ShowOlder, usePaged } from '../paging.tsx'
import { SideGroup } from '../sidegroup.tsx'
import { timeOf } from '../clock.ts'
import { Ago, Banner, Ink, Row } from '../parts.tsx'
import { type Look, STATE, Tone } from '../states.ts'
import { Glyph, ICON, Icon } from '../icons.tsx'
import { Empty } from '../ui.tsx'
import { AgentName } from './board.tsx'
import { OpenIn, WorkTree } from './family.tsx'
import { type MoreAction, MoreActions } from './moreactions.tsx'
import { Inspector, SessionFacts, SessionHead } from './sessionhead.tsx'
import { Button } from '../button.tsx'

export const HOW: Record<PastAgent['how'], Look> = {
  finished: { ...STATE.done, name: 'Finished' },
  closed: { ...STATE.ended, name: 'Closed' },
  failed: STATE.failed,
}

const NEWEST = 5

const HELPERS = 'dominus.sessions.past.helpers'
const KIND: Record<PastAgent['kind'], string> = { agent: '', monitor: 'Monitor', drafter: 'Drafter' }

const pastMatches = (p: PastAgent, ql: string): boolean => holds(ql, [p.title, p.repo, p.worktree, p.branch, p.ticket])

export function usePast(q: string) {
  const ql = q.trim().toLowerCase()
  const [isHelpers, setHelpers] = useState(() => localStorage.getItem(HELPERS) === 'on')
  const showHelpers = (on: boolean) => {
    localStorage.setItem(HELPERS, on ? 'on' : 'off')
    setHelpers(on)
  }
  return { ql, typed: q.trim(), isHelpers, showHelpers, ...usePaged<Got<'GET /v1/history'>>(page => urlOf('GET /v1/history', { ...page, helpers: isHelpers ? '1' : undefined }), ql, p => p.agents) }
}

type Confirmed = () => Promise<PastAgent | undefined>

export function usePastAgent(id: string | undefined, listed: readonly PastAgent[]): { past: PastAgent | undefined; isLoading: boolean; confirmed: Confirmed } {
  const { data, isLoading, confirmed: heard } = useGotIf(id, 'GET /v1/history', { ids: id })
  const confirmed = async () => (await heard())?.agents[0]
  if (!id) return { past: undefined, isLoading: false, confirmed }
  return { past: data ? data.agents[0] : listed.find(p => p.id === id), isLoading, confirmed }
}

export const pastFound = ({ ql, page }: Pick<ReturnType<typeof usePast>, 'ql' | 'page'>, live: ReadonlySet<string>): PastAgent[] => page?.agents.filter(p => !live.has(p.id) && pastMatches(p, ql)) ?? []

export function PastGroup({ past, live, selected }: { past: ReturnType<typeof usePast>; live: ReadonlySet<string>; selected?: string }) {
  const { ql, typed, page, q, older, isHelpers, showHelpers } = past
  if (!page || (!ql && !q && !page.total && !page.helpers)) return null
  const rows = pastFound(past, live)
  const isFound = q === ql
  const total = isFound ? page.total : rows.length
  const helpers = page.helpers > 0 && (
    <button type="button" class="link more-btn" aria-expanded={isHelpers} onClick={() => showHelpers(!isHelpers)}>
      {isHelpers ? 'Hide monitors and drafters' : `Show ${countOf(page.helpers)} monitors and drafters`}
    </button>
  )
  return (
    <SideGroup id="past" name="Past" rows={rows} count={total} total={total} older={older && isFound && <ShowOlder older={older} />} foot={helpers} selected={selected} isSearching={Boolean(ql)} isShutOnRestart isTail first={NEWEST} more="older" isReading={!isFound} empty={!isFound ? 'Reading the past agents…' : ql ? `No past agent matches “${typed}”.` : 'No past agents.'}>
      {p => <PastRow key={p.id} p={p} isSelected={p.id === selected} />}
    </SideGroup>
  )
}

const PastRow = memo(({ p, isSelected }: { p: PastAgent; isSelected: boolean }) => {
  const h = HOW[p.how]
  const where = [p.role ? '' : KIND[p.kind], p.ticket, p.repo, p.worktree].filter(Boolean).join(' · ')
  return (
    <Row class="agent-row" isOn={isSelected} data-past={p.id} onClick={() => void go({ screen: Screen.Session, agentId: p.id, isPast: true })}>
      <span class="agent-top">
        <Ink title={h.name} tone={h.tone}>
          <Glyph mark={h.glyph} />
        </Ink>
        <b class="ellipsis grow">
          <AgentName a={{ title: p.title, role: p.role }} />
        </b>
        <span class="age"><Ago at={p.endedAt} /></span>
      </span>
      <span class="ellipsis sub agent-doing">{where}</span>
    </Row>
  )
})

const when = (ms: number): string => `${new Date(ms).toLocaleDateString(undefined, { weekday: 'short' })} ${timeOf(ms)}`

function ran(p: PastAgent): string {
  const m = Math.max(0, Math.round((p.endedAt - p.startedAt) / 60_000))
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
}

async function remove(p: PastAgent): Promise<void> {
  if (!(await ask(`Remove ${p.title} from Past? Its transcript stays on disk.`, 'Remove', true))) return
  const r = await actOn('DELETE /v1/history/{agentId}', { agentId: p.id })
  if (r.isOk && currentNav().route.agentId === p.id) pin({ agentId: undefined })
}

export const Where = { Same: 'same', New: 'new' } as const
export type Where = (typeof Where)[keyof typeof Where]
export function PastView({ p, confirmed }: { p: PastAgent; confirmed: Confirmed }) {
  const h = HOW[p.how]
  const links = useGotLast('GET /v1/history/{agentId}/links', { agentId: p.id }).data
  const [details, setDetails] = useState(false)
  const [busy, setBusy] = useState(false)
  const isNewOnly = !p.hasFolder && p.worktree !== ''
  const reopen = async (where: Where) => {
    setBusy(true)
    try {
      const now = await confirmed()
      if (now && (where === Where.New || now.hasFolder)) await actOn('POST /v1/history/{agentId}/reopen', { agentId: p.id }, { where })
    } finally {
      setBusy(false)
    }
  }
  const more: MoreAction[] = p.worktree && p.hasFolder ? [{ label: 'Reopen in new worktree', short: 'Reopen in new worktree', sub: 'A fresh one on its branch', icon: ICON.plus, disabled: busy, onClick: () => void reopen(Where.New) }] : []
  return (
    <>
      <section aria-label="Past session" class="session">
        <SessionHead
          look={h}
          a={{ title: p.title, role: p.role }}
          sub={`${h.name} · ${when(p.startedAt)} → ${when(p.endedAt)} · ${ran(p)}`}
          isDocked
          isOpen={details}
          onDetails={() => setDetails(d => !d)}
          more={<MoreActions links={more} last={{ label: 'Remove from Past', short: 'Remove from Past', sub: 'Its transcript stays on disk', icon: ICON.close, onClick: () => void confirmed().then(now => now && remove(now)) }} />}
          main={
            <Button kind="main" disabled={busy || (!p.hasFolder && !isNewOnly)} title={p.hasFolder || isNewOnly ? undefined : 'Its folder no longer exists'} onClick={() => void reopen(isNewOnly ? Where.New : Where.Same)}>
              {busy ? 'Reopening…' : isNewOnly ? 'Reopen in new worktree' : 'Reopen'}
            </Button>
          }
        />
        {!p.hasFolder && (
          <div class="session-says">
            <Banner tone={Tone.Danger} role="alert">
              <b>{p.worktree ? 'Its worktree is gone.' : 'Its folder is gone, so it can’t be reopened.'}</b>{' '}
              <span class="sub">
                {home(p.cwd)} no longer exists.
                {p.worktree && ` Reopen in new worktree checks out ${p.branch || 'its branch'} in a fresh worktree there and carries on the same conversation.`}
              </span>
            </Banner>
          </div>
        )}
        <Transcript key={p.id} id={p.id} />
      </section>
      <Inspector isDocked isOpen={details} close={() => setDetails(false)}>
        <OpenIn folder={p.hasFolder ? p.cwd : null} />
        <SessionFacts note="Reopen carries on this conversation in its own folder. Reopen in new worktree makes a fresh one on its branch. Either way it runs with the shared settings, and moves back up to the live groups.">
          <dt class="sub">Ended</dt>
          <Ink as="dd" tone={h.tone}>{h.name}</Ink>
          <dt class="sub">Started</dt>
          <dd>{when(p.startedAt)}</dd>
          <dt class="sub">Ran</dt>
          <dd>{ran(p)}</dd>
          <dt class="sub">Folder</dt>
          <dd class="mono">{home(p.cwd)}</dd>
          {p.branch && (
            <>
              <dt class="sub">Branch</dt>
              <dd class="mono">{p.branch}</dd>
            </>
          )}
        </SessionFacts>
        <WorkTree id={p.id} tickets={(links?.tickets ?? []).map(x => x.key)} prs={links?.prs ?? []} ended={links?.monitors ?? []} />
      </Inspector>
    </>
  )
}

const TurnRole = { User: 'user', Assistant: 'assistant', Tool: 'tool' } as const
type Turn = Got<'GET /v1/agents/{agentId}/transcript'>['turns'][number]

const PAGE = 200

const OneTurn = memo(({ t }: { t: Turn }) => (
  <div class={`turn turn-${t.role}`}>
    <span aria-hidden="true">{t.role === TurnRole.User ? '>' : '●'}</span>
    <span>{t.text}</span>
  </div>
))

export function Transcript({ id }: { id: string }) {
  const { isUp } = useLive()
  const [turns, setTurns] = useState<Turn[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [why, setWhy] = useState('')
  const [isRead, setRead] = useState(false)
  const [isLoading, setLoading] = useState(false)
  const [n, setN] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const below = useRef(0)
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight - below.current
  }, [turns])
  const load = (from: string | null, kept: Turn[]) => {
    if (isLoading) return
    setLoading(true)
    void send('GET /v1/agents/{agentId}/transcript', { agentId: id, limit: PAGE, cursor: from ?? undefined }).then(r => {
      setRead(true)
      setLoading(false)
      if (r.status !== 200) return setWhy(messageOf(r).message)
      setWhy('')
      below.current = kept.length && box.current ? box.current.scrollHeight - box.current.scrollTop : 0
      setTurns([...[...r.body.turns].reverse(), ...kept])
      setCursor(r.body.nextCursor)
    })
  }
  useEffect(() => load(cursor, turns), [n])
  useRetry(isUp, why !== '', () => setN(x => x + 1))
  return (
    <div class="transcript" role="log" aria-label="Transcript, read-only">
      <div class="transcript-bar">
        <Icon d={ICON.lock} size={14} width={2} />
        <span class="grow">Transcript · read-only</span>
      </div>
      <div ref={box} class="transcript-body">
        {cursor && <ShowOlder older={{ loaded: turns.length, isLoading, hasFailed: why !== '', load: () => load(cursor, turns) }} />}
        {why && (
          <Banner tone={Tone.Danger} role="alert">
            Couldn’t read the transcript: {why}
          </Banner>
        )}
        {!isRead && <Empty>Reading the transcript…</Empty>}
        {isRead && !why && !turns.length && <Empty>This transcript is empty.</Empty>}
        {turns.map((t, i) => (
          <OneTurn key={turns.length - i} t={t} />
        ))}
      </div>
    </div>
  )
}
