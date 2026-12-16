import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { call, messageOf } from '../api.ts'
import { autoFocus } from '../ui.tsx'
import { type Choice, type ForgeApp, type Person, suggestions } from './automation-model.ts'

type Answer = { status: 'found' | 'missing' | 'unchecked' | 'off' | 'invalid'; name?: string; bot?: string; message: string }
type Props = { label: string; text: string; value: string; app: ForgeApp; choices: Choice[]; isTaken: (which: string) => boolean; people: readonly Person[]; disabled: boolean; isNew?: boolean; pick: (which: string) => void }

export function WhoPick({ label, text, value, app, choices, isTaken, people, disabled, isNew = false, pick }: Props) {
  const [isOpen, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (!isOpen) return
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      box.current?.querySelector('button')?.focus()
    }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', key)
    }
  }, [isOpen])
  const choose = (which: string) => {
    setOpen(false)
    if (which !== value) pick(which)
  }
  return (
    <span ref={box} class="who">
      <button type="button" class={`field who-btn ${isNew ? '' : 'ghost'}`} aria-label={label} aria-haspopup="dialog" aria-expanded={isOpen} disabled={disabled} onClick={() => setOpen(x => !x)}>
        <span class="ellipsis">{text}</span>
      </button>
      {isOpen && <WhoMenu value={value} app={app} choices={choices} isTaken={isTaken} people={people} choose={choose} />}
    </span>
  )
}

function WhoMenu({ value, app, choices, isTaken, people, choose }: Pick<Props, 'value' | 'app' | 'choices' | 'isTaken' | 'people'> & { choose: (which: string) => void }) {
  const [typed, setTyped] = useState('')
  const [said, setSaid] = useState<Pick<Answer, 'message' | 'bot'> | null>(null)
  const [isAsking, setAsking] = useState(false)
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
    },
    [],
  )
  const take = (name: string) => {
    const which = `@${name}`
    if (isTaken(which)) setSaid({ message: `There's already a rule for ${name}.` })
    else choose(which)
  }
  const find = async (name: string) => {
    if (!name.trim() || isAsking) return
    setAsking(true)
    setSaid(null)
    const reply = await call<Answer>('POST', '/v1/automations/people', { app, name })
    if (!alive.current) return
    setAsking(false)
    if (reply.status !== 200) setSaid({ message: messageOf(reply).message })
    else if (reply.body.status === 'found' && reply.body.name) take(reply.body.name)
    else setSaid(reply.body)
  }
  return (
    <div class="who-menu" role="dialog" aria-label="Pick someone">
      {choices
        .filter(c => c.value === value || !isTaken(c.value))
        .map(c => (
          <button type="button" key={c.value} class="who-opt" aria-pressed={c.value === value} onClick={() => choose(c.value)}>
            {c.label}
          </button>
        ))}
      <form
        class="who-add"
        onSubmit={e => {
          e.preventDefault()
          void find(typed)
        }}
      >
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            ref={autoFocus}
            class="mono"
            aria-label="Add someone"
            placeholder="Add someone by username"
            value={typed}
            spellcheck={false}
            onInput={e => {
              setTyped((e.target as HTMLInputElement).value)
              setSaid(null)
            }}
          />
          <button type="submit" class="b b-line" disabled={!typed.trim() || isAsking}>
            {isAsking ? 'Checking…' : 'Add'}
          </button>
        </div>
        {suggestions(people, typed, choices).map(p => (
          <button type="button" key={p.name} class="who-opt" onClick={() => take(p.name)}>
            {p.name} <span class="sub">{p.isBot ? 'Bot' : 'Known'}</span>
          </button>
        ))}
        {said && (
          <span role="status" class="who-said">
            {said.message}
            {said.bot && (
              <button type="button" class="b b-line" onClick={() => void find(said.bot ?? '')}>
                Use {said.bot}
              </button>
            )}
          </span>
        )}
      </form>
    </div>
  )
}
