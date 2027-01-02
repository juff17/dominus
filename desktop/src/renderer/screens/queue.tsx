import type { ComponentChildren } from 'preact'
import { memo } from 'preact/compat'
import { useRef, useState } from 'preact/hooks'
import { popAgent, popClicks } from '../windows.ts'
import { LANES, useAgentList, useStop } from '../agentlist.ts'
import { type Agent, State, openAgent, useLive, useSetting } from '../api.ts'
import { IconButton } from '../button.tsx'
import { useSteady } from '../effects.ts'
import { countOf, groupMax } from '../fold.ts'
import { Glyph, ICON } from '../icons.tsx'
import { Ago, Badge, Ink, Pill, Row, StateWords } from '../parts.tsx'
import { SideGroup } from '../sidegroup.tsx'
import { type Look, MONITORS, STATE } from '../states.ts'
import { canStop, stopIcon, stopWord } from '../stopagent.ts'
import { Search, useClickAway, useEscape } from '../ui.tsx'
import { AgentName, ageOf, nameOf } from './board.tsx'
import { ChatGroup } from './chats.tsx'
import { MonitorGroup, MonitorRow, useMonitorRows } from './monitorgroup.tsx'
import { PastGroup, pastFound, usePast } from './past.tsx'

const MOST_NEEDS = 5
const laneOf = (a: Agent): State => a.lane ?? a.state

const AgentRow = memo(({ a, isHere, stop, opened }: { a: Agent; isHere: boolean; stop: (a: Agent) => Promise<void>; opened?: () => void }) => {
  const open = () => {
    opened?.()
    void openAgent(a)
  }
  const lane = laneOf(a)
  const look = a.isStopped ? STATE.stopped : STATE[lane]
  const hasWhere = lane === State.Needs || lane === State.Working
  return (
    <div class={`x-row ${canStop(a) ? 'has-x' : ''}`}>
      <Row class="agent-row" isOn={isHere} data-agent={a.id} data-lane={lane} {...popClicks(() => popAgent(a), open)}>
        <span class="agent-top">
          <Ink tone={look.tone}>
            <Glyph mark={look.glyph} />
          </Ink>
          <b class="ellipsis grow">
            <AgentName a={hasWhere ? a : { title: a.title }} />
          </b>
          <span class="age"><Ago at={ageOf(a)} /></span>
        </span>
        {lane === State.Needs && <span class="agent-doing">{a.cmd || a.prompt.split('\n')[0]}</span>}
      </Row>
      {canStop(a) && <IconButton icon={stopIcon(a)} isSmall isStop class="row-x" label={`${stopWord(a).split(' ')[0]} ${nameOf(a)}`} title={stopWord(a)} onClick={() => void stop(a)} />}
    </div>
  )
})

export function Queue() {
  const { snapshot } = useLive()
  const { agents, matching, here, q, ql, setQ } = useAgentList()
  const stop = useStop()
  const max = groupMax(useSetting('hub.limitGroups'), useSetting('hub.groupMax'))
  const past = usePast(q)
  const [isFinding, setFinding] = useState(q !== '')
  const live = new Set(snapshot?.agents.map(a => a.id))
  const shown = new Set([...matching.map(a => a.id), ...pastFound(past, live).map(p => p.id)])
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
      <ChatGroup q={q} shown={shown} selected={here} />
    </aside>
  )
}

type RailId = State | 'monitors'
type RailGroup = { id: RailId; look: Look; n: number; list: () => ComponentChildren }

export function QueueRail() {
  const { agents, here } = useAgentList()
  const stop = useStop()
  const { live: monitors, here: monitorHere } = useMonitorRows()
  const [open, setOpen] = useState<RailId | null>(null)
  const me = useRef<HTMLDivElement>(null)
  const close = useSteady(() => setOpen(null))
  useClickAway(me, open !== null, close)
  useEscape(close)
  const groups: RailGroup[] = [
    ...LANES.map(lane => {
      const rows = agents.filter(a => laneOf(a) === lane)
      return { id: lane, look: STATE[lane], n: rows.length, list: () => rows.map(a => <AgentRow key={a.id} a={a} isHere={a.id === here} stop={stop} opened={close} />) }
    }),
    { id: 'monitors', look: MONITORS, n: monitors.length, list: () => monitors.map(({ id, m, owner }) => <MonitorRow key={id} m={m} owner={owner} isHere={m.key === monitorHere} opened={close} />) },
  ]
  const shown = groups.find(g => g.id === open && g.n > 0)
  if (open && !shown) close()
  return (
    <div ref={me} class="queue-rail">
      {groups.map(({ id, look: { glyph, name, tone }, n }) => {
        if (!n) return null
        return (
          <button type="button" key={id} class="queue-btn in-tone" data-tone={tone} aria-label={`${name}: ${n}`} title={`${name}: ${n}`} aria-haspopup="dialog" aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>
            <Glyph mark={glyph} />
            <StateWords mark={glyph}>{countOf(n)}</StateWords>
          </button>
        )
      })}
      {shown && (
        <section class="menu queue-fly" aria-label={`Agents: ${shown.look.name}`}>
          <h2>
            <Badge look={shown.look} isSmall />
            <span class="grow" />
            <Pill>{shown.n}</Pill>
          </h2>
          <div class="queue-fly-list">{shown.list()}</div>
        </section>
      )}
    </div>
  )
}
