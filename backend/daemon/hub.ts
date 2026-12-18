import { fileVersion } from '../core/versions.ts'
import { check } from '../services/hub/layout.ts'
import { clearHub, hubFile, readHub, saveHub } from '../services/hub/store.ts'
import { RouteScope } from './auth.ts'
import type { Context } from './context.ts'
import { type Route, Problem, none, ok, route } from './http.ts'

const view = (ctx: Context) => {
  const { layout, isDefault } = readHub(ctx.log)
  return { ...layout, isDefault }
}

export function hubRoutes(ctx: Context): Route[] {
  ctx.resource('/v1/hub', () => fileVersion(hubFile()))
  return [
    route('GET', '/v1/hub', RouteScope.Read, () => ok(view(ctx))),

    route('PUT', '/v1/hub', RouteScope.Act, async req => {
      const { layout, problems } = check(await req.body())
      if (!layout) throw new Problem(422, 'invalid', problems[0]?.message ?? 'The layout breaks a rule', '', problems)
      saveHub(layout)
      ctx.log.info('hub layout saved', { widgets: layout.widgets.length })
      return ok(view(ctx))
    }),

    route('DELETE', '/v1/hub', RouteScope.Act, () => {
      clearHub()
      ctx.log.info('hub layout reset', {})
      return none()
    }),
  ]
}
