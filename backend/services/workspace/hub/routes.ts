import { errorMessage } from '../../../core/log.ts'
import { fileVersion } from '../../../core/versions.ts'
import { check, normalize } from './layout.ts'
import { clearHub, hubFile, readHub, saveHub } from './store.ts'
import { RouteScope } from '../../../server/auth.ts'
import type { Context } from '../../../server/context.ts'
import { Problem, none, ok, route } from '../../../server/http.ts'
import { type Part, resource } from '../../../server/module.ts'

function failed(ctx: Context, message: string, type: string, err: unknown): Problem {
  ctx.log.error(message, { path: hubFile(), err: errorMessage(err), stack: err instanceof Error ? (err.stack ?? '') : '' })
  return new Problem(500, type, errorMessage(err))
}

export function hubRoutes(ctx: Context): Part {
  const resources = [
    resource('/v1/hub', () => fileVersion(hubFile())),
  ]
  const routes = [
    route('GET', '/v1/hub', RouteScope.Read, () => {
      try {
        const { layout, isDefault, isUnreadable } = readHub(ctx.log)
        return ok({ ...layout, isDefault, isUnreadable })
      } catch (err) {
        throw failed(ctx, 'hub layout not read', 'not-read', err)
      }
    }),

    route('PUT', '/v1/hub', RouteScope.Act, async req => {
      const { layout, problems } = check(await req.body())
      if (!layout) throw new Problem(422, 'invalid', problems[0]?.message ?? 'The layout breaks a rule', '', problems)
      try {
        saveHub(layout, ctx.log)
      } catch (err) {
        throw failed(ctx, 'hub layout not written', 'not-written', err)
      }
      ctx.log.info('hub layout saved', { widgets: layout.widgets.length })
      return ok({ ...(normalize(layout) ?? layout), isDefault: false, isUnreadable: false })
    }),

    route('DELETE', '/v1/hub', RouteScope.Act, () => {
      try {
        clearHub(ctx.log)
      } catch (err) {
        throw failed(ctx, 'hub layout not removed', 'not-written', err)
      }
      ctx.log.info('hub layout reset', {})
      return none()
    }),
  ]
  return { routes, resources }
}
