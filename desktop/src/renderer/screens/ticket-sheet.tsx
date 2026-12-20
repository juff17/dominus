import { useState } from 'preact/hooks'
import { PromptBox } from '../dictation/promptbox.tsx'
import { type Agent, D, State, act, ago, enc, openAgent, opened, useApi, useOnce } from '../api.ts'
import { STATE } from '../states.ts'
import { Switch, useEscape } from '../ui.tsx'
import { TicketMarkdown } from './draft-markdown.tsx'
import { EnvironmentPicker, useEnvironments } from './environments.tsx'
import { TICKET_ROLE } from './role-model.ts'
import { RoleTag } from './roles.tsx'
import { ROLE_NAME, Role } from './ticket-model.ts'
import { PrSection, endedText, reopenAgent } from './ticket-pr.tsx'
import { type TicketDetails, howOf, nextRole, saidBy } from './ticket-trail.ts'
import type { Ticket } from './tickets.tsx'

type AgentOf = (id: string | null) => Agent | undefined
const URGENT = new Set(['highest', 'high', 'critical', 'blocker'])

export function TicketSheet({ t, column, agentOf, close }: { t: Ticket; column: string; agentOf: AgentOf; close: () => void }) {
  const { data, error, reload } = useApi<{ details: TicketDetails | null; err: string | null }>(`/v1/tickets/${enc(t.key)}/details`, [t.updated])
  const why = data?.err ?? (data ? null : error)
  return (
    <aside aria-label={t.key} class="drawer ticket-sheet">
      <header class="ticket-head">
        <span>
          <span class="mono" style={{ color: 'var(--accent)', fontWeight: 600 }}>
            {t.key}
          </span>
          <span class="sub">{t.type}</span>
          {(t.isMoving || column) && <span class="ticket-column">{t.isMoving ? 'moving in Jira…' : column}</span>}
          <span class="grow" />
          <button type="button" class="b b-line" onClick={() => void D().open.url(t.url).then(opened)}>
            Jira ↗
          </button>
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            ×
          </button>
        </span>
        <h2>{t.title}</h2>
      </header>
      <div class="ticket-cols">
        <div class="ticket-text">
          {data?.details ? (
            <TicketText d={data.details} />
          ) : why ? (
            <div class="sub" role="status" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
              <span>Couldn't read the ticket's text: {why}</span>
              <button type="button" class="b b-line" onClick={reload}>
                Try again
              </button>
            </div>
          ) : (
            <span class="sub">Reading the ticket…</span>
          )}
        </div>
        <div class="ticket-side">
          <Agents t={t} agentOf={agentOf} close={close} />
          {t.pr && <PrSection pr={t.pr} />}
          <Facts t={t} d={data?.details ?? null} />
        </div>
      </div>
    </aside>
  )
}

function TicketText({ d }: { d: TicketDetails }) {
  return (
    <>
      {d.description ? <TicketMarkdown body={d.description} label="Description" /> : <span class="sub">No description in Jira.</span>}
      {d.links.length > 0 && (
        <section aria-label="Linked">
          <h3>
            Linked <span class="sub">{d.links.length}</span>
          </h3>
          {d.links.map(l => (
            <span key={`${l.how} ${l.key}`} class="ticket-link">
              <span class="sub">{l.how}</span>
              <button type="button" class="link mono" title="Open in Jira" onClick={() => void D().open.url(l.url).then(opened)}>
                {l.key}
              </button>
              <span class="ellipsis" title={l.title}>
                {l.title}
              </span>
              <span style={{ flexShrink: 0, color: l.isDone ? 'var(--ok)' : 'var(--sub)' }}>{l.status}</span>
            </span>
          ))}
        </section>
      )}
      <section aria-label="Comments">
        <h3>
          Comments {d.comments && <span class="sub">{d.commentCount}</span>}
        </h3>
        {!d.comments && <span class="sub">Couldn't read the comments.</span>}
        {d.comments?.map(c => (
          <div key={c.id} class="ticket-comment">
            <span class="sub">
              <b>{c.by}</b> {c.at > 0 && `${ago(c.at)} ago`}
            </span>
            <TicketMarkdown body={c.body} label={`Comment by ${c.by}`} />
          </div>
        ))}
        {d.comments && d.commentCount > d.comments.length && <span class="sub">{d.commentCount - d.comments.length} older in Jira</span>}
      </section>
    </>
  )
}

function Facts({ t, d }: { t: Ticket; d: TicketDetails | null }) {
  const updated = Date.parse(t.updated ?? '')
  const rows: [string, string][] = [
    ['Epic', t.parent ?? ''],
    ['Priority', t.priority ?? ''],
    ['Reporter', d?.reporter ?? ''],
    ['Points', t.points === undefined ? '' : String(t.points)],
    ['Labels', d?.labels.join(', ') ?? ''],
    ['Components', d?.components.join(', ') ?? ''],
    ['Updated', updated > 0 ? `${ago(updated)} ago` : ''],
  ]
  return (
    <section aria-label="Facts">
      <h3>Facts</h3>
      <dl class="ticket-facts">
        {rows
          .filter(([, value]) => value)
          .map(([name, value]) => (
            <div key={name}>
              <dt class="sub">{name}</dt>
              <dd style={{ color: name === 'Priority' && URGENT.has(value.toLowerCase()) ? 'var(--warn)' : undefined }}>{value}</dd>
            </div>
          ))}
      </dl>
    </section>
  )
}

type Details = Partial<Record<Role, string>>
const typed = new Map<string, Details>()

function Agents({ t, agentOf, close }: { t: Ticket; agentOf: AgentOf; close: () => void }) {
  const [details, setDetailsState] = useState<Details>(typed.get(t.key) ?? {})
  const setDetails = (next: Details) => {
    typed.set(t.key, next)
    setDetailsState(next)
  }
  useEscape(() => (Object.values(details).some(x => x !== undefined) ? setDetails({}) : close()))
  const next = nextRole(role => !!agentOf(t.agents[role]) || !!t.ended?.[role])
  return (
    <section aria-label="Agents">
      <h3>Agents</h3>
      {([Role.Work, Role.Review, Role.Test] as const).map(role => (
        <RoleCard key={role} t={t} role={role} a={agentOf(t.agents[role])} isNext={role === next} detail={details[role]} setDetail={text => setDetails({ ...typed.get(t.key), [role]: text })} />
      ))}
    </section>
  )
}

function RoleCard({ t, role, a, isNext, detail, setDetail }: { t: Ticket; role: Role; a: Agent | undefined; isNext: boolean; detail: string | undefined; setDetail: (text: string | undefined) => void }) {
  const [isFix, setIsFix] = useState(true)
  const [busy, once] = useOnce()
  const environments = useEnvironments()
  const [environmentId, setEnvironmentId] = useState('')
  const environment = environments.isAllowed ? environments.list.find(e => e.id === environmentId) : undefined
  const s = a ? (a.isStopped ? STATE.stopped : STATE[a.state]) : null
  const e = a ? undefined : t.ended?.[role]
  const h = e ? howOf(e) : null
  const name = ROLE_NAME[role].toLowerCase()
  const isOpen = detail !== undefined
  const needsYou = a?.state === State.Needs && !a.isStopped
  const said = a ? saidBy(a) : ''
  const start = () =>
    void once(async () => {
      const context = detail?.trim() ? detail : ''
      const r = await act('POST', `/v1/tickets/${enc(t.key)}/agents`, { role, ...(role === Role.Work ? {} : { isFix }), ...(context ? { context } : {}), ...(role === Role.Test && environment ? { environmentId: environment.id } : {}) })
      if (r.isOk) setDetail(undefined)
    })
  return (
    <div data-role={role} class="ticket-role" style={{ borderColor: needsYou ? 'var(--warn-line)' : undefined }}>
      <div class="ticket-role-head">
        <span style={{ color: s?.color ?? h?.color ?? 'var(--sub)', width: 14 }}>{s?.glyph ?? h?.glyph ?? '○'}</span>
        <RoleTag role={TICKET_ROLE[role]} />
        <span class="ellipsis grow" data-ended={e?.how} title={e && endedText(e)} style={{ fontSize: 'var(--text-sm)', color: s?.color ?? h?.color ?? 'var(--sub)' }}>
          {a ? `${s?.name} ${ago(a.stateSince)}` : e ? endedText({ ...e, branch: '' }) : 'Not started'}
        </span>
        {a ? (
          <button type="button" class={`b ${needsYou ? 'b-warn' : 'b-line'}`} aria-label={`Open the ${name}`} onClick={() => void openAgent(a)}>
            Open
          </button>
        ) : (
          <>
            {e?.id && (
              <button type="button" class="b b-line" disabled={busy || !e.hasFolder} title={e.hasFolder ? undefined : 'Its worktree is gone, so it can only be reopened from History'} onClick={() => void once(() => reopenAgent(t.key, role))}>
                Reopen
              </button>
            )}
            <button type="button" class={`b ${isNext ? 'b-fill' : 'b-line'}`} aria-label={`Start ${name}`} disabled={busy} onClick={start}>
              Start
            </button>
          </>
        )}
      </div>
      {said && <p class="clamp4">{said}</p>}
      {(a?.branch || e?.branch) && (
        <span class="mono sub ellipsis" style={{ fontSize: 'var(--text-sm)' }} title={a?.branch || e?.branch}>
          ⑂ {a?.branch || e?.branch}
        </span>
      )}
      {!a && t.startFailed?.role === role && (
        <span style={{ fontSize: 'var(--text-sm)', color: 'var(--danger)' }}>A rule couldn't start it: {failedWhy(t)}</span>
      )}
      {!a && isOpen && <DetailsField ticket={t.key} role={role} text={detail} set={setDetail} />}
      {!a && role === Role.Test && environments.isLoaded && <EnvironmentPicker environments={environments} value={environment?.id ?? ''} set={setEnvironmentId} />}
      {!a && (
        <div class="ticket-role-set">
          {role !== Role.Work && (
            <Switch label={`${ROLE_NAME[role]} may fix`} on={isFix} onChange={setIsFix}>
              Fixes allowed
            </Switch>
          )}
          <button type="button" class="link quiet-link sub" aria-expanded={isOpen} aria-label={`${isOpen ? 'Remove' : 'Add'} details for the ${name}`} onClick={() => setDetail(isOpen ? undefined : '')}>
            {isOpen ? 'Remove details' : 'Add details'}
          </button>
        </div>
      )}
    </div>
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

export const failedWhy = (t: Pick<Ticket, 'key' | 'startFailed'>): string => {
  const m = t.startFailed?.message ?? ''
  return m.startsWith(`${t.key}: `) ? m.slice(t.key.length + 2) : m
}
