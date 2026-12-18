import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { call, messageOf } from '../api.ts'
import { ICON, Icon, autoFocus } from '../ui.tsx'
import { type ForgeApp, Picks, type Row, type Topic, type View, isListed, matches } from './automation-model.ts'

const ReplyStatus = { Found: 'found', Missing: 'missing', Unchecked: 'unchecked', Off: 'off', Invalid: 'invalid' } as const
type ReplyStatus = (typeof ReplyStatus)[keyof typeof ReplyStatus]
type Reply = { status: ReplyStatus; name?: string; bot?: string; message: string }
type Props = { v: View; app: ForgeApp; o: Topic; rows: readonly Row[]; busy: boolean; add: (which: string) => void }

export function AddRow(p: Props) {
  const [isOpen, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!isOpen) return
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      toggle.current?.focus()
    }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', key)
    }
  }, [isOpen])
  return (
    <span ref={box} class="auto-add">
      <button ref={toggle} type="button" class="b b-line" aria-haspopup="dialog" aria-expanded={isOpen} disabled={p.busy} onClick={() => setOpen(x => !x)}>
        <Icon d={ICON.plus} size={11} width={2.4} />
        {p.o.pick === Picks.People ? 'Add a person' : 'Add a repo'}
      </button>
      {isOpen && (
        <AddMenu
          {...p}
          add={which => {
            setOpen(false)
            p.add(which)
          }}
        />
      )}
    </span>
  )
}

function AddMenu({ v, app, o, rows, add }: Props) {
  const [typed, setTyped] = useState('')
  const [said, setSaid] = useState<Pick<Reply, 'message' | 'bot'> | null>(null)
  const [isAsking, setAsking] = useState(false)
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
    },
    [],
  )
  const isPeople = o.pick === Picks.People
  const found = matches(v, app, o, rows, typed)
  const take = (which: string) => {
    if (isListed(rows, which)) setSaid({ message: `${which.replace(/^@/, '')} is already in the list.` })
    else add(which)
  }
  const check = async (name: string) => {
    if (!name.trim() || isAsking) return
    const exact = found.find(x => x.name.toLowerCase() === name.trim().replace(/^@/, '').toLowerCase())
    if (exact) return take(exact.which)
    if (!isPeople) return found.length === 1 ? take(found[0].which) : setSaid({ message: found.length ? 'More than one repo matches. Pick one.' : `No repo named ${name.trim()} in your PRs or clones.` })
    setAsking(true)
    setSaid(null)
    const reply = await call<Reply>('POST', '/v1/automations/people', { app, name })
    if (!alive.current) return
    setAsking(false)
    if (reply.status !== 200) setSaid({ message: messageOf(reply).message })
    else if (reply.body.status === ReplyStatus.Found && reply.body.name) take(`@${reply.body.name}`)
    else setSaid(reply.body)
  }
  return (
    <div class="menu auto-menu" role="dialog" aria-label={isPeople ? 'Add a person' : 'Add a repo'}>
      <form
        onSubmit={e => {
          e.preventDefault()
          void check(typed)
        }}
      >
        <input
          ref={autoFocus}
          class="menu-find"
          aria-label={isPeople ? 'Search people' : 'Search repos'}
          placeholder={isPeople ? 'Search, or type a username' : 'Search your repos'}
          value={typed}
          spellcheck={false}
          onInput={e => {
            setTyped((e.target as HTMLInputElement).value)
            setSaid(null)
          }}
        />
      </form>
      {found.map(x => (
        <button type="button" key={x.which} class="menu-opt" onClick={() => take(x.which)}>
          <span class="grow ellipsis">{x.name}</span>
          {x.note && <span class="sub">{x.note}</span>}
        </button>
      ))}
      {!said && (isAsking || !found.length) && <span class="sub auto-said">{isAsking ? 'Checking…' : !isPeople ? 'No repo by that name' : typed.trim() ? 'Not on your PRs yet. Press Enter to check the name.' : 'Type a username and press Enter'}</span>}
      {said && (
        <span role="status" class="auto-said warn">
          {said.message}
          {said.bot && (
            <button type="button" class="b b-line" onClick={() => void check(said.bot ?? '')}>
              Use {said.bot}
            </button>
          )}
        </span>
      )}
    </div>
  )
}
