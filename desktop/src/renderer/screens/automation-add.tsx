import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { messageOf } from '../api.ts'
import { send } from '../endpoints.ts'
import { Tone } from '../states.ts'
import { ICON } from '../icons.tsx'
import { Empty, Search } from '../ui.tsx'
import { type ForgeApp, Picks, type Row, type Topic, type View, isListed, matches } from './automation-model.ts'
import { Button } from '../button.tsx'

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
      <Button icon={ICON.plus} ref={toggle} aria-haspopup="dialog" aria-expanded={isOpen} disabled={p.busy} onClick={() => setOpen(x => !x)}>
        {p.o.pick === Picks.People ? 'Add a person' : 'Add a repo'}
      </Button>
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
  const [said, setSaid] = useState<(Pick<Reply, 'message' | 'bot'> & { isBad?: boolean }) | null>(null)
  const [isAsking, setAsking] = useState(false)
  const alive = useRef(true)
  const latest = useRef(typed)
  latest.current = typed
  const form = useRef<HTMLFormElement>(null)
  useLayoutEffect(() => form.current?.querySelector('input')?.focus(), [])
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
    const reply = await send('POST /v1/automations/people', {}, { app, name })
    if (!alive.current) return
    setAsking(false)
    if (latest.current !== typed) return
    if (reply.status !== 200) setSaid({ message: messageOf(reply).message, isBad: true })
    else if (reply.body.status === ReplyStatus.Found && reply.body.name) take(`@${reply.body.name}`)
    else setSaid(reply.body)
  }
  return (
    <div class="menu auto-menu" role="dialog" aria-label={isPeople ? 'Add a person' : 'Add a repo'}>
      <form
        ref={form}
        spellcheck={false}
        onSubmit={e => {
          e.preventDefault()
          void check(typed)
        }}
      >
        <Search
          label={isPeople ? 'Filter people' : 'Filter repos'}
          placeholder={isPeople ? 'Filter, or type a username' : undefined}
          value={typed}
          onInput={text => {
            setTyped(text)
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
      {!said && (isAsking || !found.length) && <Empty isSmall>{isAsking ? 'Checking…' : !isPeople ? (typed.trim() ? `No repo matches “${typed.trim()}”.` : 'No repos to add.') : typed.trim() ? 'Not on your PRs yet. Press Enter to check the name.' : 'Type a username and press Enter.'}</Empty>}
      {said && (
        <span role="status" class="auto-said" data-tone={said.isBad ? Tone.Danger : undefined}>
          {said.message}
          {said.bot && (
            <Button onClick={() => void check(said.bot ?? '')}>
              Use {said.bot}
            </Button>
          )}
        </span>
      )}
    </div>
  )
}
