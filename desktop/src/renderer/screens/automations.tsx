import { useEffect, useState } from 'preact/hooks'
import { call, go, messageOf, say, useApi, useNav, useOnce } from '../api.ts'
import { moveRule } from '../rules.ts'
import { Chevron, Empty, ICON, Icon, Switch } from '../ui.tsx'
import {
  type App,
  type Choice,
  type Draft,
  type Event,
  type Gate,
  REST,
  type Rule,
  type Show,
  type View,
  actsFor,
  asks,
  canAdd,
  changed,
  fill,
  firstDraft,
  fits,
  goesOut,
  isForge,
  isTaken,
  newer,
  ruleFrom,
  rulesOf,
  shownRules,
  whichChoices,
  whichLabel,
  withNew,
} from './automation-model.ts'
import { WhoPick } from './whopick.tsx'

const APPS: readonly string[] = ['jira', 'github', 'gitlab', 'sessions']
const SHOWS: readonly [Show, string][] = [
  ['all', 'Everything'],
  ['asks', 'Asks me first'],
  ['auto', 'Goes out without me'],
]

export function Automations() {
  const { route } = useNav()
  const { data: read, error, reload } = useApi<View>('/v1/automations')
  const [put, setPut] = useState<View | null>(null)
  const [show, setShow] = useState<Show>('all')
  if (!read) return <Empty>{error ?? 'Reading the rules…'}</Empty>
  const data = newer(read, put)
  const saved = (v: View | null) => {
    if (v) setPut(was => (was ? newer(v, was) : v))
    reload()
  }
  const app = data.apps.find(a => a.id === (APPS.includes(route.tab ?? '') ? route.tab : 'jira')) ?? data.apps[0]
  const rules = shownRules(data)
  const count = { all: rules.length, asks: rules.filter(asks).length, auto: rules.filter(goesOut).length }
  const events = app.events.filter(e => show === 'all' || rulesOf(data, app.id, e).some(r => fits(r, show)))
  return (
    <div class="page">
      <main class="main" aria-label="Automations">
        <header class="head">
          <h1>Automations</h1>
          <span class="sub">What happens on its own when something changes</span>
        </header>
        <div role="tablist" aria-label="Apps" class="tabs">
          {data.apps.map(a => (
            <button type="button" key={a.id} role="tab" class="tab" aria-selected={a.id === app.id} data-app={a.id} onClick={() => go({ screen: 'automations', tab: a.id })}>
              {a.name} <span class="pill">{rules.filter(r => r.app === a.id && fits(r, show)).length}</span>
            </button>
          ))}
        </div>
        <fieldset class="auto-show" aria-label="Show">
          {SHOWS.map(([id, name]) => (
            <button type="button" key={id} class="auto-chip" aria-pressed={show === id} onClick={() => setShow(id)}>
              {name} <span class="mono">{count[id]}</span>
            </button>
          ))}
        </fieldset>
        <Where app={app} board={data.board} />
        <div class="stack auto-list">
          <div class="auto-event auto-labels" aria-hidden="true">
            <span>When</span>
            <div class="auto-rule">
              {['Which', 'Do this', 'Options', 'Before it goes out', '', 'On'].map((x, i) => (
                <span key={i}>{x}</span>
              ))}
            </div>
          </div>
          {events.map(e => (
            <EventRules key={`${app.id}:${e.id}`} v={data} app={app.id} e={e} show={show} saved={saved} />
          ))}
          {!events.length && <p class="sub">No rule here does that.</p>}
        </div>
      </main>
    </div>
  )
}

function Where({ app, board }: { app: View['apps'][number]; board: View['board'] }) {
  if (app.id === 'sessions') return null
  const isOff = isForge(app.id) ? !app.where.length : !board
  const what = app.id === 'jira' ? (board ? `${board.name} board` : app.where.length ? 'The board hasn’t been read yet. Open Tickets to read it.' : 'Jira rules follow the columns of your Tickets board. Log in to Jira and pick a board first.') : isOff ? `${app.name} is off, so none of these run.` : app.where.join(', ')
  return (
    <p class="sub auto-where" data-testid="automations-where">
      {what}{' '}
      <button type="button" class="link" style={{ color: 'var(--patina)' }} onClick={() => void go({ screen: 'settings', id: app.id })}>
        {isOff ? `Set up ${app.name} in Settings` : 'Change in Settings'}
      </button>
    </p>
  )
}

type EventProps = { v: View; app: App; e: Event; show: Show; saved: (v: View | null) => void }

function EventRules({ v, app, e, show, saved }: EventProps) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [savedId, setSavedId] = useState('')
  const [busy, once] = useOnce()
  useEffect(() => {
    if (!savedId) return
    const id = setTimeout(() => setSavedId(''), 1600)
    return () => clearTimeout(id)
  }, [savedId])
  const mine = rulesOf(v, app, e)
  const save = (next: readonly Rule[], id = '') =>
    once(async () => {
      const reply = await call<View>('PUT', `/v1/automations/${app}/${e.id}`, { rules: next })
      const said = messageOf(reply)
      if (said.isOk) setSavedId(id)
      else say(said)
      saved(said.isOk ? reply.body : null)
      return said.isOk
    })
  const put = (r: Rule, d: Partial<Draft>) => {
    const next = changed(e, r, d)
    if (!isTaken(e, mine, next, r.id)) void save(mine.map(x => (x.id === r.id ? next : x)), r.id)
  }
  const add = () => {
    if (!draft?.which || isTaken(e, mine, draft)) return
    const r = ruleFrom(v, app, e, draft, crypto.randomUUID())
    void save(withNew(mine, r), r.id).then(isOk => {
      if (isOk) setDraft(null)
    })
  }
  const people = mine.filter(r => r.which !== REST)
  const rows = mine.filter(r => fits(r, show))
  const last = rows.filter(r => r.which === REST)
  const needsBoard = e.pick === 'columns' && !v.board
  const rowOf = (r: Rule) => {
    const name = whichLabel(v, app, e, r.which, people.length > 0)
    const at = people.indexOf(r)
    const canMove = show === 'all' && e.isFirst && at >= 0 && people.length > 1
    const move = (by: -1 | 1) => void save([...moveRule(people, at, by), ...mine.filter(x => x.which === REST)], r.id)
    return (
      <div key={r.id} class={`auto-rule ${r.isOn ? '' : 'off'} ${savedId === r.id ? 'saved' : ''}`} data-rule={r.id}>
        <Cells v={v} app={app} e={e} d={r} name={name} mine={mine} except={r.id} busy={busy} put={d => put(r, d)} />
        <span class="auto-move">
          {canMove && (
            <>
              <button type="button" class="icon-btn" aria-label={`Move ${name} up`} disabled={busy || at === 0} onClick={() => move(-1)}>
                <Chevron up />
              </button>
              <button type="button" class="icon-btn" aria-label={`Move ${name} down`} disabled={busy || at === people.length - 1} onClick={() => move(1)}>
                <Chevron />
              </button>
            </>
          )}
        </span>
        <span class="auto-own">
          {r.which !== REST && (
            <>
              <Switch label={`${e.name}, ${name}`} on={r.isOn} disabled={busy} onChange={isOn => void save(mine.map(x => (x.id === r.id ? { ...r, isOn } : x)), r.id)} />
              <button type="button" class="icon-btn" title="Remove rule" aria-label={`Remove the rule for ${e.name}, ${name}`} disabled={busy} onClick={() => void save(mine.filter(x => x.id !== r.id))}>
                <Icon d={ICON.close} size={14} width={2.2} />
              </button>
            </>
          )}
        </span>
      </div>
    )
  }
  return (
    <section class="auto-event" aria-label={e.name} data-event={e.id}>
      <div class="auto-when">
        <span>
          <b>{e.name}</b>
          {e.hint && <span class="sub">{e.hint}</span>}
        </span>
        {show === 'all' && !draft && !needsBoard && canAdd(v, app, e) && (
          <button type="button" class="b b-line" aria-label={`Add a rule for ${e.name}`} disabled={busy} onClick={() => setDraft(firstDraft(v, app, e))}>
            <Icon d={ICON.plus} size={11} width={2.4} />
            Add
          </button>
        )}
      </div>
      <div class="auto-rules">
        {people.filter(r => rows.includes(r)).map(rowOf)}
        {!rows.length && !draft && <span class="sub auto-none">{needsBoard ? 'Needs a Jira board' : 'Nothing happens'}</span>}
        {draft && (
          <form
            class="auto-rule draft"
            aria-label={`New rule for ${e.name}`}
            onSubmit={x => {
              x.preventDefault()
              add()
            }}
          >
            <Cells v={v} app={app} e={e} d={draft} name={draft.which ? whichLabel(v, app, e, draft.which) : ''} mine={mine} except="" busy={busy} isNew put={d => setDraft(fill(e, { ...draft, ...d }))} />
            <span />
            <span class="auto-own">
              <button type="submit" class="b b-fill" disabled={busy || !draft.which || isTaken(e, mine, draft)}>
                Add
              </button>
              <button type="button" class="icon-btn" aria-label="Cancel the new rule" onClick={() => setDraft(null)}>
                <Icon d={ICON.close} size={14} width={2.2} />
              </button>
            </span>
          </form>
        )}
        {last.map(rowOf)}
      </div>
    </section>
  )
}

type CellsProps = { v: View; app: App; e: Event; d: Draft; name: string; mine: readonly Rule[]; except: string; busy: boolean; isNew?: boolean; put: (d: Partial<Draft>) => void }

function Cells({ v, app, e, d, name, mine, except, busy, isNew = false, put }: CellsProps) {
  const taken = (x: Partial<Draft>) => isTaken(e, mine, fill(e, { ...d, ...x }), except)
  const opts = e.acts.find(a => a.value === d.act)?.opts ?? []
  const own = { busy, isNew }
  return (
    <>
      <span>
        {d.which === REST ? (
          <span class="auto-fixed">{name}</span>
        ) : e.pick === 'people' && isForge(app) ? (
          <WhoPick label="Which" text={name || 'Pick someone'} value={d.which} app={app} choices={whichChoices(v, app, e)} isTaken={which => taken({ which })} people={v.people[app]} disabled={busy} isNew={isNew} pick={which => put({ which })} />
        ) : (
          <Cell label="Which" value={d.which} name={name} choices={whichChoices(v, app, e)} isTaken={which => taken({ which })} none={e.pick === 'repos' ? 'Pick a repo' : e.pick === 'columns' ? 'Pick a column' : 'Pick one'} pick={which => put({ which })} {...own} />
        )}
      </span>
      <span>
        <Cell label="Do this" value={d.act} choices={actsFor(e, d.which)} isTaken={act => taken({ act })} pick={act => put({ act })} {...own} />
      </span>
      <span>{d.opt !== undefined && <Cell label="Options" value={d.opt} choices={opts} pick={opt => put({ opt })} {...own} />}</span>
      <span data-gate={d.gate}>{d.gate !== undefined && <Cell label="Before it goes out" value={d.gate} choices={e.gates} pick={gate => put({ gate: gate as Gate })} {...own} />}</span>
    </>
  )
}

type CellProps = { label: string; value: string; name?: string; choices: readonly Choice[]; isTaken?: (value: string) => boolean; none?: string; busy: boolean; isNew: boolean; pick: (value: string) => void }

function Cell({ label, value, name, choices, isTaken: taken = () => false, none, busy, isNew, pick }: CellProps) {
  const isListed = choices.some(c => c.value === value)
  const open = choices.filter(c => c.value === value || !taken(c.value))
  if (isListed && open.length === 1) return <span class="auto-fixed">{open[0].label}</span>
  return (
    <select class={`field ${isNew ? 'rule-pick' : 'ghost'}`} aria-label={label} value={value} disabled={busy} onChange={e => pick((e.target as HTMLSelectElement).value)}>
      {!value && (
        <option value="" disabled>
          {none}
        </option>
      )}
      {choices.map(c => (
        <option key={c.value} value={c.value} disabled={c.value !== value && taken(c.value)}>
          {c.label}
        </option>
      ))}
      {value && !isListed && <option value={value}>{name ?? value}</option>}
    </select>
  )
}
