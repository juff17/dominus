import { testRunSweeper } from '../agents/test-env.ts'
import { t } from '../core/text.ts'
import { fileVersion } from '../core/versions.ts'
import { type EnvironmentInput, EnvironmentProblem, type VariableInput, environmentsFile, listEnvironments, removeEnvironment, saveEnvironment } from '../settings/environments.ts'
import type { Context } from './context.ts'
import { type Route, bool, invalid, isObj, none, notFound, objectBody, ok, route, str } from './http.ts'
import { RouteScope } from './auth.ts'

const SWEEP_MS = 60_000

export function sweepTestRuns(ctx: Pick<Context, 'state'>): void {
  const sweep = testRunSweeper()
  setInterval(() => {
    const state = ctx.state()
    if (state) sweep(state.agents)
  }, SWEEP_MS).unref()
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

export function environmentRoutes(ctx: Context): Route[] {
  ctx.resource('/v1/environments', () => fileVersion(environmentsFile()))
  return [
    route('GET', '/v1/environments', RouteScope.Read, () => ok(listEnvironments())),

    route('POST', '/v1/environments', RouteScope.Admin, async req => {
      const input = inputOf(await req.body())
      const saved = checked(() => saveEnvironment(null, input))
      ctx.publish()
      return ok(saved, 201)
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
}
