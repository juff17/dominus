import type { ComponentChildren } from 'preact'
import { ShownKind, type TicketField } from '../../../../backend/clients/jira/ticket-field.ts'
import { PromptBox } from '../dictation/promptbox.tsx'
import { type Agent, D, State, openAgent, opened, useSetting, useAges } from '../api.ts'
import { type Got, actOn, useGot, useGotOn } from '../endpoints.ts'
import { Ago, Badge, Banner, Check, CloseButton, Ink, Pill, StateWords, Tag } from '../parts.tsx'
import { STATE, Tone, stateLook } from '../states.ts'
import { Glyph, ICON, Icon } from '../icons.tsx'
import { useSync } from '../effects.ts'
import { type KeptForm, keptForms } from '../keptform.ts'
import { Empty, Switch, forget, useEscape } from '../ui.tsx'
import { TicketMarkdown } from './draft-markdown.tsx'
import { EnvironmentPicker, useEnvironments } from './environments.tsx'
import { TICKET_ROLE } from './role-model.ts'
import { RoleTag } from './roles.tsx'
import type { EpicColors } from './epic-colors.ts'
import { Epic, JiraIcon, TicketKey, TypeIcon } from './ticket-marks.tsx'
import { ROLE_NAME, Role } from './ticket-model.ts'
import { PrSection, endedText, reopenAgent } from './ticket-pr.tsx'
import { Doing, starts } from './ticket-starts.ts'
import { fieldDate, howOf, nextRole, saidBy } from './ticket-trail.ts'
import type { Ticket, TicketDetails } from '../../../../backend/services/tickets/api.ts'
import { Button } from '../button.tsx'

type AgentOf = (id: string | null) => Agent | undefined

export function TicketSheet({ t, column, agentOf, colors, close }: { t: Ticket; colors: EpicColors; column: string; agentOf: AgentOf; close: () => void }) {
  const { data, error, reload } = useGotOn([t.updated], true, 'GET /v1/tickets/{ticketKey}/details', { ticketKey: t.key })
  const why = data?.err ?? (data ? null : error)
  return (
    <aside aria-label={t.key} class="ticket-sheet">
      <header class="over-head ticket-head">
        <div class="ticket-row">
          <TypeIcon t={t} />
          <TicketKey of={t.key} />
          {(t.isMoving || column) && <Tag>{t.isMoving ? 'moving in Jira…' : column}</Tag>}
          <span class="grow" />
          <Button onClick={() => void D().open.url(t.url).then(opened)}>
            Jira
            <Icon d={ICON.external} size={12} width={2.2} />
          </Button>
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
              <Button onClick={reload}>
                Try again
              </Button>
            </div>
          ) : (
            <Empty>Reading the ticket…</Empty>
          )}
        </div>
        <div class="ticket-side">
          <Agents t={t} agentOf={agentOf} close={close} />
          {t.pr && <PrSection pr={t.pr} />}
          <Facts t={t} d={data?.details ?? null} colors={colors} />
        </div>
      </div>
    </aside>
  )
}

function TicketText({ d }: { d: TicketDetails }) {
  return (
    <>
      {d.description ? <TicketMarkdown body={d.description} label="Description" /> : <Empty isSmall>No description in Jira.</Empty>}
      {d.fields.filter(f => f.kind === ShownKind.Long).map(f => (
        <section key={f.id} aria-label={f.name}>
          <h3 class="sect">{f.name}</h3>
          <TicketMarkdown body={f.value} label={f.name} />
        </section>
      ))}
      {d.links.length > 0 && (
        <section aria-label="Linked">
          <h3 class="sect">
            Linked <Pill>{d.links.length}</Pill>
          </h3>
          {d.links.map(l => (
            <span key={`${l.how} ${l.key}`} class="ticket-link">
              <span class="sub">{l.how}</span>
              <TypeIcon t={l} />
              <button type="button" class="text-link mono" title="Open in Jira" onClick={() => void D().open.url(l.url).then(opened)}>
                {l.key}
                <Icon d={ICON.external} size={12} width={2.2} />
              </button>
              <span class="ellipsis" title={l.title}>
                {l.title}
              </span>
              {l.isDone ? <Badge isSmall tone={Tone.Ok}>{l.status}</Badge> : <Tag>{l.status}</Tag>}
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
              {c.at > 0 && <span class="age"><Ago at={c.at} /></span>}
            </span>
            <TicketMarkdown body={c.body} label={`Comment by ${c.by}`} />
          </div>
        ))}
        {d.comments && d.commentCount > d.comments.length && <span class="sub">{d.commentCount - d.comments.length} older in Jira</span>}
      </section>
    </>
  )
}

function FieldValue({ f }: { f: TicketField }) {
  if (f.kind === ShownKind.Date || f.kind === ShownKind.Datetime) return <>{fieldDate(f)}</>
  if (f.kind !== ShownKind.Link) return <>{f.value}</>
  return (
    <button type="button" class="text-link" title="Open in the browser" onClick={() => void D().open.url(f.value).then(opened)}>
      {f.value}
    </button>
  )
}

function Facts({ t, d, colors }: { t: Ticket; d: TicketDetails | null; colors: EpicColors }) {
  const updated = Date.parse(t.updated ?? '')
  const fields = d?.fields.filter(f => f.kind !== ShownKind.Long) ?? []
  const rowOf = (f: TicketField): [string, ComponentChildren, string] => [f.name, <FieldValue f={f} />, f.id]
  const rows: [string, ComponentChildren, string?][] = [
    ['Assignee', t.assignee?.name || 'Unassigned'],
    ...fields.filter(f => f.kind === ShownKind.Person).map(rowOf),
    ['Reporter', d?.reporter ?? ''],
    ['Epic', t.parent && <Epic name={t.parent} color={colors.get(t.parent)} />],
    ['Priority', t.priority && <span class="ticket-priority"><JiraIcon path={t.priorityIcon} />{t.priority}</span>],
    ['Points', t.points === undefined ? '' : String(t.points)],
    ['Labels', d?.labels.join(', ') ?? ''],
    ['Components', d?.components.join(', ') ?? ''],
    ...fields.filter(f => f.kind !== ShownKind.Person).map(rowOf),
    ['Updated', updated > 0 && <Ago at={updated} />],
  ]
  return (
    <section aria-label="Facts">
      <h3 class="sect">Facts</h3>
      <dl class="facts">
        {rows
          .filter(([, value]) => value)
          .map(([name, value, id]) => (
            <div key={id ?? name}>
              <dt class="sub">{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
    </section>
  )
}

type StartPicks = { isOpen: boolean; isFix: boolean; review: boolean; test: boolean; environmentId: string }
const forms = keptForms<StartPicks>(forget, 'starting the agent you described')
const startOf = (t: Ticket, role: Role): KeptForm<StartPicks> => forms.at(`${t.key} ${role}`)
const ROLES = [Role.Work, Role.Review] as const

function Agents({ t, agentOf, close }: { t: Ticket; agentOf: AgentOf; close: () => void }) {
  useEscape(() => {
    const empty = ROLES.filter(role => !agentOf(t.agents[role]) && !starts.doing(t.key, role))
      .map(role => startOf(t, role))
      .filter(form => form.picks().isOpen && !form.isWritten())
    if (empty.length) for (const form of empty) form.pick({ isOpen: false })
    else close()
  })
  const next = nextRole(role => !!agentOf(t.agents[role]) || !!t.ended?.[role])
  const firstScope = useSetting('tickets.review.scope')
  return (
    <section aria-label="Agents">
      <h3 class="sect">Agents</h3>
      {ROLES.map(role => (
        <RoleCard key={role} t={t} role={role} a={agentOf(t.agents[role])} isNext={role === next} firstScope={firstScope} form={startOf(t, role)} />
      ))}
    </section>
  )
}

function RoleCard({ t, role, a, isNext, firstScope, form }: { t: Ticket; role: Role; a: Agent | undefined; isNext: boolean; firstScope: unknown; form: KeptForm<StartPicks> }) {
  form.useChanges()
  useSync(() => form.leave, [])
  const picks = form.picks()
  const { isOpen = false, isFix = true, environmentId = '' } = picks
  const isReviewing = picks.review ?? firstScope !== Scope.Test
  const isTesting = picks.test ?? firstScope !== Scope.Review
  const scope = scopeOf(isReviewing, isTesting)
  const doing = starts.useDoing(t.key, role)
  useSync(() => {
    if (a) starts.listed(t.key, role)
    return null
  }, [a?.id])
  const environments = useEnvironments()
  const environment = environments.list.find(e => e.id === environmentId)
  const takesEnvironment = role === Role.Work || isTesting
  const picker = takesEnvironment && environments.isLoaded && <EnvironmentPicker environments={environments} value={environment?.id ?? ''} set={id => form.pick({ environmentId: id })} />
  const canStart = !a && !doing
  const s = a ? stateLook(a) : doing ? { ...STATE.working, name: doing } : null
  const e = a ? undefined : t.ended?.[role]
  const now = useAges(ago => (a ? `${s?.name} ${ago(a.stateSince)}` : doing || (e ? endedText({ ...e, branch: '' }, ago) : 'Not started')))
  const ended = useAges(ago => (e ? endedText(e, ago) : '')) || undefined
  const h = e ? howOf(e) : null
  const tone = (s ?? h)?.tone
  const name = ROLE_NAME[role].toLowerCase()
  const needsYou = a?.state === State.Needs && !a.isStopped
  const said = a ? saidBy(a) : ''
  const start = () =>
    void starts.run(t.key, role, Doing.Start, async () => {
      const detail = form.text()
      const context = isOpen && detail.trim() ? detail : ''
      const review = role === Role.Review && scope ? { isFix, scope } : {}
      const on = takesEnvironment && environment ? { environmentId: environment.id } : {}
      const r = await actOn('POST /v1/tickets/{ticketKey}/agents', { ticketKey: t.key }, { role, ...review, ...on, ...(context ? { context } : {}) })
      if (r.isOk) {
        form.sent(detail)
        form.leave()
      }
      return r.isOk
    })
  return (
    <div data-role={role} class="card lifted" data-tone={needsYou ? Tone.Warn : undefined}>
      <div class="ticket-row ticket-role-head">
        <Ink class="ticket-glyph" tone={tone}><Glyph mark={s?.glyph ?? h?.glyph ?? '○'} /></Ink>
        <RoleTag role={TICKET_ROLE[role]} isColored />
        <Ink class="said ellipsis grow" data-ended={e?.how} title={ended} tone={tone}>
          <StateWords class="flows" mark={s?.glyph}>{now}</StateWords>
        </Ink>
        {a ? (
          <Button size="small" aria-label={`Go to session: ${name}`} onClick={() => void openAgent(a)}>
            Go to session
          </Button>
        ) : (
          <span class="ticket-role-acts">
            {e?.id && (
              <Button size="small" disabled={!!doing || !e.hasFolder} title={e.hasFolder ? undefined : 'Its worktree is gone, so it can only be reopened from Past'} onClick={() => void starts.run(t.key, role, Doing.Reopen, () => reopenAgent(t.key, role))}>
                Reopen
              </Button>
            )}
            <Button kind={isNext ? 'main' : undefined} size="small" aria-label={`Start ${name}`} disabled={!!doing || (role === Role.Review && !scope)} title={role === Role.Review && !scope ? 'Tick review, test or both' : undefined} onClick={start}>
              Start
            </Button>
          </span>
        )}
      </div>
      {said && <p class="clamp4 ticket-said">{said}</p>}
      {(a?.branch || e?.branch) && (
        <span class="mono sub ellipsis ticket-branch" title={a?.branch || e?.branch}>
          ⑂ {a?.branch || e?.branch}
        </span>
      )}
      {canStart && t.startFailed?.role === role && (
        <span class="ticket-failed">A rule couldn’t start it: {failedWhy(t)}</span>
      )}
      {canStart && isOpen && <DetailsField ticket={t.key} role={role} text={form.text()} set={form.type} />}
      {canStart && role === Role.Review && (
        <div class="ticket-halves">
          <Check on={isReviewing} onChange={on => form.pick({ review: on })}>
            Review the code
          </Check>
          <Check on={isTesting} onChange={on => form.pick({ test: on })}>
            Test it in the app
          </Check>
          {picker && <div class="ticket-half-env">{picker}</div>}
        </div>
      )}
      {canStart && role === Role.Work && picker}
      {canStart && (
        <div class="ticket-role-set">
          {role !== Role.Work && (
            <Switch label={`${ROLE_NAME[role]} may fix`} on={isFix} onChange={on => form.pick({ isFix: on })}>
              Fixes allowed
            </Switch>
          )}
          <button type="button" class="link quiet-link" aria-expanded={isOpen} aria-label={`${isOpen ? 'Remove' : 'Add'} details for the ${name}`} onClick={() => {
              if (isOpen) form.type('')
              form.pick({ isOpen: !isOpen })
            }}>
            {isOpen ? 'Remove details' : 'Add details'}
          </button>
        </div>
      )}
    </div>
  )
}

const Scope = { Both: 'both', Review: 'review', Test: 'test' } as const
type Scope = (typeof Scope)[keyof typeof Scope]

const scopeOf = (isReviewing: boolean, isTesting: boolean): Scope | null => (isReviewing && isTesting ? Scope.Both : isReviewing ? Scope.Review : isTesting ? Scope.Test : null)

type Chip = Got<'GET /v1/tickets/{ticketKey}/context'>['chips'][number]

function DetailsField({ ticket, role, text, set }: { ticket: string; role: Role; text: string; set: (text: string) => void }) {
  const { data } = useGot('GET /v1/tickets/{ticketKey}/context', { ticketKey: ticket, role })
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
            <Button icon={ICON.plus} key={c.id} data-chip={c.id} title={c.text} disabled={text.includes(c.text)} onClick={() => add(c)}>
              {c.label}
            </Button>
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
