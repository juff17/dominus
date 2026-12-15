import { useEffect, useState } from 'preact/hooks'
import { act, useOnce } from '../api.ts'
import { ICON, Icon } from '../ui.tsx'
import { type Column, ROLE_NAME, type Role, type Rule } from './ticket-model.ts'

const sameRule = (a: Rule, b: Rule) => a.column === b.column && a.role === b.role
const ROLES = ['work', 'review', 'test'] as const
const RULE_GRID = { display: 'grid', gridTemplateColumns: '1.25fr 1fr 150px 64px', gap: 8, alignItems: 'center' }
const FIX_NAME = { fix: 'Fixes allowed', report: 'Reports only' }

export function Automation({ columns, rules, saved }: { columns: Column[]; rules: Rule[]; saved: () => void }) {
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
  const draft: Rule | null = column && role ? { column, role, isFix: role !== 'work' && isFix } : null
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
      const taken = !!col && isTaken({ column: col, role: x, isFix: false }, except)
      return (
        <option key={x} value={x} disabled={taken}>
          {taken ? `${ROLE_NAME[x].toLowerCase()} · already set for ${nameOf(col)}` : ROLE_NAME[x].toLowerCase()}
        </option>
      )
    })
  return (
    <div class="stack" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 18, overflow: 'auto', maxWidth: 760 }}>
      <section aria-label="Rules" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <span style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h2 style={{ fontSize: 15 }}>Rules</h2>
          <p class="sub">When you move a ticket into a column on this board, start an agent on it, as Start would in its drawer. A ticket that already has that agent doesn't get a second one, and moves made in Jira start nothing.</p>
        </span>
        <div data-rules style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div class="lbl" aria-hidden="true" style={{ ...RULE_GRID, padding: '0 12px 4px' }}>
            <span>When a ticket enters</span>
            <span>Start the</span>
            <span>Fixes</span>
            <span />
          </div>
          {ordered.map(r => (
            <div key={idOf(r)} data-rule={idOf(r)} class="rule-row" style={{ ...RULE_GRID, padding: '5px 8px 5px 4px', border: `1px solid ${savedRule === idOf(r) ? 'var(--patina)' : 'var(--surface0)'}`, borderRadius: 9 }}>
              <span>
                <select class="field ghost" aria-label="Column" value={r.column} disabled={busy} onChange={e => change(r, { column: (e.target as HTMLSelectElement).value })}>
                  {columnOptions(r, r.column)}
                </select>
              </span>
              <span>
                <select class="field ghost" aria-label="Agent" value={r.role} disabled={busy} onChange={e => change(r, { role: (e.target as HTMLSelectElement).value as Role })}>
                  {roleOptions(r.column, r)}
                </select>
              </span>
              <span>
                {r.role === 'work' ? (
                  <span class="sub" style={{ paddingLeft: 10 }} title="The worker always makes changes">
                    —
                  </span>
                ) : (
                  <select class="field ghost sub-pick" aria-label="Fixes" value={r.isFix ? 'fix' : 'report'} disabled={busy} onChange={e => change(r, { isFix: (e.target as HTMLSelectElement).value === 'fix' })}>
                    <option value="report">{FIX_NAME.report}</option>
                    <option value="fix">{FIX_NAME.fix}</option>
                  </select>
                )}
              </span>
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
            <span>
              <select class="field rule-pick" aria-label="New rule's column" value={column} disabled={!columns.length} onChange={e => setColumn((e.target as HTMLSelectElement).value)}>
                <option value="" disabled>
                  Pick a column
                </option>
                {columnOptions(role ? { column: '', role, isFix: false } : null)}
              </select>
            </span>
            <span>
              <select class="field rule-pick" aria-label="New rule's agent" value={role} onChange={e => setRole((e.target as HTMLSelectElement).value as Role)}>
                <option value="" disabled>
                  Pick an agent
                </option>
                {roleOptions(column)}
              </select>
            </span>
            <span>
              {role && role !== 'work' && (
                <select class="field rule-pick" aria-label="New rule's fixes" value={isFix ? 'fix' : 'report'} onChange={e => setIsFix((e.target as HTMLSelectElement).value === 'fix')}>
                  <option value="report">{FIX_NAME.report}</option>
                  <option value="fix">{FIX_NAME.fix}</option>
                </select>
              )}
            </span>
            <span style={{ display: 'flex', justifyContent: 'flex-end' }}>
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
