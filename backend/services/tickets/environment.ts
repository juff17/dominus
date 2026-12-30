import { Role } from '../../agents/launch.ts'
import { type Scope, isTesting } from '../../core/scope.ts'
import { SandboxMode, sandboxMode } from '../../agents/sandbox-policy.ts'
import { type TestRun, openTestRun, setTestEnv } from '../../agents/test-env.ts'
import type { Agent } from '../../agents/classify.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { bin, stable, tilde } from '../../core/paths.ts'
import { Browser, SWITCHED, environmentLine } from '../../core/prompts/environment.ts'
import { t } from '../../core/text.ts'
import type { Settings } from '../../settings/catalog.ts'
import { fillEnvironment, listEnvironments } from '../../settings/environments.ts'
import { Nudged, type Reached } from '../nudge.ts'
import { type Result, bad } from '../result.ts'

const log = logger('tickets')

export type EnvironmentWorld = { environment?: typeof fillEnvironment; testRun?: typeof openTestRun }
type Picked = { line: string; open: () => Result | null; env: () => Record<string, string>; started: (jobId: string) => void; failed: () => void }

export function pickEnvironment(key: string, role: Role, scope: Scope, id: string, v: Settings, io: EnvironmentWorld): Picked | Result {
  if (role === Role.Review && !isTesting(scope)) return bad(t('environments.reviewOnly'), 'invalid')
  if (sandboxMode(v) === SandboxMode.All) return bad(t('environments.sandboxed', { key }), 'sandboxed')
  const e = (io.environment ?? fillEnvironment)(id)
  if ('gone' in e) return bad(t('environments.gone'), 'not-found')
  if ('missing' in e) {
    log.error('environment secret unreadable', { id: key, env: e.name, name: e.missing })
    return bad(t('environments.cannotRead', { key, variable: e.missing, name: e.name }))
  }
  let run: TestRun | null = null
  return {
    line: environmentLine(e, tilde(stable(bin('dominus-env')))),
    open: () => {
      try {
        run = (io.testRun ?? openTestRun)({ name: e.name, values: e.values })
        return null
      } catch (err) {
        log.error('test environment not written', { id: key, err: errorMessage(err) })
        return bad(t('environments.notWritten', { key, err: errorMessage(err) }))
      }
    },
    env: () => run?.env ?? {},
    started: jobId => {
      if (!jobId) return
      try {
        run?.claim(jobId)
      } catch (err) {
        log.warn('test environment not claimed', { id: key, job: jobId, err: errorMessage(err) })
      }
    },
    failed: () => run?.drop(),
  }
}

type Caller = Reached & Pick<Agent, 'pid'>
export type UseWorld = { reload: (a: Caller) => Promise<Nudged>; list?: () => readonly { id: string; name: string }[]; environment?: typeof fillEnvironment; set?: typeof setTestEnv }

export async function useEnvironment(caller: Caller, asked: string, v: Settings, io: UseWorld): Promise<{ line: string } | Result> {
  if (sandboxMode(v) === SandboxMode.All) return bad(t('environments.sandboxedChat'), 'sandboxed')
  const all = (io.list ?? (() => listEnvironments().environments))()
  const wanted = asked.trim().toLowerCase()
  const found = all.find(e => e.name.toLowerCase() === wanted)
  if (!found) return bad(all.length ? t('environments.noneCalled', { name: asked.trim(), names: all.map(e => e.name).join(', ') }) : t('environments.noneYet'), 'not-found')
  const e = (io.environment ?? fillEnvironment)(found.id)
  if ('gone' in e) return bad(t('environments.gone'), 'not-found')
  if ('missing' in e) {
    log.error('environment secret unreadable', { id: caller.id, env: e.name, name: e.missing })
    return bad(t('environments.cannotRead', { key: e.name, variable: e.missing, name: e.name }), 'unreadable')
  }
  const { id, hasSlot } = (io.set ?? setTestEnv)(caller, { name: e.name, values: e.values })
  const browser = hasSlot && (await isBrowserReloaded(caller, io.reload)) ? Browser.Names : Browser.Script
  log.info('environment set from chat', { id: caller.id, job: caller.jobId, env: found.id, browser })
  const command = `${tilde(stable(bin('dominus-env')))}${hasSlot ? '' : ` --run ${id}`}`
  return { line: [environmentLine(e, command, browser), ...(browser === Browser.Names ? [SWITCHED] : [])].join(' ') }
}

async function isBrowserReloaded(caller: Caller, reload: UseWorld['reload']): Promise<boolean> {
  const started = performance.now()
  const said = { id: caller.id, job: caller.jobId, pid: caller.pid }
  try {
    const r = await reload(caller)
    const ms = Math.round(performance.now() - started)
    if (r.how === Nudged.Sent) return true
    log.error('playwright not reloaded', { ...said, how: r.how, err: r.err, ms })
  } catch (err) {
    log.error('playwright not reloaded', { ...said, err: errorMessage(err) })
  }
  return false
}
