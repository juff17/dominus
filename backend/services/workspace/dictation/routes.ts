import { errorMessage } from '../../../core/log.ts'
import { t } from '../../../core/text.ts'
import { engineProcess } from './engine-process.ts'
import { speechModel } from './model.ts'
import { type Heard, dictation } from './session.ts'
import { load } from '../../../settings/settings.ts'
import type { Context } from '../../../server/context.ts'
import { Problem, conflict, invalid, none, notFound } from '../../../server/http.ts'
import { serving } from '../../../server/serve.ts'
import { DICTATION_API } from './api.ts'
import { type Part, resource } from '../../../server/module.ts'
import type { Job } from '../../../core/jobs.ts'

const SWEEP_MS = 2000
const serve = serving(DICTATION_API)

export function dictationRoutes(ctx: Context): Part & { isInstalling: () => boolean } {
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
    resource('dictation', view),
  ]
  const needsOn = () => {
    if (!isOn()) throw conflict('dictation-off', t('desktop.api.dictationOff'))
  }
  const failed = (err: unknown) => new Problem(502, 'engine-failed', t('desktop.api.dictationFailed'), errorMessage(err))
  const need = (heard: Heard | null): Heard => {
    if (!heard) throw notFound(t('desktop.api.dictationGone'))
    return heard
  }

  const routes = [
    serve('GET /v1/dictation', ({ answer }) => answer(200, view())),

    serve('POST /v1/dictation/model', ({ answer }) => {
      needsOn()
      void model.install()
      return answer(202, view())
    }),

    serve('POST /v1/dictation/sessions', ({ answer }) => {
      needsOn()
      if (!model.isReady()) throw conflict('no-model', t('desktop.api.dictationNoModel'))
      return answer(201, { id: live.start() })
    }),

    serve('POST /v1/dictation/sessions/{dictationId}/audio', ({ params, bytes: pcm, type, answer }) => {
      if (type !== 'audio/l16') throw new Problem(415, 'not-audio', t('desktop.api.dictationNotAudio'))
      if (pcm.length % 2) throw invalid('body', t('desktop.api.dictationNotAudio'))
      needsOn()
      let heard: Heard | null
      try {
        heard = live.add(params.dictationId, pcm)
      } catch (err) {
        throw failed(err)
      }
      return answer(200, need(heard))
    }),

    serve('POST /v1/dictation/sessions/{dictationId}/finish', async ({ params, answer }) => {
      needsOn()
      const heard = await live.finish(params.dictationId).catch((err: unknown) => {
        throw failed(err)
      })
      return answer(200, need(heard))
    }),

    serve('DELETE /v1/dictation/sessions/{dictationId}', ({ params }) => {
      live.cancel(params.dictationId)
      return none()
    }),
  ]
  return { routes, resources, jobs, isInstalling: model.isInstalling }
}
