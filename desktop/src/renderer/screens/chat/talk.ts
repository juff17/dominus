import { useRef, useState } from 'preact/hooks'
import { type Agent, messageOf, say, useLive, useReadAgain } from '../../api.ts'
import { changes, useRetry, useSync, useWhileShown } from '../../effects.ts'
import { send, urlOf } from '../../endpoints.ts'
import { onceSeen } from '../../sight.ts'
import type { Pasted } from '../../ui.tsx'
import type { SwitchMode } from './model.ts'
import type { Typer } from '../terminal.tsx'
import { NO_TALK, type Sending, type Talk, type Unsent, isArrived, merged, withOlder, withoutFar } from './model.ts'

const POLL_MS = 1000
const CALM_MS = 5000
const SHOWN_MS = 5000

const drafts = new Map<string, string>()
const draftChanges = changes()
export function useDraft(agentId: string): [string, (text: string) => void] {
  draftChanges.useChanges()
  return [drafts.get(agentId) ?? '', text => setDraft(agentId, text)]
}
export const addToDraft = (agentId: string, text: string, isFirst = false): void => {
  const was = drafts.get(agentId)
  setDraft(agentId, (isFirst ? [text, was] : [was, text]).filter(Boolean).join('\n'))
}
function setDraft(agentId: string, text: string): void {
  if (text) drafts.set(agentId, text)
  else drafts.delete(agentId)
  draftChanges.tell()
}

export const chatTyper =
  (agentId: string): Typer =>
  async (text, { isSent = true } = {}) => {
    if (!isSent) {
      addToDraft(agentId, text)
      return
    }
    const r = messageOf(await send('POST /v1/agents/{agentId}/chat', { agentId }, { text }))
    if (!r.isOk) throw new Error(r.message)
  }

export const Said = { Sent: 'sent', Typed: 'typed', Refused: 'refused' } as const
export type Said = (typeof Said)[keyof typeof Said]

type Paging = { isLoading: boolean; hasFailed: boolean }

export type Talking = {
  talk: Talk
  sending: readonly Sending[]
  why: string
  isRead: boolean
  notSent: string
  menu: string
  paging: Paging
  older: (holdPlace: () => boolean) => Promise<void>
  forget: (from: number, holdPlace: () => boolean) => void
  say: (text: string, images: readonly Pasted[], denies?: string) => Promise<Said>
  stop: () => Promise<Unsent | null>
  setMode: (mode: SwitchMode) => Promise<void>
}

export function useTalk(a: Agent, isShown: boolean, subagent?: string): Talking {
  const whose = { agentId: a.id, ...(subagent ? { subagent } : {}) }
  const [talk, setTalk] = useState<Talk>(NO_TALK)
  const [sending, setSending] = useState<readonly Sending[]>([])
  const [why, setWhy] = useState('')
  const [isRead, setRead] = useState(false)
  const [notSent, setNotSent] = useState('')
  const [menu, setMenu] = useState('')
  const [paging, setPaging] = useState<Paging>({ isLoading: false, hasFailed: false })
  const { isUp } = useLive()
  const live = useRef(talk)
  const busy = useRef(false)
  const isOutdated = useRef(false)
  const pace = useRef(POLL_MS)
  const lastId = useRef(0)
  const keep = useWhileShown((next: Talk) => {
    live.current = next
    setTalk(next)
    setSending(list => (list.some(s => isArrived(s, next)) ? list.filter(s => !isArrived(s, next)) : list))
  })
  const heard = useWhileShown((problem: string) => {
    setWhy(problem)
    setRead(true)
  })
  const read = async (): Promise<void> => {
    if (busy.current) return
    busy.current = true
    isOutdated.current = false
    try {
      const { version } = live.current
      const r = await send('GET /v1/agents/{agentId}/chat', { ...whose, ...(version ? { since: version } : {}) })
      if (r.status === 200) {
        pace.current = r.body.isWatched ? CALM_MS : POLL_MS
        if (r.body.version !== version) keep(merged(live.current, r.body))
        heard(r.body.problem)
      } else {
        pace.current = POLL_MS
        if (r.status !== 404 || subagent) heard(messageOf(r).message)
      }
    } finally {
      busy.current = false
    }
    if (isOutdated.current) await read()
  }
  useReadAgain(isShown ? urlOf('GET /v1/agents/{agentId}/chat', { agentId: a.id }) : null, () => {
    isOutdated.current = true
    void read()
  })
  useSync(() => {
    if (!isShown || !isUp) return null
    let timer: ReturnType<typeof setTimeout> | undefined
    let isOver = false
    const next = async () => {
      if (isOver) return
      await read()
      if (!isOver) timer = setTimeout(() => onceSeen(again), pace.current)
    }
    const again = () => void next()
    again()
    return () => {
      isOver = true
      clearTimeout(timer)
    }
  }, [a.id, isShown, isUp, a.state, a.cmd])

  const paged = useWhileShown(setPaging)
  useRetry(isUp, paging.hasFailed, () => setPaging({ isLoading: false, hasFailed: false }))
  const drop = useWhileShown((id: number) => setSending(list => list.filter(s => s.id !== id)))
  const takeBack = useWhileShown(() => setSending([]))
  const settle = useWhileShown(
    (problem: string, opened: string) => {
      setNotSent(problem)
      setMenu(opened)
    },
    problem => problem && say({ isOk: false, message: `Your message to ${a.title} wasn’t sent. ${problem}` }),
  )
  return {
    talk,
    sending,
    why,
    isRead,
    notSent,
    menu,
    paging,
    older: async holdPlace => {
      if (paging.isLoading) return
      paged({ isLoading: true, hasFailed: false })
      const firstOf = (t: Talk) => t.items[0]?.n ?? 0
      const before = firstOf(live.current)
      const r = await send('GET /v1/agents/{agentId}/chat', { ...whose, before })
      if (r.status === 200) {
        heard(r.body.problem)
        if (firstOf(live.current) === before && holdPlace()) keep(withOlder(live.current, r.body))
      } else say({ isOk: false, message: `Couldn’t read the older messages: ${messageOf(r).message}` })
      paged({ isLoading: false, hasFailed: r.status !== 200 })
    },
    forget: (from, holdPlace) => {
      if (holdPlace()) keep(withoutFar(live.current, from))
    },
    say: async (text, images, denies) => {
      const one: Sending = { id: ++lastId.current, text, images: images.length, after: live.current.items.at(-1)?.n ?? -1 }
      setSending(list => [...list, one])
      settle('', '')
      const r = await send('POST /v1/agents/{agentId}/chat', { agentId: a.id }, { text, images: images.map(({ n, path }) => ({ n, path })), ...(denies ? { denies } : {}) })
      const { isOk, message } = messageOf(r)
      settle(isOk ? '' : message, isOk && r.body.isMenu ? text.split(/\s/)[0] : '')
      if (!isOk) {
        drop(one.id)
        return r.status === 200 && r.body.isTyped ? Said.Typed : Said.Refused
      }
      await read()
      setTimeout(() => drop(one.id), SHOWN_MS)
      return Said.Sent
    },
    stop: async () => {
      const r = await send('POST /v1/agents/{agentId}/chat/stop', { agentId: a.id })
      const how = messageOf(r)
      if (!how.isOk) say(how)
      const unsent = r.status === 200 ? r.body.unsent : null
      if (unsent) takeBack()
      await read()
      return unsent
    },
    setMode: async mode => {
      const how = messageOf(await send('POST /v1/agents/{agentId}/chat/mode', { agentId: a.id }, { mode }))
      if (!how.isOk) say(how)
      await read()
    },
  }
}
