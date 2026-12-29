import { useRef, useState } from 'preact/hooks'
import { popAgent, popClicks } from '../windows.ts'
import { LANES, useAgentList, useStop } from '../agentlist.ts'
import { type Agent, State, ago, openAgent, useLive, useSetting } from '../api.ts'
import { IconButton } from '../button.tsx'
import { groupMax } from '../fold.ts'
import { Glyph, ICON } from '../icons.tsx'
import { Badge, Ink, Pill } from '../parts.tsx'
import { SideGroup } from '../sidegroup.tsx'
import { STATE } from '../states.ts'
import { canStop, stopIcon, stopWord } from '../stopagent.ts'
import { Search, useClickAway, useEscape } from '../ui.tsx'
import { AgentName, ageOf, nameOf } from './board.tsx'
import { MonitorGroup } from './monitorgroup.tsx'
import { PastGroup, usePast } from './past.tsx'

const MOST_NEEDS = 5
const laneOf = (a: Agent): State => a.lane ?? a.state

function AgentRow({ a, isHere, stop, opened }: { a: Agent; isHere: boolean; stop: (a: Agent) => Promise<void>; opened?: () => void }) {
  const open = () => {
    opened?.()
    void openAgent(a)
  }
  const lane = laneOf(a)
  const look = a.isStopped ? STATE.stopped : STATE[lane]
  const hasWhere = lane === State.Needs || lane === State.Working
  return (
    <div class={`x-row ${canStop(a) ? 'has-x' : ''}`}>
      <button type="button" class={`link side-row agent-row ${isHere ? 'sel' : ''}`} data-agent={a.id} data-lane={lane} aria-current={isHere ? 'page' : undefined} {...popClicks(() => popAgent(a), open)}>
        <span class="agent-top">
          <Ink color={look.color}>
            <Glyph mark={look.glyph} />
          </Ink>
          <b class="ellipsis grow">
            <AgentName a={hasWhere ? a : { title: a.title }} />
          </b>
          <span class="age">{ago(ageOf(a))}</span>
        </span>
        {lane === State.Needs && <span class="agent-doing">{a.cmd || a.prompt.split('\n')[0]}</span>}
      </button>
      {canStop(a) && <IconButton icon={stopIcon(a)} isSmall isStop class="row-x" label={`${stopWord(a).split(' ')[0]} ${nameOf(a)}`} title={stopWord(a)} onClick={() => void stop(a)} />}
    </div>
  )
}

export function Queue() {
  const { snapshot } = useLive()
  const { agents, matching, here, q, ql, setQ } = useAgentList()
  const stop = useStop()
  const max = groupMax(useSetting('hub.limitGroups'), useSetting('hub.groupMax'))
  const past = usePast(q)
  const [isFinding, setFinding] = useState(q !== '')
  const live = new Set(snapshot?.agents.map(a => a.id))
  const find = () => {
    if (isFinding) setQ('')
    setFinding(!isFinding)
  }
  return (
    <aside class="queue" aria-label="Agents">
      <header>
        <h2 class="grow">Agents</h2>
        <IconButton icon={ICON.filter} isSmall label="Find agents" aria-expanded={isFinding} onClick={find} />
      </header>
      {isFinding && <Search label="Find an agent" value={q} onInput={setQ} isFocused />}
      {LANES.map(lane => {
        const rows = matching.filter(a => laneOf(a) === lane)
        if (!rows.length) return null
        return (
          <SideGroup key={lane} id={lane} name={STATE[lane].name} look={STATE[lane]} rows={rows} selected={here} isSearching={Boolean(ql)} first={lane === State.Needs ? Math.min(max, MOST_NEEDS) : max}>
            {a => <AgentRow key={a.id} a={a} isHere={a.id === here} stop={stop} />}
          </SideGroup>
        )
      })}
      {snapshot && !agents.length && <p class="sub small">No agents running.</p>}
      <MonitorGroup ql={ql} max={max} />
      <PastGroup past={past} live={live} selected={here} />
    </aside>
  )
}

export function QueueRail() {
  const { agents, here } = useAgentList()
  const stop = useStop()
  const [open, setOpen] = useState<State | null>(null)
  const me = useRef<HTMLDivElement>(null)
  const close = () => setOpen(null)
  useClickAway(me, open !== null, close)
  useEscape(close)
  const rowsOf = (lane: State) => agents.filter(a => laneOf(a) === lane)
  const rows = open ? rowsOf(open) : []
  if (open && !rows.length) close()
  return (
    <div ref={me} class="queue-rail">
      {LANES.map(lane => {
        const n = rowsOf(lane).length
        const { glyph, name, tone } = STATE[lane]
        if (!n) return null
        return (
          <button type="button" key={lane} class="queue-btn in-tone" data-tone={tone} aria-label={`${name}: ${n}`} title={`${name}: ${n}`} aria-haspopup="dialog" aria-expanded={open === lane} onClick={() => setOpen(open === lane ? null : lane)}>
            <Glyph mark={glyph} />
            <span>{n}</span>
          </button>
        )
      })}
      {open && rows.length > 0 && (
        <section class="menu queue-fly" aria-label={`Agents: ${STATE[open].name}`}>
          <h2>
            <Badge look={STATE[open]} isSmall />
            <span class="grow" />
            <Pill>{rows.length}</Pill>
          </h2>
          <div class="queue-fly-list">
            {rows.map(a => (
              <AgentRow key={a.id} a={a} isHere={a.id === here} stop={stop} opened={close} />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
