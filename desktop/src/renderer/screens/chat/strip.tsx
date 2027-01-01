import { useState } from 'preact/hooks'
import type { Subagent, Task } from '../../../../../backend/services/chat/items.ts'
import { SubagentState, TaskState } from '../../../../../backend/services/chat/kinds.ts'
import { Chevron, Glyph } from '../../icons.tsx'
import { Ink, Shimmer } from '../../parts.tsx'
import { STATE, counted } from '../../states.ts'
import { AgentRows, type OpenAgent, ShowAll } from './agents.tsx'
import { inState, tasksShown, workingFirst } from './model.ts'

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

const goingText = (working: number, waiting: number): string => (working ? `${counted(working, 'agent')} working${waiting ? `, ${waiting} waiting` : ''}` : `${counted(waiting, 'agent')} waiting`)

export function Strip({ tasks, agents, isBusy, onOpen }: { tasks: readonly Task[]; agents: readonly Subagent[]; isBusy: boolean; onOpen: OpenAgent }) {
  const [isOpen, setOpen] = useState(false)
  const done = tasks.filter(x => x.state === TaskState.Done).length
  const working = inState(agents, SubagentState.Working).length
  const waiting = inState(agents, SubagentState.Waiting).length
  if (done === tasks.length && !working && !waiting) return null
  const now = tasks.find(x => x.state === TaskState.Doing) ?? tasks.find(x => x.state === TaskState.Todo)
  const look = isBusy || working ? STATE.working : waiting ? STATE.waiting : STATE.idle
  const count = working + waiting > 0 && <span class="nowrap">{goingText(working, waiting)}</span>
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
            {now?.text ?? ''}
          </Shimmer>
        </span>
        {tasks.length > 0 && count}
        <Chevron up={!isOpen} />
      </button>
      {isOpen && (
        <div class="chat-strip-body">
          {tasks.length > 0 && <Tasks tasks={tasks} />}
          {tasks.length > 0 && agents.length > 0 && <h3 class="sub small">Agents</h3>}
          <AgentRows agents={workingFirst(agents)} onOpen={onOpen} />
        </div>
      )}
    </section>
  )
}
