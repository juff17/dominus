import { useState } from 'preact/hooks'
import { PromptBox } from '../dictation/promptbox.tsx'
import { type Agent, D, State, act, ago, enc, openAgent, opened, useApi, useOnce, useSetting } from '../api.ts'
import { Banner, Check, CloseButton, Pill, Tag } from '../parts.tsx'
import { STATE, Tone } from '../states.ts'
import { Empty, ICON, Icon, Switch, useEscape } from '../ui.tsx'
import { TicketMarkdown } from './draft-markdown.tsx'
import { EnvironmentPicker, useEnvironments } from './environments.tsx'
import { TICKET_ROLE } from './role-model.ts'
import { RoleTag } from './roles.tsx'
import { ROLE_NAME, Role } from './ticket-model.ts'
import { PrSection, endedText, reopenAgent } from './ticket-pr.tsx'
import { type TicketDetails, howOf, nextRole, saidBy } from './ticket-trail.ts'
import type { Ticket } from './tickets.tsx'

type AgentOf = (id: string | null) => Agent | undefined

export function TicketSheet({ t, column, agentOf, close }: { t: Ticket; column: string; agentOf: AgentOf; close: () => void }) {
  const { data, error, reload } = useApi<{ details: TicketDetails | null; err: string | null }>(`/v1/tickets/${enc(t.key)}/details`, [t.updated])
  const why = data?.err ?? (data ? null : error)
  return (
    <aside aria-label={t.key} class="ticket-sheet">
      <header class="over-head ticket-head">
        <div class="ticket-row">
          <span class="mono ticket-key">
            {t.key}
          </span>
          <span class="sub">{t.type}</span>
          {(t.isMoving || column) && <Tag>{t.isMoving ? 'moving in Jira…' : column}</Tag>}
          <span class="grow" />
          <button type="button" class="b b-line" onClick={() => void D().open.url(t.url).then(opened)}>
            Jira
            <Icon d={ICON.external} size={12} width={2.2} />
          </button>
          <CloseButton onClick={close} />
        </div>
        <h2>{t.title}</h2>
      </header>
      <div class="ticket-cols">
        <div class="ticket-text">
          {data?.details ? (
            <TicketText d={data.details} />
          ) : why ? (
            <div class="ticket-unread">
              <Banner tone={Tone.Danger} role="alert">
                Couldn’t read the ticket’s text: {why}
              </Banner>
              <button type="button" class="b b-line" onClick={reload}>
                Try again
              </button>
            </div>
          ) : (
            <Empty>Reading the ticket…</Empty>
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
      {d.description ? <TicketMarkdown body={d.description} label="Description" /> : <Empty isSmall>No description in Jira.</Empty>}
      {d.links.length > 0 && (
        <section aria-label="Linked">
          <h3 class="sect">
            Linked <Pill>{d.links.length}</Pill>
          </h3>
          {d.links.map(l => (
            <span key={`${l.how} ${l.key}`} class="ticket-link">
              <span class="sub">{l.how}</span>
              <button type="button" class="text-link mono" title="Open in Jira" onClick={() => void D().open.url(l.url).then(opened)}>
                {l.key}
                <Icon d={ICON.external} size={12} width={2.2} />
              </button>
              <span class="ellipsis" title={l.title}>
                {l.title}
              </span>
              <Tag tone={l.isDone ? Tone.Ok : undefined}>{l.status}</Tag>
            </span>
          ))}
        </section>
      )}
      <section aria-label="Comments">
        <h3 class="sect">
          Comments {d.comments && <Pill>{d.commentCount}</Pill>}
        </h3>
        {!d.comments && <Banner tone={Tone.Danger}>Couldn’t read the comments.</Banner>}
        {d.comments?.map(c => (
          <div key={c.id} class="comment">
            <span class="comment-by">
              <b>{c.by}</b>
              {c.at > 0 && <span class="age">{ago(c.at)}</span>}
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
    ['Updated', updated > 0 ? ago(updated) : ''],
  ]
  return (
    <section aria-label="Facts">
      <h3 class="sect">Facts</h3>
      <dl class="facts">
        {rows
          .filter(([, value]) => value)
          .map(([name, value]) => (
            <div key={name}>
              <dt class="sub">{name}</dt>
              <dd>{value}</dd>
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
  const firstScope = useSetting('tickets.review.scope')
  return (
    <section aria-label="Agents">
      <h3 class="sect">Agents</h3>
      {([Role.Work, Role.Review] as const).map(role => (
        <RoleCard key={role} t={t} role={role} a={agentOf(t.agents[role])} isNext={role === next} firstScope={firstScope} detail={details[role]} setDetail={text => setDetails({ ...typed.get(t.key), [role]: text })} />
      ))}
    </section>
  )
}

function RoleCard({ t, role, a, isNext, firstScope, detail, setDetail }: { t: Ticket; role: Role; a: Agent | undefined; isNext: boolean; firstScope: unknown; detail: string | undefined; setDetail: (text: string | undefined) => void }) {
  const [isFix, setIsFix] = useState(true)
  const [picks, setPicks] = useState<Partial<Record<Half, boolean>>>({})
  const isReviewing = picks.review ?? firstScope !== Scope.Test
  const isTesting = picks.test ?? firstScope !== Scope.Review
  const scope = scopeOf(isReviewing, isTesting)
  const [busy, once] = useOnce()
  const environments = useEnvironments()
  const [environmentId, setEnvironmentId] = useState('')
  const environment = environments.isAllowed ? environments.list.find(e => e.id === environmentId) : undefined
  const takesEnvironment = role === Role.Work || isTesting
  const picker = takesEnvironment && environments.isLoaded && <EnvironmentPicker environments={environments} value={environment?.id ?? ''} set={setEnvironmentId} />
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
      const review = role === Role.Review && scope ? { isFix, scope } : {}
      const on = takesEnvironment && environment ? { environmentId: environment.id } : {}
      const r = await act('POST', `/v1/tickets/${enc(t.key)}/agents`, { role, ...review, ...on, ...(context ? { context } : {}) })
      if (r.isOk) setDetail(undefined)
    })
  return (
    <div data-role={role} class="card" data-tone={needsYou ? Tone.Warn : undefined}>
      <div class="ticket-row ticket-role-head">
        <span class="ticket-glyph" style={{ color: s?.color ?? h?.color }}>{s?.glyph ?? h?.glyph ?? '○'}</span>
        <RoleTag role={TICKET_ROLE[role]} />
        <span class="said ellipsis grow" data-ended={e?.how} title={e && endedText(e)} style={{ color: s?.color ?? h?.color }}>
          {a ? `${s?.name} ${ago(a.stateSince)}` : e ? endedText({ ...e, branch: '' }) : 'Not started'}
        </span>
        {a ? (
          <button type="button" class={`b b-small ${needsYou ? 'b-warn' : 'b-line'}`} aria-label={`Go to session: ${name}`} onClick={() => void openAgent(a)}>
            Go to session
          </button>
        ) : (
          <span class="ticket-role-acts">
            {e?.id && (
              <button type="button" class="b b-line b-small" disabled={busy || !e.hasFolder} title={e.hasFolder ? undefined : 'Its worktree is gone, so it can only be reopened from Past'} onClick={() => void once(() => reopenAgent(t.key, role))}>
                Reopen
              </button>
            )}
            <button type="button" class={`b b-small ${isNext ? 'b-fill' : 'b-line'}`} aria-label={`Start ${name}`} disabled={busy || (role === Role.Review && !scope)} title={role === Role.Review && !scope ? 'Tick review, test or both' : undefined} onClick={start}>
              Start
            </button>
          </span>
        )}
      </div>
      {said && <p class="clamp4 ticket-said">{said}</p>}
      {(a?.branch || e?.branch) && (
        <span class="mono sub ellipsis ticket-branch" title={a?.branch || e?.branch}>
          ⑂ {a?.branch || e?.branch}
        </span>
      )}
      {!a && t.startFailed?.role === role && (
        <span class="ticket-failed">A rule couldn’t start it: {failedWhy(t)}</span>
      )}
      {!a && isOpen && <DetailsField ticket={t.key} role={role} text={detail} set={setDetail} />}
      {!a && role === Role.Review && (
        <div class="ticket-halves">
          <Check on={isReviewing} onChange={on => setPicks({ ...picks, review: on })}>
            Review the code
          </Check>
          <Check on={isTesting} onChange={on => setPicks({ ...picks, test: on })}>
            Test it in the app
          </Check>
          {picker && <div class="ticket-half-env">{picker}</div>}
        </div>
      )}
      {!a && role === Role.Work && picker}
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

const Scope = { Both: 'both', Review: 'review', Test: 'test' } as const
type Scope = (typeof Scope)[keyof typeof Scope]
type Half = 'review' | 'test'

const scopeOf = (isReviewing: boolean, isTesting: boolean): Scope | null => (isReviewing && isTesting ? Scope.Both : isReviewing ? Scope.Review : isTesting ? Scope.Test : null)

type Chip = { id: string; label: string; text: string }

function DetailsField({ ticket, role, text, set }: { ticket: string; role: Role; text: string; set: (text: string) => void }) {
  const { data } = useApi<{ max: number; chips: Chip[] }>(`/v1/tickets/${enc(ticket)}/context?role=${role}`)
  const max = data?.max ?? 2000
  const name = ROLE_NAME[role].toLowerCase()
  const add = (c: Chip) => set((text.trim() ? `${text.trimEnd()}\n\n${c.text}` : c.text).slice(0, max))
  return (
    <div data-details={role} class="ticket-details">
      <label class="lbl" for={`context-${role}`}>
        What should the {name} know that the ticket doesn’t say?
      </label>
      <PromptBox id={`context-${role}`} label={`What should the ${name} know that the ticket doesn’t say?`} rows={4} maxLength={max} isFocused placeholder="Optional" value={text} onChange={set} />
      {!!data?.chips.length && (
        <div class="ticket-chips">
          {data.chips.map(c => (
            <button type="button" key={c.id} class="b b-line" data-chip={c.id} title={c.text} disabled={text.includes(c.text)} onClick={() => add(c)}>
              <Icon d={ICON.plus} size={14} width={2} />
              {c.label}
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
