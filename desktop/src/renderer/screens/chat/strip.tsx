import { useState } from 'preact/hooks'
import type { BackgroundCommand, Subagent, Task } from '../../../../../backend/services/chat/items.ts'
import { SubagentState, TaskState } from '../../../../../backend/services/chat/kinds.ts'
import { Chevron, Glyph } from '../../icons.tsx'
import { Ink, Shimmer } from '../../parts.tsx'
import { STATE, counted } from '../../states.ts'
import { useAges } from '../../api.ts'
import { AgentRows, type OpenAgent, ShowAll } from './agents.tsx'
import { MOST_LISTED, inState, tasksShown, workingFirst } from './model.ts'

const LOOK = { [TaskState.Todo]: STATE.idle, [TaskState.Doing]: STATE.working, [TaskState.Done]: STATE.done }

function Tasks({ tasks }: { tasks: readonly Task[] }) {
  const [isAll, setAll] = useState(false)
  return (
    <>
      <ul class="chat-tasks" aria-label="Tasks">
        {(isAll ? tasks : tasksShown(tasks)).map(x => (
          <li key={x.id} class={x.state}>
            <Ink tone={LOOK[x.state].tone} title={LOOK[x.state].name}>
              <Glyph mark={LOOK[x.state].glyph} />
            </Ink>
            <span>{x.text}</span>
          </li>
        ))}
      </ul>
      <ShowAll total={tasks.length} what="tasks" isAll={isAll} onAll={setAll} />
    </>
  )
}

function CommandRow({ x }: { x: BackgroundCommand }) {
  const lasted = useAges(ago => ago(x.startedAt))
  return (
    <li class="chat-tool" title={x.command}>
      <Ink tone={STATE.working.tone}>
        <Glyph mark={STATE.working.glyph} />
      </Ink>
      <b class="ellipsis">{x.name}</b>
      <span class="mono sub ellipsis grow">{x.command === x.name ? '' : x.command}</span>
      <span class="chat-note">{lasted}</span>
    </li>
  )
}

function Commands({ commands }: { commands: readonly BackgroundCommand[] }) {
  const [isAll, setAll] = useState(false)
  return (
    <>
      <ul class="chat-commands" aria-label="Background commands">
        {(isAll ? commands : commands.slice(0, MOST_LISTED)).map(x => (
          <CommandRow key={x.id} x={x} />
        ))}
      </ul>
      <ShowAll total={commands.length} what="commands" isAll={isAll} onAll={setAll} />
    </>
  )
}

const agentsText = (working: number, waiting: number): string => (working ? `${counted(working, 'agent')} working${waiting ? `, ${waiting} waiting` : ''}` : waiting ? `${counted(waiting, 'agent')} waiting` : '')

export function Strip({ tasks, agents, commands, isBusy, onOpen }: { tasks: readonly Task[]; agents: readonly Subagent[]; commands: readonly BackgroundCommand[]; isBusy: boolean; onOpen: OpenAgent }) {
  const [isOpen, setOpen] = useState(false)
  const done = tasks.filter(x => x.state === TaskState.Done).length
  const working = inState(agents, SubagentState.Working).length
  const waiting = inState(agents, SubagentState.Waiting).length
  if (done === tasks.length && !working && !waiting && !commands.length) return null
  const now = tasks.find(x => x.state === TaskState.Doing) ?? tasks.find(x => x.state === TaskState.Todo)
  const look = isBusy || working || commands.length ? STATE.working : waiting ? STATE.waiting : STATE.idle
  const going = [agentsText(working, waiting), commands.length ? counted(commands.length, 'command') : ''].filter(Boolean).join(' · ')
  const count = going !== '' && <span class="nowrap">{going}</span>
  return (
    <section class="chat-strip" aria-label="Tasks and agents">
      <button type="button" class="chat-tool" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Ink tone={look.tone}>
          <Glyph mark={look.glyph} />
        </Ink>
        {tasks.length > 0 ? (
          <b>
            Tasks {done} of {tasks.length}
          </b>
        ) : (
          count
        )}
        <span class="ellipsis grow">
          <Shimmer class="sub" isOn={isBusy && now?.state === TaskState.Doing}>
            {now?.text ?? (tasks.length ? '' : (commands.at(-1)?.name ?? ''))}
          </Shimmer>
        </span>
        {tasks.length > 0 && count}
        <Chevron up={!isOpen} />
      </button>
      {isOpen && (
        <div class="chat-strip-body">
          {tasks.length > 0 && <Tasks tasks={tasks} />}
          {commands.length > 0 && (
            <>
              <h3 class="sub small">Background commands</h3>
              <Commands commands={commands} />
            </>
          )}
          {(tasks.length > 0 || commands.length > 0) && agents.length > 0 && <h3 class="sub small">Agents</h3>}
          <AgentRows agents={workingFirst(agents)} onOpen={onOpen} />
        </div>
      )}
    </section>
  )
}
