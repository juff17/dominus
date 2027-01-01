import { join } from 'node:path'

import type { CoderId } from './coders/coder.ts'
import { APPEND_SYSTEM, type BgSpawn, type LaunchPlan, jobIdOf, startBg, withEnv } from './launch.ts'
import type { Host } from './coders/host.ts'
import { startIn } from './folders.ts'
import { type Again, type Holds, heldStarts } from './holds.ts'
import { SECRETS_ENV, type TestRun, openTestRun } from './test-env.ts'
import { isUntrusted, untrustedOf } from './trust.ts'
import { readJsonFile, rec } from '../core/json.ts'
import { type Fields, type Logger, errorMessage, logger } from '../core/log.ts'
import { CLAUDE_DIR, agyBin } from '../core/paths.ts'
import { brief } from '../core/plain.ts'
import { t } from '../core/text.ts'

const environments = logger('environments')

type BgStart = {
  spawn: BgSpawn
  claude: string
  host?: Host
  log: Pick<Logger, 'info' | 'error'>
  now?: () => number
  home?: string
  holds?: Pick<Holds, 'hold' | 'waiting' | 'drop'>
}

export const BgWhatKind = { Monitor: 'monitor', Agent: 'agent' } as const
export type BgWhatKind = (typeof BgWhatKind)[keyof typeof BgWhatKind]
type BgWhat = { id: string; kind: BgWhatKind; title?: string; isAuto?: boolean; again: Again; fields?: Fields }

export type BgStarted = { err: string; ran: boolean; out: string; name: string; jobId: string; refused?: string; isHeld?: boolean }

const MESSAGES = {
  monitor: { started: 'monitor started', failed: 'monitor not started' },
  agent: { started: 'agent started', failed: 'agent not started' },
} as const

const hasOwnSecrets = (): boolean => Boolean(process.env[SECRETS_ENV] || rec(rec(readJsonFile(join(CLAUDE_DIR, 'settings.json'), environments, 'claude settings unreadable')).env)[SECRETS_ENV])

function openSlot(id: string): TestRun | null {
  try {
    return hasOwnSecrets() ? null : openTestRun(null)
  } catch (err) {
    environments.warn('test environment slot not made', { id, err: errorMessage(err) })
    return null
  }
}

function claimSlot(slot: TestRun, id: string, jobId: string): void {
  try {
    slot.claim(jobId)
  } catch (err) {
    environments.warn('test environment slot not claimed', { id, job: jobId, err: errorMessage(err) })
  }
}

const loggedCmd = (argv: readonly string[]): string[] => ['claude', ...argv.slice(1, -1).map((a, i) => (argv[i] === APPEND_SYSTEM ? '…' : a))]

const CODERS: Record<CoderId, { program: (claude: string) => string; asksTrust: boolean }> = {
  claude: { program: claude => claude, asksTrust: true },
  antigravity: { program: () => agyBin(), asksTrust: false },
}

export type Start = (plan: LaunchPlan, cwd: string, what: BgWhat) => Promise<BgStarted>
export const starter =
  (w: BgStart): Start =>
  async (plan, cwd, what) => {
    const started = await startIn(cwd, () => startInBackground(w, plan, cwd, what), r => ({ isOk: !r.err, jobId: r.jobId }))
    if (started) return started
    const refused = t('agents.worktreeLeaving', { path: cwd })
    w.log.error(MESSAGES[what.kind].failed, { id: what.id, cwd, err: refused })
    return { err: refused, ran: false, out: '', name: plan.name, jobId: '', refused }
  }

async function startInBackground(w: BgStart, plan: LaunchPlan, cwd: string, what: BgWhat): Promise<BgStarted> {
  const now = w.now ?? Date.now
  const said = MESSAGES[what.kind]
  const started = now()
  const cmd = loggedCmd(plan.argv)
  const { refused } = plan
  if (refused) {
    w.log.error(said.failed, { id: what.id, cmd, err: refused })
    return { err: refused, ran: false, out: '', name: plan.name, jobId: '', refused }
  }
  const held = w.holds ?? heldStarts
  const key = `${what.id}\n${plan.name}`
  const untrusted = (said: string): BgStarted => ({ err: said, ran: false, out: '', name: plan.name, jobId: '', refused: said, isHeld: true })
  const waiting = what.isAuto ? held.waiting(key) : null
  if (waiting) return untrusted(waiting)
  const slot = plan.takesEnvironment ? openSlot(what.id) : null
  const finalPlan = slot ? withEnv(plan, slot.env) : plan
  if (w.host) {
    const { program, asksTrust } = CODERS[finalPlan.coder]
    if (asksTrust && untrustedOf(cwd, w.home)) {
      slot?.drop()
      const msg = held.hold({ key, title: what.title ?? plan.name, cwd, isAuto: what.isAuto ?? false, again: what.again })
      w.log.error(said.failed, { id: what.id, cmd, err: msg })
      return untrusted(msg)
    }
    const startedHost = await w.host.start({ cwd, program: program(w.claude), argv: finalPlan.argv, name: finalPlan.name, coder: finalPlan.coder, now: started })
    if (!startedHost.ok) {
      slot?.drop()
      w.log.error(said.failed, { id: what.id, cmd, err: startedHost.err })
      if (isUntrusted(startedHost.err)) return untrusted(held.hold({ key, title: what.title ?? plan.name, cwd, isAuto: what.isAuto ?? false, again: what.again }))
      return { err: startedHost.err, ran: false, out: '', name: plan.name, jobId: '' }
    }
    held.drop(key)
    const jobId = startedHost.job.id
    w.log.info(said.started, { id: what.id, name: plan.name, job: jobId, cwd, ...what.fields, ms: now() - started })
    if (slot) claimSlot(slot, what.id, jobId)
    return { err: '', ran: true, out: '', name: plan.name, jobId }
  }
  const { exit, out, error } = await startBg(w.spawn, w.claude, finalPlan, cwd)
  if (exit) slot?.drop()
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
  else if (slot) claimSlot(slot, what.id, jobId)
  return { err: '', ran: true, out, name: plan.name, jobId }
}
