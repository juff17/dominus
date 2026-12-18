import { SandboxMode } from '../settings/sandbox-mode.ts'

export { SandboxMode }
export const Starter = { Task: 'task', Todo: 'todo', TicketWork: 'ticket-work', TicketReview: 'ticket-review', TicketTest: 'ticket-test' } as const
export type Starter = (typeof Starter)[keyof typeof Starter]

export const SANDBOX_MODE = 'sandbox.agents'
export const SANDBOX_MODES: readonly SandboxMode[] = [SandboxMode.Each, SandboxMode.All, SandboxMode.None]

export const STARTER_SETTING = {
  task: 'newAgent.task.sandbox',
  todo: 'todo.handoff.sandbox',
  'ticket-work': 'tickets.sandbox',
  'ticket-review': 'tickets.sandbox',
  'ticket-test': 'tickets.sandbox',
} as const satisfies Record<Starter, string>

export const sandboxMode = (values: Readonly<Record<string, unknown>>): SandboxMode => {
  const v = values[SANDBOX_MODE]
  return SANDBOX_MODES.includes(v as SandboxMode) ? (v as SandboxMode) : SandboxMode.Each
}

export function sandboxed(starter: Starter, values: Readonly<Record<string, unknown>>, asked?: boolean): boolean {
  const mode = sandboxMode(values)
  if (mode !== SandboxMode.Each) return mode === SandboxMode.All
  return asked ?? values[STARTER_SETTING[starter]] === true
}

export function anySandboxed(values: Readonly<Record<string, unknown>>): boolean {
  const mode = sandboxMode(values)
  if (mode !== SandboxMode.Each) return mode === SandboxMode.All
  return Object.values(STARTER_SETTING).some(k => values[k] === true)
}
