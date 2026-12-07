// Diagrams an agent drew (the diagram pane's files) and images pasted into a
// prompt, a brief or a todo. A diagram's id is its picture's file name; its
// image is served as the PNG (or SVG) the pane drew.

import { realpathSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type { Agent } from '../agents/classify.ts'
import { imagesDir, saveImage, sweepImages } from '../core/images.ts'
import { readPlainBytes, readTextFile, writeAtomic } from '../core/json.ts'
import { filesVersion } from '../core/versions.ts'
import { TABS_SOCKET } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { IMAGES_DIR, IMAGES_KEPT_MS, imagesOf, load as loadTodos } from '../services/todos/store.ts'
import { type Diagram, type PaneState, askClose, closing, jobFile, idOf as modIdOf, paneFile, paneState, panesDir, takesCloses, withoutClosing, withoutDiagram } from '../services/diagrams.ts'
import type { Context } from './context.ts'
import { type Route, Problem, none, notFound, ok, route } from './http.ts'

// The agent's diagram file and what it lists, less those asked to close,
// which the mod takes on its next change; undefined for none.
function paneOf(a: Agent, ctx: Context): { file: string; state: PaneState } | undefined {
  const files = [a.jobId ? jobFile(panesDir(), a.jobId) : '', a.pane ? paneFile(panesDir(), TABS_SOCKET, a.pane.pane) : ''].filter(Boolean)
  for (const file of files) {
    const text = readTextFile(file)
    if (text === undefined) continue
    try {
      const s = paneState(JSON.parse(text))
      // The file names the session that drew them: one left by a session
      // that ended (a crash, a reboot that reused the pane's number) isn't
      // this agent's.
      if (s && typeof s.session === 'string' && s.session !== a.id) continue
      if (s) return { file, state: withoutClosing(s, closing(file)) }
    } catch (err) {
      ctx.log.warn('diagram file unreadable', { path: file, err })
    }
  }
  return undefined
}

const diagramsOf = (a: Agent, ctx: Context): Diagram[] => paneOf(a, ctx)?.state.diagrams ?? []

// An agent's pasted images are its prompt's, kept a month after; a todo's
// last while an item names them, and a day after it's gone.
const AGENT_IMAGES_KEPT_MS = 30 * 24 * 60 * 60 * 1000

// Removes the old pasted images, as dominusd starts.
export function sweepPasted(todos = loadTodos()): void {
  sweepImages(imagesDir('agent'), new Set(), AGENT_IMAGES_KEPT_MS)
  sweepImages(IMAGES_DIR, new Set(todos.flatMap(i => imagesOf(i).map(image => image.path))), IMAGES_KEPT_MS)
}

const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

// Each session's diagram file, which the mod rewrites as it adds and closes
// diagrams, and the closes asked for that it hasn't taken yet.
const paneVersions = (): string[] => {
  const dir = panesDir()
  // The panes folder is one a sandboxed agent can write: a .closed that is
  // a file, a dangling link or a folder it can't read names no closes,
  // rather than stop every agent's diagrams from changing.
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
    // Gone, or a folder that isn't there: nothing to serve.
    return false
  }
}

// A diagram's id is its picture's file name, which the mod gives each one
// once: an index would point at another diagram once one before it closed.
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
      return ok({ diagrams: list.map(d => ({ id: idOf(d), title: d.title, width: d.width, height: d.height })) })
    }),

    route('GET', '/v1/agents/{agentId}/diagrams/{diagramId}/image', 'read', req => {
      const d = diagramsOf(agent(req.params.agentId), ctx).find(x => idOf(x) === req.params.diagramId)
      if (!d) throw notFound(t('desktop.api.diagramGone'))
      // The pane file names the picture, and agents can write that folder:
      // only a PNG or SVG the mod drew, in its own folder, is served, never
      // a file elsewhere it names.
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

    // Closes a diagram: it leaves the session's list, here and in the pane,
    // and its picture stays on disk. A mod that takes
    // close requests is asked (services/diagrams.ts askClose); an older
    // one's pane file is rewritten without it, which the mod follows on its
    // next change.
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

    // The bytes of one image; where it was saved comes back, for a prompt's
    // images list.
    route('POST', '/v1/images', 'act', async req => {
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
