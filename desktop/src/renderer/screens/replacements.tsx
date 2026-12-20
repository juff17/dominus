import { useState } from 'preact/hooks'
import { ICON, Icon } from '../ui.tsx'

const split = (rule: string): [string, string] => {
  const at = rule.indexOf('=')
  return [rule.slice(0, at).trim(), rule.slice(at + 1).trim()]
}
const clean = (text: string): string => text.trim().replace(/\s+/g, ' ')

export function ReplacementList({ label, value, change }: { label: string; value: string[]; change: (v: unknown) => Promise<boolean> }) {
  const [heard, setHeard] = useState('')
  const [meant, setMeant] = useState('')
  const isBad = [heard, meant].some(t => /[=,]/.test(t))
  const isReady = !isBad && clean(heard) !== '' && clean(meant) !== ''
  const add = async () => {
    if (!isReady) return
    const same = clean(heard).toLowerCase()
    const kept = value.filter(r => split(r)[0].toLowerCase() !== same)
    if (!(await change([...kept, `${clean(heard)}=${clean(meant)}`]))) return
    setHeard('')
    setMeant('')
  }
  return (
    <form
      class="replacements"
      onSubmit={e => {
        e.preventDefault()
        void add()
      }}
    >
      <table aria-label={label}>
        <thead>
          <tr>
            <th scope="col">When it hears</th>
            <th scope="col">Write</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {value.map(rule => {
            const [from, to] = split(rule)
            return (
              <tr key={rule}>
                <td>{from}</td>
                <td>{to}</td>
                <td>
                  <button type="button" class="icon-btn" aria-label={`Remove ${from}`} onClick={() => void change(value.filter(r => r !== rule))}>
                    <Icon d={ICON.close} size={12} width={2.2} />
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div class="replacements-add">
        <input class="field" aria-label="When it hears" placeholder="When it hears" maxLength={60} value={heard} onInput={e => setHeard((e.target as HTMLInputElement).value)} />
        <input class="field" aria-label="Write" placeholder="Write" maxLength={60} value={meant} onInput={e => setMeant((e.target as HTMLInputElement).value)} />
        <button type="submit" class="b b-line" disabled={!isReady}>
          Add
        </button>
      </div>
      {isBad && (
        <span role="alert" style={{ color: 'var(--danger)', fontSize: 'var(--text-sm)' }}>
          Words can’t have = or a comma in them.
        </span>
      )}
    </form>
  )
}
