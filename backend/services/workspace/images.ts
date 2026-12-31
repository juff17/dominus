import { own } from '../../core/own.ts'
import { Kind, imagesDir, saveImage, sweepImages } from '../../core/images.ts'
import { t } from '../../core/text.ts'
import { IMAGES_DIR, IMAGES_KEPT_MS, imagesOf, load as loadTodos } from './todos/store.ts'
import type { Context } from '../../server/context.ts'
import { Problem } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { WORKSPACE_API } from './api.ts'
import type { Part } from '../../server/module.ts'

const AGENT_IMAGES_KEPT_MS = 30 * 24 * 60 * 60 * 1000

export function sweepPasted(todos = loadTodos()): void {
  sweepImages(imagesDir(Kind.Agent), new Set(), AGENT_IMAGES_KEPT_MS)
  sweepImages(imagesDir(Kind.Comment), new Set(), AGENT_IMAGES_KEPT_MS)
  sweepImages(IMAGES_DIR, new Set(todos.flatMap(i => imagesOf(i).map(image => image.path))), IMAGES_KEPT_MS)
}

const serve = serving(WORKSPACE_API)
const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

export function imageRoutes(ctx: Context): Part {
  const routes = [
    serve('POST /v1/images', ({ query, bytes: data, type, answer }) => {
      const ext = own(TYPES, type)
      if (!ext) throw new Problem(415, 'not-an-image', t('desktop.api.notAnImage'))
      if (!data.length) throw new Problem(422, 'invalid', t('desktop.api.notAnImage'))
      const path = saveImage(data, ext, imagesDir(query.for))
      ctx.log.info('image saved', { path, bytes: data.length })
      return answer(201, { path })
    }),
  ]
  return { routes }
}
