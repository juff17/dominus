import { own } from '../../core/own.ts'
import { Kind, imagesDir, saveImage, sweepImages } from '../../core/images.ts'
import { t } from '../../core/text.ts'
import { IMAGES_DIR, IMAGES_KEPT_MS, imagesOf, load as loadTodos } from './todos/store.ts'
import type { Context } from '../../server/context.ts'
import { Problem, ok, oneOf, route } from '../../server/http.ts'
import { RouteScope } from '../../server/auth.ts'
import type { Part } from '../../server/module.ts'

const AGENT_IMAGES_KEPT_MS = 30 * 24 * 60 * 60 * 1000

export function sweepPasted(todos = loadTodos()): void {
  sweepImages(imagesDir(Kind.Agent), new Set(), AGENT_IMAGES_KEPT_MS)
  sweepImages(imagesDir(Kind.Comment), new Set(), AGENT_IMAGES_KEPT_MS)
  sweepImages(IMAGES_DIR, new Set(todos.flatMap(i => imagesOf(i).map(image => image.path))), IMAGES_KEPT_MS)
}

const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

export function imageRoutes(ctx: Context): Part {
  const routes = [
    route('POST', '/v1/images', RouteScope.Act, async req => {
      const type = String(req.headers['content-type'] ?? '').split(';')[0].trim()
      const ext = own(TYPES, type)
      if (!ext) throw new Problem(415, 'not-an-image', t('desktop.api.notAnImage'))
      const data = await req.raw()
      if (!data.length) throw new Problem(422, 'invalid', t('desktop.api.notAnImage'))
      const kind = oneOf({ for: req.query.get('for') }, 'for', Object.values(Kind)) ?? Kind.Agent
      const path = saveImage(data, ext, imagesDir(kind))
      ctx.log.info('image saved', { path, bytes: data.length })
      return ok({ path }, 201)
    }),
  ]
  return { routes }
}
