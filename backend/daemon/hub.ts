import { errorMessage } from '../core/log.ts'
import { fileVersion } from '../core/versions.ts'
import { check, normalize } from '../services/hub/layout.ts'
import { clearHub, hubFile, readHub, saveHub } from '../services/hub/store.ts'
import { RouteScope } from './auth.ts'
import type { Context } from './context.ts'
import { type Route, Problem, none, ok, route } from './http.ts'

const notWritten = (err: unknown): Problem => new Problem(500, 'not-written', `Couldn’t write the Hub layout: ${errorMessage(err)}`)

export function hubRoutes(ctx: Context): Route[] {
  ctx.resource('/v1/hub', () => fileVersion(hubFile()))
  return [
    route('GET', '/v1/hub', RouteScope.Read, () => {
      const { layout, isDefault, isUnreadable } = readHub(ctx.log)
      return ok({ ...layout, isDefault, isUnreadable })
    }),

    route('PUT', '/v1/hub', RouteScope.Act, async req => {
      const { layout, problems } = check(await req.body())
      if (!layout) throw new Problem(422, 'invalid', problems[0]?.message ?? 'The layout breaks a rule', '', problems)
      try {
        saveHub(layout, ctx.log)
      } catch (err) {
        throw notWritten(err)
      }
      ctx.log.info('hub layout saved', { widgets: layout.widgets.length })
      return ok({ ...(normalize(layout) ?? layout), isDefault: false, isUnreadable: false })
    }),

    route('DELETE', '/v1/hub', RouteScope.Act, () => {
      try {
        clearHub()
      } catch (err) {
        throw notWritten(err)
      }
      ctx.log.info('hub layout reset', {})
      return none()
    }),
  ]
}
