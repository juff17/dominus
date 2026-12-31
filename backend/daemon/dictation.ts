import { errorMessage } from '../core/log.ts'
import { t } from '../core/text.ts'
import { engineProcess } from '../services/dictation/engine-process.ts'
import { speechModel } from '../services/dictation/model.ts'
import { type Heard, dictation } from '../services/dictation/session.ts'
import { load } from '../settings/settings.ts'
import { RouteScope } from '../server/auth.ts'
import type { Context } from '../server/context.ts'
import { Problem, conflict, invalid, none, notFound, ok, route } from '../server/http.ts'
import { type Part, resource } from '../server/module.ts'
import type { Job } from '../core/jobs.ts'

const SWEEP_MS = 2000

export function dictationRoutes(ctx: Context): Part {
  const model = speechModel({ log: ctx.log, onChange: ctx.publish })
  const engine = engineProcess({ modelDir: model.dir, log: ctx.log })
  const isOn = () => load()['dictation.on']
  const words = () => {
    const saved = load()
    return saved['dictation.replaceWords'] ? saved['dictation.words'] : []
  }
  const live = dictation({ engine, isOn, words, log: ctx.log })
  const jobs: Job[] = [
    { name: 'end left dictations', everyMs: SWEEP_MS, run: live.sweep },
  ]
  const view = () => ({ isOn: isOn(), model: model.view() })
  const resources = [
    resource('/v1/dictation', view),
  ]
  const needsOn = () => {
    if (!isOn()) throw conflict('dictation-off', t('desktop.api.dictationOff'))
  }
  const failed = (err: unknown) => new Problem(502, 'engine-failed', t('desktop.api.dictationFailed'), errorMessage(err))
  const reply = (heard: Heard | null) => {
    if (!heard) throw notFound(t('desktop.api.dictationGone'))
    return ok(heard)
  }

  const routes = [
    route('GET', '/v1/dictation', RouteScope.Read, () => ok(view())),

    route('POST', '/v1/dictation/model', RouteScope.Admin, () => {
      needsOn()
      void model.install()
      return ok(view(), 202)
    }),

    route('POST', '/v1/dictation/sessions', RouteScope.Act, () => {
      needsOn()
      if (!model.isReady()) throw conflict('no-model', t('desktop.api.dictationNoModel'))
      return ok({ id: live.start() }, 201)
    }),

    route('POST', '/v1/dictation/sessions/{dictationId}/audio', RouteScope.Act, async req => {
      const type = String(req.headers['content-type'] ?? '').split(';')[0].trim()
      if (type !== 'audio/l16') throw new Problem(415, 'not-audio', t('desktop.api.dictationNotAudio'))
      const pcm = await req.raw()
      if (pcm.length % 2) throw invalid('body', t('desktop.api.dictationNotAudio'))
      needsOn()
      let heard: Heard | null
      try {
        heard = live.add(req.params.dictationId, pcm)
      } catch (err) {
        throw failed(err)
      }
      return reply(heard)
    }),

    route('POST', '/v1/dictation/sessions/{dictationId}/finish', RouteScope.Act, async req => {
      needsOn()
      return reply(
        await live.finish(req.params.dictationId).catch((err: unknown) => {
          throw failed(err)
        }),
      )
    }),

    route('DELETE', '/v1/dictation/sessions/{dictationId}', RouteScope.Act, req => {
      live.cancel(req.params.dictationId)
      return none()
    }),
  ]
  return { routes, resources, jobs }
}
