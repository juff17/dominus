import { realpathSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type { Agent } from '../agents/classify.ts'
import { imagesDir, saveImage, sweepImages } from '../core/images.ts'
import { readPlainBytes, readTextFile, writeAtomic } from '../core/json.ts'
import { filesVersion } from '../core/versions.ts'
import { TABS_SOCKET } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { IMAGES_DIR, IMAGES_KEPT_MS, imagesOf, load as loadTodos } from '../services/todos/store.ts'
import { type Diagram, type PaneState, askClose, closing, sourceOf, jobFile, idOf as modIdOf, paneFile, paneState, panesDir, takesCloses, withoutClosing, withoutDiagram } from '../services/diagrams.ts'
import type { Context } from './context.ts'
import { type Route, Problem, none, notFound, ok, route } from './http.ts'

function paneOf(a: Agent, ctx: Context): { file: string; state: PaneState } | undefined {
  const files = [a.jobId ? jobFile(panesDir(), a.jobId) : '', a.pane ? paneFile(panesDir(), TABS_SOCKET, a.pane.pane) : ''].filter(Boolean)
  for (const file of files) {
    const text = readTextFile(file)
    if (text === undefined) continue
    try {
      const s = paneState(JSON.parse(text))
      if (s && typeof s.session === 'string' && s.session !== a.id) continue
      if (s) return { file, state: withoutClosing(s, closing(file)) }
    } catch (err) {
      ctx.log.warn('diagram file unreadable', { path: file, err })
    }
  }
  return undefined
}

const diagramsOf = (a: Agent, ctx: Context): Diagram[] => paneOf(a, ctx)?.state.diagrams ?? []

const AGENT_IMAGES_KEPT_MS = 30 * 24 * 60 * 60 * 1000

export function sweepPasted(todos = loadTodos()): void {
  sweepImages(imagesDir('agent'), new Set(), AGENT_IMAGES_KEPT_MS)
  sweepImages(IMAGES_DIR, new Set(todos.flatMap(i => imagesOf(i).map(image => image.path))), IMAGES_KEPT_MS)
}

const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

const paneVersions = (): string[] => {
  const dir = panesDir()
  const closes = filesVersion(dir, name => name.endsWith('.closed')).flatMap(entry => {
    const name = entry.slice(0, entry.indexOf('@'))
    try {
      return filesVersion(join(dir, name)).map(f => `${name}/${f}`)
    } catch {
      return [`${name}/?`]
    }
  })
  return [...filesVersion(dir, name => name.endsWith('.json')), ...closes]
}

function isDrawn(file: string): boolean {
  if (!['.png', '.svg'].includes(extname(file))) return false
  try {
    return dirname(realpathSync(file)) === realpathSync(dirname(panesDir()))
  } catch {
    return false
  }
}

const idOf = (d: Diagram): string => basename(d.file, extname(d.file))

export function mediaRoutes(ctx: Context): Route[] {
  ctx.resource('/v1/agents/*/diagrams', paneVersions)
  const agent = (id: string): Agent => {
    const a = ctx.agent(id)
    if (!a) throw notFound(t('desktop.api.agentGone'))
    return a
  }
  return [
    route('GET', '/v1/agents/{agentId}/diagrams', 'read', req => {
      const list = diagramsOf(agent(req.params.agentId), ctx)
      return ok({ diagrams: list.map(d => ({ id: idOf(d), title: d.title, width: d.width, height: d.height, kind: sourceOf(d)?.kind })) })
    }),

    route('GET', '/v1/agents/{agentId}/diagrams/{diagramId}/source', 'read', req => {
      const d = diagramsOf(agent(req.params.agentId), ctx).find(x => idOf(x) === req.params.diagramId)
      const source = d && sourceOf(d)
      if (!source) throw notFound(t('desktop.api.diagramGone'))
      return ok(source)
    }),

    route('GET', '/v1/agents/{agentId}/diagrams/{diagramId}/image', 'read', req => {
      const d = diagramsOf(agent(req.params.agentId), ctx).find(x => idOf(x) === req.params.diagramId)
      if (!d) throw notFound(t('desktop.api.diagramGone'))
      if (!isDrawn(d.file)) {
        ctx.log.warn('diagram image refused', { path: d.file, id: req.params.diagramId })
        throw notFound(t('desktop.api.diagramGone'))
      }
      let bytes: Buffer
      try {
        bytes = readPlainBytes(d.file)
      } catch (err) {
        ctx.log.warn('diagram image unreadable', { path: d.file, err })
        throw notFound(t('desktop.api.diagramGone'))
      }
      return { status: 200, bytes, type: extname(d.file) === '.svg' ? 'image/svg+xml' : 'image/png' }
    }),

    route('DELETE', '/v1/agents/{agentId}/diagrams/{diagramId}', 'act', req => {
      const a = agent(req.params.agentId)
      const id = req.params.diagramId
      const pane = paneOf(a, ctx)
      const d = pane?.state.diagrams.find(x => idOf(x) === id)
      if (!pane || !d) throw notFound(t('desktop.api.diagramGone'))
      const asked = modIdOf(d)
      if (asked && takesCloses(pane.state)) askClose(pane.file, asked)
      else {
        const next = withoutDiagram(pane.state, id)
        if (!next) throw notFound(t('desktop.api.diagramGone'))
        writeAtomic(pane.file, JSON.stringify(next))
      }
      ctx.log.info('diagram closed', { id, agent: a.id, path: pane.file, asked: Boolean(asked && takesCloses(pane.state)) })
      return none()
    }),

    route('POST', '/v1/images', 'act', async req => {
      const type = String(req.headers['content-type'] ?? '').split(';')[0].trim()
      const ext = TYPES[type]
      if (!ext) throw new Problem(415, 'not-an-image', t('desktop.api.notAnImage'))
      const data = await req.raw()
      if (!data.length) throw new Problem(422, 'invalid', t('desktop.api.notAnImage'))
      const asked = req.query.get('for')
      const kind = asked === 'todo' || asked === 'ticket' ? asked : 'agent'
      const path = saveImage(data, ext, imagesDir(kind))
      ctx.log.info('image saved', { path, bytes: data.length })
      return ok({ path }, 201)
    }),
  ]
}
