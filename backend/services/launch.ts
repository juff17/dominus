import { APPEND_SYSTEM, type BgSpawn, type LaunchPlan, jobIdOf, startBg } from '../agents/launch.ts'
import { type Again, type Holds, heldStarts } from '../agents/holds.ts'
import { prepareSandbox } from '../agents/sandbox.ts'
import { isUntrusted } from '../agents/trust.ts'
import type { Fields, Logger } from '../core/log.ts'
import { brief } from '../core/plain.ts'

export type BgStart = {
  spawn: BgSpawn
  claude: string
  log: Pick<Logger, 'info' | 'error'>
  now?: () => number
  home?: string
  sandboxHost?: (localSockets: boolean) => string | null
  holds?: Pick<Holds, 'hold' | 'waiting' | 'drop'>
}

export const BgWhatKind = { Monitor: 'monitor', Agent: 'agent' } as const
export type BgWhatKind = (typeof BgWhatKind)[keyof typeof BgWhatKind]
export type BgWhat = { id: string; kind: BgWhatKind; title?: string; isAuto?: boolean; again: Again; fields?: Fields }

export type BgStarted = { err: string; ran: boolean; out: string; name: string; jobId: string; refused?: string; isHeld?: boolean }

const MESSAGES = {
  monitor: { started: 'monitor started', failed: 'monitor not started' },
  agent: { started: 'agent started', failed: 'agent not started' },
} as const

const loggedCmd = (argv: readonly string[]): string[] => ['claude', ...argv.slice(1, -1).map((a, i) => (argv[i] === APPEND_SYSTEM ? '…' : a))]

export async function startInBackground(w: BgStart, plan: LaunchPlan, cwd: string, what: BgWhat): Promise<BgStarted> {
  const now = w.now ?? Date.now
  const said = MESSAGES[what.kind]
  const started = now()
  const cmd = loggedCmd(plan.argv)
  const refused = plan.refused ?? (plan.sandboxed ? w.sandboxHost?.(plan.localSockets ?? false) : null)
  if (refused) {
    w.log.error(said.failed, { id: what.id, cmd, err: refused })
    return { err: refused, ran: false, out: '', name: plan.name, jobId: '', refused }
  }
  const held = w.holds ?? heldStarts
  const key = `${what.id}\n${plan.name}`
  const untrusted = (said: string): BgStarted => ({ err: said, ran: false, out: '', name: plan.name, jobId: '', refused: said, isHeld: true })
  const waiting = what.isAuto ? held.waiting(key) : null
  if (waiting) return untrusted(waiting)
  if (plan.sandboxed) prepareSandbox((path, err) => w.log.error('sandbox path not made', { id: what.id, path, err: err instanceof Error ? err.message : String(err) }), w.home)
  const { exit, out, error } = await startBg(w.spawn, w.claude, plan, cwd)
  if (error) {
    w.log.error(said.failed, { id: what.id, cmd, err: error.message })
    return { err: error.message, ran: false, out, name: plan.name, jobId: '' }
  }
  const first = brief(out.trim().split('\n')[0], 160)
  if (exit !== 0) {
    w.log.error(said.failed, { id: what.id, cmd, exit, err: first })
    if (isUntrusted(out)) return untrusted(held.hold({ key, title: what.title ?? plan.name, cwd, isAuto: what.isAuto ?? false, again: what.again }))
    return { err: first || `exit ${exit}`, ran: true, out, name: plan.name, jobId: '' }
  }
  held.drop(key)
  const jobId = jobIdOf(out)
  w.log.info(said.started, { id: what.id, name: plan.name, job: jobId, cwd, ...what.fields, ms: now() - started })
  if (!jobId) w.log.error('job id not printed', { id: what.id, out: first })
  return { err: '', ran: true, out, name: plan.name, jobId }
}
