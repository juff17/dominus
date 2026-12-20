import { Role } from '../../agents/launch.ts'
import { type Scope, isTesting } from '../../core/scope.ts'
import { SandboxMode, sandboxMode } from '../../agents/sandbox-policy.ts'
import { type TestRun, openTestRun } from '../../agents/test-env.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { bin, tilde } from '../../core/paths.ts'
import { environmentLine } from '../../core/prompts/environment.ts'
import { t } from '../../core/text.ts'
import type { Settings } from '../../settings/catalog.ts'
import { fillEnvironment } from '../../settings/environments.ts'
import { type Result, bad } from '../result.ts'

const log = logger('tickets')

export type EnvironmentWorld = { environment?: typeof fillEnvironment; testRun?: typeof openTestRun }
type Picked = { line: string; open: () => Result | null; env: () => Record<string, string>; started: (jobId: string) => void; failed: () => void }

export function pickEnvironment(key: string, role: Role, scope: Scope, id: string, v: Settings, io: EnvironmentWorld): Picked | Result {
  if (role !== Role.Review || !isTesting(scope)) return bad(t('environments.reviewerOnly'), 'invalid')
  if (sandboxMode(v) === SandboxMode.All) return bad(t('environments.sandboxed', { key }), 'sandboxed')
  const e = (io.environment ?? fillEnvironment)(id)
  if ('gone' in e) return bad(t('environments.gone'), 'not-found')
  if ('missing' in e) {
    log.error('environment secret unreadable', { id: key, env: e.name, name: e.missing })
    return bad(t('environments.cannotRead', { key, variable: e.missing, name: e.name }))
  }
  let run: TestRun | null = null
  return {
    line: environmentLine(e, tilde(bin('dominus-env'))),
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
