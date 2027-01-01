import { useRef } from 'preact/hooks'
import { fromHit, holds } from '../../../../backend/core/find.ts'
import { type Agent, Screen, go, openAgent, useLive } from '../api.ts'
import { type Got, urlOf } from '../endpoints.ts'
import { Glyph } from '../icons.tsx'
import { useSearch } from '../paging.tsx'
import { Ago, Ink, Row } from '../parts.tsx'
import { couldntRead } from '../read-names.ts'
import { SideGroup } from '../sidegroup.tsx'
import { type Look, STATE } from '../states.ts'
import { Hit } from '../ui.tsx'
import { HOW } from './past.tsx'

export type FoundChat = Got<'GET /v1/search'>['chats'][number]
type Chats = { hasFailed: boolean; chats: readonly FoundChat[]; isReading: boolean; isSearching: boolean; note: string }

const MOST_ASKED = 200

export const MOST_SHOWN = 20
const READING = 'Reading older chats. The first time can take a minute.'

export function useChats(q: string): Chats {
  const typed = q.trim()
  const wanted = typed.slice(0, MOST_ASKED).trim()
  const { asked, data, error } = useSearch<Got<'GET /v1/search'>>(wanted, q => (q ? urlOf('GET /v1/search', { q }) : null))
  const last = useRef<Got<'GET /v1/search'> | null>(null)
  if (data) last.current = data
  const held = typed && !error ? last.current : null
  const isFound = data !== null && asked === wanted
  const note = error ? couldntRead('your chats', error) : held?.isReading ? READING : isFound ? `No other chat says “${typed}”.` : 'Searching chats…'
  const chats = (held?.chats ?? []).filter(c => isFound || holds(typed, [c.title, c.said]))
  return { chats, isReading: held?.isReading ?? false, isSearching: !isFound && !error && !held?.isReading, hasFailed: error !== null, note }
}

export const openChat = (id: string, agent: Agent | undefined): void => void (agent ? openAgent(agent) : go({ screen: Screen.Session, agentId: id, isPast: true }))

export function useChatAgent(): (c: FoundChat) => { agent: Agent | undefined; look: Look } {
  const { snapshot } = useLive()
  return c => {
    const agent = snapshot?.agents.find(x => x.id === c.id)
    if (agent) return { agent, look: agent.isStopped ? STATE.stopped : STATE[agent.lane ?? agent.state] }
    return { agent, look: c.how ? HOW[c.how] : STATE.ended }
  }
}

export function ChatGroup({ q, shown, selected }: { q: string; shown: ReadonlySet<string>; selected?: string }) {
  const { chats, isReading, isSearching, note } = useChats(q)
  const agentOf = useChatAgent()
  const rows = chats.filter(c => !shown.has(c.id)).slice(0, MOST_SHOWN)
  const typed = q.trim()
  if (!typed) return null
  return (
    <SideGroup id="chats" name="Said in chats" rows={rows} foot={isReading && rows.length > 0 && <p class="sub small">{note}</p>} selected={selected} isSearching isTail first={rows.length} isReading={isSearching} empty={note}>
      {c => {
        const { agent, look } = agentOf(c)
        return (
          <Row key={c.id} class="agent-row" isOn={c.id === selected} data-chat={c.id} onClick={() => openChat(c.id, agent)}>
            <span class="agent-top">
              <Ink title={look.name} tone={look.tone}>
                <Glyph mark={look.glyph} />
              </Ink>
              <b class="ellipsis grow">{c.title}</b>
              <span class="age"><Ago at={c.at} /></span>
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
