// Whether an agent the hub starts runs in Claude Code's sandbox: one answer
// for every place that starts one (the hub's New agent, dominusd, Todo's
// hand-off, Tickets' three roles, the desktop app's New agent), from
// Settings. Pure, so the desktop's page computes it the same way.
//
// Settings › General › Sandbox says it for all of them at once (`all`,
// `none`), or leaves it to each starter's own Run in the sandbox switch
// (`each`, the default). A start that asks itself (the desktop's switch)
// is heard only under `each`.

export type Starter = 'task' | 'todo' | 'ticket-work' | 'ticket-review' | 'ticket-test'
export type SandboxMode = 'each' | 'all' | 'none'

export const SANDBOX_MODE = 'sandbox.agents'
export const SANDBOX_MODES: readonly SandboxMode[] = ['each', 'all', 'none']

// Each starter's own switch.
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
