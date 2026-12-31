import { mendSlots, testRunSweeper } from '../../agents/test-env.ts'
import { logger } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { fileVersion } from '../../core/versions.ts'
import { reloadPlaywright } from './playwright.ts'
import { useEnvironment } from './environment.ts'
import { EnvironmentProblem, environmentsFile, listEnvironments, removeEnvironment, saveEnvironment } from '../../settings/environments.ts'
import { agentClients } from '../../agents/clients.ts'
import type { Context } from '../../server/context.ts'
import { conflict, invalid, none, notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { SETTINGS_API } from './api.ts'
import { type Module, type Part, resource } from '../../server/module.ts'
import type { Job } from '../../core/jobs.ts'

const SWEEP_MS = 60_000
const serve = serving(SETTINGS_API)

export function sweepTestRuns(ctx: Pick<Context, 'state'>): Partial<Module> {
  mendSlots()
  const sweep = testRunSweeper()
  const jobs: Job[] = [
    {
      name: 'sweep test environments',
      everyMs: SWEEP_MS,
      run: () => {
        const state = ctx.state()
        if (state) sweep(state.agents)
      },
    },
  ]
  return { jobs }
}

const checked = <T>(work: () => T): T => {
  try {
    return work()
  } catch (err) {
    if (err instanceof EnvironmentProblem) throw invalid(err.field, err.message)
    throw err
  }
}

function needed<T>(saved: T | null): T {
  if (!saved) throw notFound(t('environments.gone'))
  return saved
}

export function environmentRoutes(ctx: Context): Part {
  const clients = agentClients(logger('environments'))
  const resources = [
    resource('environments', () => fileVersion(environmentsFile())),
  ]
  const routes = [
    serve('GET /v1/environments', ({ answer }) => answer(200, listEnvironments())),

    serve('POST /v1/environments', ({ body, answer }) => {
      const saved = needed(checked(() => saveEnvironment(null, body)))
      ctx.publish()
      return answer(201, saved)
    }),

    serve('POST /v1/environments/use', async ({ caller, body: { name }, answer }) => {
      const r = await useEnvironment(caller, name, { reload: a => reloadPlaywright(clients, a) })
      if ('line' in r) return answer(200, { instructions: r.line })
      throw r.code === 'not-found' ? notFound(r.message) : conflict(r.code ?? 'conflict', r.message)
    }),

    serve('PUT /v1/environments/{environmentId}', ({ params, body, answer }) => {
      const saved = needed(checked(() => saveEnvironment(params.environmentId, body)))
      ctx.publish()
      return answer(200, saved)
    }),

    serve('DELETE /v1/environments/{environmentId}', ({ params }) => {
      if (!removeEnvironment(params.environmentId)) throw notFound(t('environments.gone'))
      ctx.publish()
      return none()
    }),
  ]
  return { routes, resources }
}
