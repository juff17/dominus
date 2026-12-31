import { errorMessage } from '../../../core/log.ts'
import { stateVersion } from '../../../core/state-file.ts'
import { check, normalize } from './layout.ts'
import { clearHub, hubFile, readHub, saveHub } from './store.ts'
import type { Context } from '../../../server/context.ts'
import { Problem, none } from '../../../server/http.ts'
import { serving } from '../../../server/serve.ts'
import { HUB_API } from './api.ts'
import { type Part, resource } from '../../../server/module.ts'

const serve = serving(HUB_API)

function failed(ctx: Context, message: string, type: string, err: unknown): Problem {
  ctx.log.error(message, { path: hubFile(), err: errorMessage(err), stack: err instanceof Error ? (err.stack ?? '') : '' })
  return new Problem(500, type, errorMessage(err))
}

export function hubRoutes(ctx: Context): Part {
  const resources = [
    resource('hub', () => stateVersion(hubFile())),
  ]
  const routes = [
    serve('GET /v1/hub', ({ answer }) => {
      try {
        const { layout, isDefault, isUnreadable } = readHub(ctx.log)
        return answer(200, { ...layout, isDefault, isUnreadable })
      } catch (err) {
        throw failed(ctx, 'hub layout not read', 'not-read', err)
      }
    }),

    serve('PUT /v1/hub', ({ body, answer }) => {
      const { layout, problems } = check(body)
      if (!layout) throw new Problem(422, 'invalid', problems[0]?.message ?? 'The layout breaks a rule', '', problems)
      try {
        saveHub(layout, ctx.log)
      } catch (err) {
        throw failed(ctx, 'hub layout not written', 'not-written', err)
      }
      ctx.log.info('hub layout saved', { widgets: layout.widgets.length })
      return answer(200, { ...(normalize(layout) ?? layout), isDefault: false, isUnreadable: false })
    }),

    serve('DELETE /v1/hub', () => {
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
