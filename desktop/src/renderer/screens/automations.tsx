import { useEffect, useState } from 'preact/hooks'
import { act, go, useApi, useOnce } from '../api.ts'
import { Empty, ICON, Icon, Switch } from '../ui.tsx'
import { type Column, ROLE_NAME, type Role, type Rule } from './ticket-model.ts'

const sameRule = (a: Rule, b: Rule) => a.column === b.column && a.role === b.role
const ROLES = ['work', 'review', 'test'] as const
const RULE_GRID = { display: 'grid', gridTemplateColumns: '1.1fr 1fr 1.2fr 150px 40px 60px', gap: 8, alignItems: 'center' }
const EVENT = 'Ticket enters a column'
const startOf = (role: Role) => `Start the ${ROLE_NAME[role].toLowerCase()}`
const EVENT_CELL = { paddingLeft: 10, fontSize: 12.5, fontWeight: 600 }
const dimOf = (r: Rule) => ({ opacity: r.isOn ? 1 : 0.65 })
const FIX_NAME = { fix: 'Fixes allowed', report: 'Reports only' }

type View = { missing: string[]; fetch: { state: 'idle' | 'loading' | 'failed'; why?: string; err?: string }; board: { name: string; columns: Column[] } | null; rules: Rule[] }

export function Automations() {
  const { data, error, reload } = useApi<View>('/v1/tickets')
  return (
    <div class="page">
      <main class="main" aria-label="Automations">
        <header class="head">
          <h1>Automations</h1>
          <span class="sub">What happens on its own when something changes</span>
        </header>
        <div role="tablist" aria-label="Apps" class="tabs">
          <button type="button" role="tab" class="tab" aria-selected={true}>
            Jira {!!data?.board && data.rules.length > 0 && <span class="pill">{data.rules.length}</span>}
          </button>
        </div>
        {data?.fetch.state === 'failed' && !data.missing.length && <div class="banner">{data.fetch.err ?? data.fetch.why ?? 'Jira did not answer.'}</div>}
        {data?.board ? <JiraRules board={data.board.name} columns={data.board.columns} rules={data.rules} saved={reload} /> : data ? <NoBoard isLoading={data.fetch.state === 'loading'} /> : <Empty>{error ?? 'Reading the rules…'}</Empty>}
      </main>
    </div>
  )
}

const toJira = () => void go({ screen: 'settings', id: 'jira' })

function NoBoard({ isLoading }: { isLoading: boolean }) {
  if (isLoading) return <Empty>Reading the board…</Empty>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 10 }}>
      <p class="sub">Jira rules follow the columns of your Tickets board. Log in to Jira and pick a board first.</p>
      <button type="button" class="b b-accent" onClick={toJira}>
        Set up Jira in Settings…
      </button>
    </div>
  )
}

function JiraRules({ board, columns, rules, saved }: { board: string; columns: Column[]; rules: Rule[]; saved: () => void }) {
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
  const draft: Rule | null = column && role ? { column, role, isFix: role !== 'work' && isFix, isOn: true } : null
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
      const taken = !!col && isTaken({ column: col, role: x, isFix: false, isOn: true }, except)
      return (
        <option key={x} value={x} disabled={taken}>
          {taken ? `${startOf(x)} · already set for ${nameOf(col)}` : startOf(x)}
        </option>
      )
    })
  return (
    <div class="stack" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 18, overflow: 'auto', maxWidth: 1060 }}>
      <section aria-label="Rules" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <span style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
            <h2 style={{ fontSize: 15 }}>Rules</h2>
            <span class="sub">{board}</span>
            <button type="button" class="link" style={{ color: 'var(--patina)' }} onClick={toJira}>
              Change in Settings
            </button>
          </span>
          <p class="sub">A rule runs when you move a ticket on the Tickets board, and starts the agent as Start would in the ticket's drawer. A ticket that already has that agent doesn't get a second one, and moves made in Jira start nothing.</p>
        </span>
        <div data-rules style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div class="lbl" aria-hidden="true" style={{ ...RULE_GRID, padding: '0 12px 4px' }}>
            <span>When</span>
            <span>Which</span>
            <span>Do this</span>
            <span>Options</span>
            <span>On</span>
            <span />
          </div>
          {ordered.map(r => (
            <div key={idOf(r)} data-rule={idOf(r)} class="rule-row" style={{ ...RULE_GRID, padding: '5px 8px 5px 4px', border: `1px solid ${savedRule === idOf(r) ? 'var(--patina)' : 'var(--surface0)'}`, borderRadius: 9 }}>
              <span style={{ ...EVENT_CELL, ...dimOf(r) }}>{EVENT}</span>
              <span style={dimOf(r)}>
                <select class="field ghost" aria-label="Column" value={r.column} disabled={busy} onChange={e => change(r, { column: (e.target as HTMLSelectElement).value })}>
                  {columnOptions(r, r.column)}
                </select>
              </span>
              <span style={dimOf(r)}>
                <select class="field ghost" aria-label="Do this" value={r.role} disabled={busy} onChange={e => change(r, { role: (e.target as HTMLSelectElement).value as Role })}>
                  {roleOptions(r.column, r)}
                </select>
              </span>
              <span style={dimOf(r)}>
                {r.role === 'work' ? (
                  <span class="sub" style={{ paddingLeft: 10 }} title="The worker always makes changes">
                    —
                  </span>
                ) : (
                  <select class="field ghost sub-pick" aria-label="Options" value={r.isFix ? 'fix' : 'report'} disabled={busy} onChange={e => change(r, { isFix: (e.target as HTMLSelectElement).value === 'fix' })}>
                    <option value="report">{FIX_NAME.report}</option>
                    <option value="fix">{FIX_NAME.fix}</option>
                  </select>
                )}
              </span>
              <Switch label={`Run the rule for ${nameOf(r.column)} and the ${ROLE_NAME[r.role].toLowerCase()}`} on={r.isOn} disabled={busy} onChange={isOn => change(r, { isOn })} />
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
            <span style={EVENT_CELL}>{EVENT}</span>
            <span>
              <select class="field rule-pick" aria-label="New rule's column" value={column} disabled={!columns.length} onChange={e => setColumn((e.target as HTMLSelectElement).value)}>
                <option value="" disabled>
                  Pick a column
                </option>
                {columnOptions(role ? { column: '', role, isFix: false, isOn: true } : null)}
              </select>
            </span>
            <span>
              <select class="field rule-pick" aria-label="New rule's action" value={role} onChange={e => setRole((e.target as HTMLSelectElement).value as Role)}>
                <option value="" disabled>
                  Pick what to do
                </option>
                {roleOptions(column)}
              </select>
            </span>
            <span>
              {role && role !== 'work' && (
                <select class="field rule-pick" aria-label="New rule's options" value={isFix ? 'fix' : 'report'} onChange={e => setIsFix((e.target as HTMLSelectElement).value === 'fix')}>
                  <option value="report">{FIX_NAME.report}</option>
                  <option value="fix">{FIX_NAME.fix}</option>
                </select>
              )}
            </span>
            <span style={{ gridColumn: 'span 2', display: 'flex', justifyContent: 'flex-end' }}>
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
