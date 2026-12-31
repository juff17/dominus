import { type JsonRecord, rec, records, str } from '../../core/json.ts'
import type { Task } from './items.ts'
import { TaskState } from './kinds.ts'

const STATES: Record<string, TaskState> = { pending: TaskState.Todo, in_progress: TaskState.Doing, completed: TaskState.Done }

type Kept = { text: string; doing: string; state: TaskState }
export type Tasks = Map<string, Kept>

export const TASK_TOOLS: ReadonlySet<string> = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TodoWrite'])

const stateOf = (v: unknown): TaskState | undefined => (Object.hasOwn(STATES, str(v)) ? STATES[str(v)] : undefined)

function created(tasks: Tasks, input: JsonRecord, id: string): void {
  if (!id) return
  if ([...tasks.values()].every(x => x.state === TaskState.Done)) tasks.clear()
  tasks.set(id, { text: str(input.subject), doing: str(input.activeForm), state: TaskState.Todo })
}

function updated(tasks: Tasks, input: JsonRecord): void {
  const id = str(input.taskId)
  const was = tasks.get(id)
  if (!was) return
  if (input.status === 'deleted') tasks.delete(id)
  else tasks.set(id, { text: str(input.subject) || was.text, doing: str(input.activeForm) || was.doing, state: stateOf(input.status) ?? was.state })
}

export function applyTasks(tasks: Tasks, tool: string, input: JsonRecord, result: unknown): void {
  if (tool === 'TaskCreate') created(tasks, input, str(rec(rec(result).task).id))
  if (tool === 'TaskUpdate') updated(tasks, input)
  if (tool !== 'TodoWrite') return
  tasks.clear()
  for (const [i, x] of records(input.todos).entries()) tasks.set(String(i + 1), { text: str(x.content), doing: str(x.activeForm), state: stateOf(x.status) ?? TaskState.Todo })
}

export const taskList = (tasks: Tasks): Task[] => [...tasks].map(([id, x]) => ({ id, state: x.state, text: (x.state === TaskState.Doing && x.doing) || x.text }))
