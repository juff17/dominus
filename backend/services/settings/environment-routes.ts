import { mendSlots, testRunSweeper } from '../../agents/test-env.ts'
import { logger } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { fileVersion } from '../../core/versions.ts'
import { reloadPlaywright } from './playwright.ts'
import { useEnvironment } from './environment.ts'
import { type EnvironmentInput, EnvironmentProblem, type VariableInput, environmentsFile, listEnvironments, removeEnvironment, saveEnvironment } from '../../settings/environments.ts'
import { agentClients } from '../../agents/clients.ts'
import type { Context } from '../../server/context.ts'
import { Problem, bool, conflict, invalid, isObj, none, notFound, objectBody, ok, route, str } from '../../server/http.ts'
import { RouteScope } from '../../server/auth.ts'
import { type Module, type Part, resource } from '../../server/module.ts'
import type { Job } from '../../core/jobs.ts'

const SWEEP_MS = 60_000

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

function inputOf(body: unknown): EnvironmentInput {
  const o = objectBody(body)
  if (!Array.isArray(o.variables)) throw invalid('variables', 'variables is a list of { name, isSecret, value }')
  const variables = o.variables.map((x: unknown, i: number): VariableInput => {
    if (!isObj(x)) throw invalid(`variables[${i}]`, 'a variable is { name, isSecret, value }')
    const value = str(x, 'value')
    const from = str(x, 'from')
    return { name: str(x, 'name', { required: true, empty: true }) ?? '', isSecret: bool(x, 'isSecret') ?? false, ...(value === undefined ? {} : { value }), ...(from === undefined ? {} : { from }) }
  })
  return { name: str(o, 'name', { required: true }) ?? '', instructions: str(o, 'instructions') ?? '', variables }
}

const checked = <T>(work: () => T): T => {
  try {
    return work()
  } catch (err) {
    if (err instanceof EnvironmentProblem) throw invalid(err.field, err.message)
    throw err
  }
}

export function environmentRoutes(ctx: Context): Part {
  const clients = agentClients(logger('environments'))
  const resources = [
    resource('/v1/environments', () => fileVersion(environmentsFile())),
  ]
  const routes = [
    route('GET', '/v1/environments', RouteScope.Read, () => ok(listEnvironments())),

    route('POST', '/v1/environments', RouteScope.Admin, async req => {
      const input = inputOf(await req.body())
      const saved = checked(() => saveEnvironment(null, input))
      ctx.publish()
      return ok(saved, 201)
    }),

    route('POST', '/v1/environments/use', RouteScope.Propose, async req => {
      if (!req.caller) throw new Problem(403, 'unknown-caller', 'Only an agent switches its environment', 'Only the MCP server’s token names an agent')
      const name = str(objectBody(await req.body()), 'name', { required: true }) ?? ''
      const r = await useEnvironment(req.caller, name, { reload: a => reloadPlaywright(clients, a) })
      if ('line' in r) return ok({ instructions: r.line })
      throw r.code === 'not-found' ? notFound(r.message) : conflict(r.code ?? 'conflict', r.message)
    }),

    route('PUT', '/v1/environments/{environmentId}', RouteScope.Admin, async req => {
      const input = inputOf(await req.body())
      const saved = checked(() => saveEnvironment(req.params.environmentId, input))
      if (!saved) throw notFound(t('environments.gone'))
      ctx.publish()
      return ok(saved)
    }),

    route('DELETE', '/v1/environments/{environmentId}', RouteScope.Admin, req => {
      if (!removeEnvironment(req.params.environmentId)) throw notFound(t('environments.gone'))
      ctx.publish()
      return none()
    }),
  ]
  return { routes, resources }
}
