import { useState } from 'preact/hooks'
import { say } from '../api.ts'
import { type Rule, addAuthors, moveRule, putRule, removeRule } from '../rules.ts'

type Action = { value: string; label: string; sub: string }
export type RulesRowData = { key?: string; label?: string; sub?: string; value?: unknown; actions?: Action[]; author?: string; maxAuthors?: number; max?: number }

const TONE: Record<string, string> = { fix: 'var(--patina)', ask: 'var(--peach)', reply: 'var(--blue)', ignore: 'var(--overlay2)' }
const toneOf = (action: string) => TONE[action] ?? 'var(--overlay1)'

const Plus = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round' }}>
    <path d="M12 5v14M5 12h14" />
  </svg>
)
export const Chevron = ({ up }: { up?: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }}>
    <path d={up ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
  </svg>
)
const Cross = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round' }}>
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
)

export function RulesRow({ r, where, change }: { r: RulesRowData; where?: string; change: (v: unknown) => Promise<boolean> }) {
  const rules = Array.isArray(r.value) ? (r.value as Rule[]) : []
  const actions = r.actions ?? []
  const [open, setOpen] = useState<number | null>(null)
  const full = rules.length >= (r.max ?? Number.POSITIVE_INFINITY)
  const save = async (next: Rule[]) => {
    const took = await change(next)
    if (took) setOpen(null)
    return took
  }
  const nameOf = (a: string) => actions.find(x => x.value === a)
  return (
    <div data-setting={r.key} style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 0 12px' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20 }}>
        <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
          {where && (
            <span style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
              <b style={{ fontWeight: 600 }}>{r.label}</b>
              <span class="sub" style={{ fontSize: 11.5 }}>
                {where}
              </span>
            </span>
          )}
          <span class="sub" style={{ fontSize: 12, lineHeight: '17px' }}>
            {r.sub}
          </span>
        </span>
        {rules.length > 0 && (
          <button type="button" class="b b-line" disabled={full || open !== null} onClick={() => setOpen(rules.length)}>
            <Plus />
            Add rule
          </button>
        )}
      </div>

      {!rules.length && open === null && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 10, padding: '18px 20px', border: '1px dashed var(--surface1)', borderRadius: 12 }}>
          <b style={{ fontWeight: 600 }}>No comment rules</b>
          <span class="sub" style={{ fontSize: 12.5 }}>
            Every comment follows Auto-fix review comments. Add a rule to treat a teammate or a review bot differently.
          </span>
          <button type="button" class="b b-fill" onClick={() => setOpen(0)}>
            <Plus />
            Add rule
          </button>
        </div>
      )}

      {[...rules, ...(open === rules.length ? [null] : [])].map((rule, i) =>
        open === i ? (
          <RuleForm key={`f${i}`} n={i + 1} rule={rule} actions={actions} pattern={r.author} maxAuthors={r.maxAuthors ?? 20} onCancel={() => setOpen(null)} onRemove={rule ? () => void save(removeRule(rules, i)) : undefined} onSave={(authors, action) => save(putRule(rules, i, authors, action))} />
        ) : rule ? (
          <div key={`r${i}`} data-rule={i} style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '10px 10px 10px 14px', border: '1px solid var(--surface0)', borderRadius: 12, background: '#131515' }}>
            <span class="mono" style={{ width: 22, height: 22, flexShrink: 0, borderRadius: 11, background: 'var(--surface0)', color: 'var(--subtext0)', font: '600 11px/22px var(--font-mono)', textAlign: 'center' }}>
              {i + 1}
            </span>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                <span class="sub" style={{ fontSize: 12 }}>
                  Comments from
                </span>
                {rule.match.authors.map(a => (
                  <span key={a} class="mono" style={{ height: 22, padding: '0 8px', borderRadius: 6, background: 'var(--surface0)', fontSize: 12, lineHeight: '22px' }}>
                    {a}
                  </span>
                ))}
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 22, padding: '0 8px', borderRadius: 6, border: `1px solid ${toneOf(rule.action)}`, color: toneOf(rule.action), fontSize: 12, fontWeight: 600 }}>
                  <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 3, background: toneOf(rule.action) }} />
                  {nameOf(rule.action)?.label ?? rule.action}
                </span>
                <span class="sub" style={{ fontSize: 12 }}>
                  {nameOf(rule.action)?.sub}
                </span>
              </span>
            </div>
            <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              <button type="button" class="icon-btn" aria-label={`Move rule ${i + 1} up`} disabled={i === 0 || open !== null} onClick={() => void change(moveRule(rules, i, -1))}>
                <Chevron up />
              </button>
              <button type="button" class="icon-btn" aria-label={`Move rule ${i + 1} down`} disabled={i === rules.length - 1 || open !== null} onClick={() => void change(moveRule(rules, i, 1))}>
                <Chevron />
              </button>
              <button type="button" class="b b-line" style={{ marginLeft: 6 }} disabled={open !== null} onClick={() => setOpen(i)}>
                Edit
              </button>
              <button type="button" class="icon-btn" aria-label={`Remove rule ${i + 1}`} disabled={open !== null} onClick={() => void change(removeRule(rules, i))}>
                <Cross />
              </button>
            </span>
          </div>
        ) : null,
      )}
    </div>
  )
}

type FormProps = {
  n: number
  rule: Rule | null
  actions: Action[]
  pattern?: string
  maxAuthors: number
  onCancel: () => void
  onRemove?: () => void
  onSave: (authors: string[], action: string) => Promise<boolean>
}

function RuleForm({ n, rule, actions, pattern, maxAuthors, onCancel, onRemove, onSave }: FormProps) {
  const [authors, setAuthors] = useState<string[]>(rule?.match.authors ?? [])
  const [action, setAction] = useState(rule?.action ?? actions[0]?.value ?? '')
  const [typed, setTyped] = useState('')
  const re = new RegExp(pattern ?? '^.+$', 'i')
  const id = `rule-who-${n}`
  const take = (text: string): string[] | null => {
    const { authors: next, bad } = addAuthors(authors, text, re)
    if (bad.length) {
      say({ isOk: false, message: `Not a GitHub or GitLab username: ${bad.join(', ')}` })
      return null
    }
    if (next.length > maxAuthors) {
      say({ isOk: false, message: `A rule takes at most ${maxAuthors} usernames` })
      return null
    }
    setAuthors(next)
    setTyped('')
    return next
  }
  const submit = () => {
    const all = typed.trim() ? take(typed) : authors
    if (!all) return
    if (!all.length) {
      say({ isOk: false, message: 'Add at least one username' })
      return
    }
    void onSave(all, action)
  }
  return (
    <form
      data-rule-form={n - 1}
      style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: '16px 16px 14px', border: '1px solid var(--patina)', borderRadius: 12, background: '#121615' }}
      onSubmit={e => {
        e.preventDefault()
        submit()
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ width: 22, height: 22, borderRadius: 11, background: 'var(--patina)', color: 'var(--crust)', font: '700 11px/22px var(--font-mono)', textAlign: 'center' }}>{n}</span>
        <b style={{ fontWeight: 600, fontSize: 14 }}>{rule ? `Edit rule ${n}` : 'New rule'}</b>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label for={id} style={{ fontWeight: 600, fontSize: 12.5 }}>
          Comments from
        </label>
        <div class="field" style={{ flexWrap: 'wrap', height: 'auto', minHeight: 36, padding: '4px 8px', gap: 6 }}>
          {authors.map(a => (
            <span key={a} class="mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 24, padding: '0 4px 0 8px', borderRadius: 6, background: 'var(--surface0)', color: 'var(--text)', fontSize: 12 }}>
              {a}
              <button type="button" class="icon-btn" aria-label={`Remove ${a}`} style={{ width: 18, height: 18 }} onClick={() => setAuthors(authors.filter(x => x !== a))}>
                <Cross size={10} />
              </button>
            </span>
          ))}
          <input
            id={id}
            class="mono"
            // biome-ignore lint/a11y/noAutofocus: the form opens on a click, and typing a username is what comes next
            autoFocus
            value={typed}
            placeholder={authors.length ? '' : 'alice, renovate[bot]'}
            style={{ flex: 1, minWidth: 140, height: 26, fontSize: 12 }}
            onInput={e => {
              const v = (e.target as HTMLInputElement).value
              if (/[\s,]$/.test(v)) take(v)
              else setTyped(v)
            }}
            onKeyDown={e => {
              if (e.key === 'Enter' && typed.trim()) {
                e.preventDefault()
                take(typed)
              } else if (e.key === 'Backspace' && !typed && authors.length) setAuthors(authors.slice(0, -1))
            }}
          />
        </div>
        <span class="sub" style={{ fontSize: 12 }}>
          GitHub or GitLab usernames, as the PR shows them; ↵ or a comma adds one. A bot keeps its suffix, like <span class="mono">[bot]</span>.
        </span>
      </div>

      <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <legend style={{ padding: '0 0 6px', fontWeight: 600, fontSize: 12.5 }}>What to do</legend>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 8 }}>
          {actions.map(a => (
            <label key={a.value} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 12px', borderRadius: 8, border: `1px solid ${a.value === action ? 'var(--patina)' : 'var(--surface0)'}`, background: a.value === action ? '#15201d' : 'transparent', cursor: 'pointer' }}>
              <input type="radio" name={`rule-action-${n}`} checked={a.value === action} onChange={() => setAction(a.value)} style={{ margin: '2px 0 0', accentColor: 'var(--patina)' }} />
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                  <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 3, background: toneOf(a.value) }} />
                  {a.label}
                </span>
                <span class="sub" style={{ fontSize: 12, lineHeight: '16px' }}>
                  {a.sub}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 12, borderTop: '1px solid var(--surface0)' }}>
        {onRemove && (
          <button type="button" class="b b-danger" onClick={onRemove}>
            Remove rule
          </button>
        )}
        <span style={{ flex: 1 }} />
        <button type="button" class="b b-line" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" class="b b-fill">
          Save rule
        </button>
      </div>
    </form>
  )
}
