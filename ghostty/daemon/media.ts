// Diagrams an agent drew (the diagram pane's files) and images pasted into a
// prompt, a brief or a todo. A diagram's id is its place in its agent's
// list; its image is served as the PNG the pane drew.

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import type { Agent } from '../agents/classify.ts'
import { imagesDir, saveImage } from '../core/images.ts'
import { readTextFile } from '../core/json.ts'
import { TABS_SOCKET } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { type Diagram, jobFile, paneFile, paneState } from '../viewer/diagrams/diagram.ts'
import type { Context } from './context.ts'
import { type Route, Problem, notFound, ok, route } from './http.ts'

export const panesDir = (env = process.env): string => `${env.XDG_CACHE_HOME || join(homedir(), '.cache')}/claude-diagram-pane/panes`

function diagramsOf(a: Agent, ctx: Context): Diagram[] {
  const files = [a.jobId ? jobFile(panesDir(), a.jobId) : '', a.pane ? paneFile(panesDir(), TABS_SOCKET, a.pane.pane) : ''].filter(Boolean)
  for (const f of files) {
    const text = readTextFile(f)
    if (text === undefined) continue
    try {
      const s = paneState(JSON.parse(text))
      if (s) return s.diagrams
    } catch (err) {
      ctx.log.warn('diagram file unreadable', { path: f, err })
    }
  }
  return []
}

const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

export function mediaRoutes(ctx: Context): Route[] {
  const agent = (id: string): Agent => {
    const a = ctx.agent(id)
    if (!a) throw notFound(t('desktop.api.agentGone'))
    return a
  }
  return [
    route('GET', '/v1/agents/{agentId}/diagrams', req => {
      const list = diagramsOf(agent(req.params.agentId), ctx)
      return ok({ diagrams: list.map((d, i) => ({ id: String(i), title: d.title, width: d.width, height: d.height })) })
    }),

    route('GET', '/v1/agents/{agentId}/diagrams/{diagramId}/image', req => {
      const d = diagramsOf(agent(req.params.agentId), ctx)[Number(req.params.diagramId)]
      if (!d) throw notFound(t('desktop.api.diagramGone'))
      let bytes: Buffer
      try {
        bytes = readFileSync(d.file)
      } catch (err) {
        ctx.log.warn('diagram image unreadable', { path: d.file, err })
        throw notFound(t('desktop.api.diagramGone'))
      }
      return { status: 200, bytes, type: extname(d.file) === '.svg' ? 'image/svg+xml' : 'image/png' }
    }),

    // The bytes of one image; where it was saved comes back, for a prompt's
    // images list.
    route('POST', '/v1/images', async req => {
      const type = String(req.headers['content-type'] ?? '').split(';')[0].trim()
      const ext = TYPES[type]
      if (!ext) throw new Problem(415, 'not-an-image', t('desktop.api.notAnImage'))
      const data = await req.raw()
      if (!data.length) throw new Problem(422, 'invalid', t('desktop.api.notAnImage'))
      const kind = req.query.get('for') === 'todo' ? 'todo' : 'agent'
      const path = saveImage(data, ext, imagesDir(kind))
      ctx.log.info('image saved', { path, bytes: data.length })
      return ok({ path }, 201)
    }),
  ]
}
