import { useState } from 'preact/hooks'
import type { Subagent } from '../../../../../backend/services/chat/items.ts'
import { SubagentState, isUnfinished } from '../../../../../backend/services/chat/kinds.ts'
import { useAges } from '../../api.ts'
import { Glyph, ICON, Icon } from '../../icons.tsx'
import { Ink, Shimmer } from '../../parts.tsx'
import { STATE } from '../../states.ts'
import { MOST_LISTED } from './model.ts'

export type OpenAgent = (x: Subagent) => void

export const useLasted = (x: Subagent): string => useAges(ago => (isUnfinished(x.state) ? ago(x.startedAt) : x.endedAt ? ago(x.startedAt, x.endedAt) : ''))

function AgentRow({ x, onOpen }: { x: Subagent; onOpen: OpenAgent }) {
  const look = STATE[x.state]
  const lasted = useLasted(x)
  return (
    <button type="button" class="chat-tool" title={`${look.name}. Open what it said and did`} onClick={() => onOpen(x)}>
      <Ink tone={look.tone}>
        <Glyph mark={look.glyph} />
      </Ink>
      <b class="ellipsis">{x.name || x.type}</b>
      <span class="ellipsis grow">
        <Shimmer class="mono sub" isOn={x.state === SubagentState.Working}>
          {x.doing}
        </Shimmer>
      </span>
      <span class="chat-note">{lasted}</span>
      <Icon d={ICON.right} size={12} width={2} />
    </button>
  )
}

export function AgentRows({ agents, onOpen }: { agents: readonly Subagent[]; onOpen: OpenAgent }) {
  const [isAll, setAll] = useState(false)
  return (
    <>
      {(isAll ? agents : agents.slice(0, MOST_LISTED)).map(x => (
        <AgentRow key={x.id} x={x} onOpen={onOpen} />
      ))}
      <ShowAll total={agents.length} what="agents" isAll={isAll} onAll={setAll} />
    </>
  )
}

export function ShowAll({ total, what, isAll, onAll }: { total: number; what: string; isAll: boolean; onAll: (isAll: boolean) => void }) {
  if (total <= MOST_LISTED) return null
  return (
    <button type="button" class="link more-btn chat-all" aria-expanded={isAll} onClick={() => onAll(!isAll)}>
      {isAll ? 'Show fewer' : `Show all ${total} ${what}`}
    </button>
  )
}
