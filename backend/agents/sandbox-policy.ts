export type Starter = 'task' | 'todo' | 'ticket-work' | 'ticket-review' | 'ticket-test'
export type SandboxMode = 'each' | 'all' | 'none'

export const SANDBOX_MODE = 'sandbox.agents'
export const SANDBOX_MODES: readonly SandboxMode[] = ['each', 'all', 'none']

export const STARTER_SETTING = {
  task: 'newAgent.task.sandbox',
  todo: 'todo.handoff.sandbox',
  'ticket-work': 'tickets.handoff.sandbox',
  'ticket-review': 'tickets.review.sandbox',
  'ticket-test': 'tickets.test.sandbox',
} as const satisfies Record<Starter, string>

export const sandboxMode = (values: Readonly<Record<string, unknown>>): SandboxMode => {
  const v = values[SANDBOX_MODE]
  return SANDBOX_MODES.includes(v as SandboxMode) ? (v as SandboxMode) : 'each'
}

export function sandboxed(starter: Starter, values: Readonly<Record<string, unknown>>, asked?: boolean): boolean {
  const mode = sandboxMode(values)
  if (mode !== 'each') return mode === 'all'
  return asked ?? values[STARTER_SETTING[starter]] === true
}

export function anySandboxed(values: Readonly<Record<string, unknown>>): boolean {
  const mode = sandboxMode(values)
  if (mode !== 'each') return mode === 'all'
  return Object.values(STARTER_SETTING).some(k => values[k] === true)
}
