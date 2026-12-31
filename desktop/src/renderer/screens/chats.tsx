import { useRef } from 'preact/hooks'
import { fromHit } from '../../../../backend/core/find.ts'
import { Screen, ago, go, useLive } from '../api.ts'
import { type Got, useGot } from '../endpoints.ts'
import { Glyph } from '../icons.tsx'
import { useDebounced } from '../paging.tsx'
import { Ink, Row } from '../parts.tsx'
import { SideGroup } from '../sidegroup.tsx'
import { type Look, STATE } from '../states.ts'
import { Hit } from '../ui.tsx'
import { HOW } from './past.tsx'

export type FoundChat = Got<'GET /v1/search'>['chats'][number]
type Chats = { q: string; chats: readonly FoundChat[]; isReading: boolean; isLoading: boolean }

const MOST_ASKED = 200

export const READING = 'Reading older chats. The first time can take a minute.'

export function useChats(q: string): Chats {
  const typed = q.trim()
  const wanted = typed.slice(0, MOST_ASKED).trim()
  const asked = useDebounced(wanted)
  const { data, isLoading } = useGot('GET /v1/search', { q: asked })
  const last = useRef<Got<'GET /v1/search'> | null>(null)
  if (data) last.current = data
  const held = typed ? last.current : null
  return { q: typed, chats: held?.chats ?? [], isReading: held?.isReading ?? false, isLoading: isLoading || asked !== wanted }
}

export function useChatLook(): (c: FoundChat) => Look {
  const { snapshot } = useLive()
  return c => {
    if (c.how) return HOW[c.how]
    const a = snapshot?.agents.find(x => x.id === c.id)
    if (!a) return STATE.ended
    return a.isStopped ? STATE.stopped : STATE[a.lane ?? a.state]
  }
}

export function ChatGroup({ q, shown, selected }: { q: string; shown: ReadonlySet<string>; selected?: string }) {
  const { chats, isReading, isLoading } = useChats(q)
  const lookOf = useChatLook()
  const rows = chats.filter(c => !shown.has(c.id))
  const typed = q.trim()
  if (!typed) return null
  return (
    <SideGroup id="chats" name="Said in chats" rows={rows} foot={isReading && <p class="sub small">{READING}</p>} selected={selected} isSearching isTail first={rows.length} empty={isLoading ? 'Searching chats…' : `No other chat says “${typed}”.`}>
      {c => {
        const look = lookOf(c)
        return (
          <Row key={c.id} class="agent-row" isOn={c.id === selected} data-chat={c.id} onClick={() => void go({ screen: Screen.Session, agentId: c.id })}>
            <span class="agent-top">
              <Ink title={look.name} tone={look.tone}>
                <Glyph mark={look.glyph} />
              </Ink>
              <b class="ellipsis grow">{c.title}</b>
              <span class="age">{ago(c.at)}</span>
            </span>
            <span class="ellipsis sub agent-doing" title={c.said}>
              <Hit text={fromHit(c.said, typed)} q={typed} />
            </span>
          </Row>
        )
      }}
    </SideGroup>
  )
}
