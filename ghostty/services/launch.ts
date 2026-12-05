// Starting an agent with claude --bg, and logging how it went. The hub, the
// viewers (Monitors, Tickets, Todo) and dominusd all start agents this way,
// so the log reads the same from each: one line when it runs, one when it
// didn't, with the same keys.

import { type BgSpawn, type LaunchPlan, startBg } from '../agents/launch.ts'
import { prepareSandbox } from '../agents/sandbox.ts'
import type { Fields, Logger } from '../core/log.ts'
import { brief } from '../core/plain.ts'

export type BgStart = {
  spawn: BgSpawn
  // The claude binary to run.
  claude: string
  log: Pick<Logger, 'info' | 'error'>
  now?: () => number
  // Whose home a sandboxed start makes the denied paths in (prepareSandbox):
  // yours unless a test names its own.
  home?: string
}

// What `id` names in the log, and the fixed messages for it: a monitor or
// an agent.
export type BgWhat = { id: string; kind: 'monitor' | 'agent'; fields?: Fields }

// `err` is '' once the agent runs, else what went wrong: the error that kept
// claude from running (`ran` false) or the first line it printed before it
// exited. `out` is all it printed.
export type BgStarted = { err: string; ran: boolean; out: string; name: string }

const MESSAGES = {
  monitor: { started: 'monitor started', failed: 'monitor not started' },
  agent: { started: 'agent started', failed: 'agent not started' },
} as const

// claude --bg prints the job's id and returns once the agent runs, so exit 0
// means it's running.
export async function startInBackground(w: BgStart, plan: LaunchPlan, cwd: string, what: BgWhat): Promise<BgStarted> {
  const now = w.now ?? Date.now
  const said = MESSAGES[what.kind]
  const started = now()
  const cmd = ['claude', ...plan.argv.slice(1, -1)]
  if (plan.refused) {
    w.log.error(said.failed, { id: what.id, cmd, err: plan.refused })
    return { err: plan.refused, ran: false, out: '', name: plan.name }
  }
  // What the sandbox's denies name, made first (agents/sandbox.ts MADE).
  if (plan.argv.includes('--settings')) prepareSandbox((path, err) => w.log.error('sandbox path not made', { id: what.id, path, err: err instanceof Error ? err.message : String(err) }), w.home)
  const { exit, out, error } = await startBg(w.spawn, w.claude, plan, cwd)
  if (error) {
    w.log.error(said.failed, { id: what.id, cmd, err: error.message })
    return { err: error.message, ran: false, out, name: plan.name }
  }
  const first = brief(out.trim().split('\n')[0], 160)
  if (exit !== 0) {
    w.log.error(said.failed, { id: what.id, cmd, exit, err: first })
    return { err: first || `exit ${exit}`, ran: true, out, name: plan.name }
  }
  w.log.info(said.started, { id: what.id, name: plan.name, cwd, ...what.fields, ms: now() - started })
  return { err: '', ran: true, out, name: plan.name }
}
