// Diagrams an agent drew (the diagram pane's files) and images pasted into a
// prompt, a brief or a todo. A diagram's id is its picture's file name; its
// image is served as the PNG (or SVG) the pane drew.

import { readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type { Agent } from '../agents/classify.ts'
import { imagesDir, saveImage } from '../core/images.ts'
import { readTextFile } from '../core/json.ts'
import { filesVersion } from '../core/versions.ts'
import { TABS_SOCKET } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { type Diagram, closing, jobFile, paneFile, paneState, panesDir, withoutClosing } from '../services/diagrams.ts'
import type { Context } from './context.ts'
import { type Route, Problem, notFound, ok, route } from './http.ts'

function diagramsOf(a: Agent, ctx: Context): Diagram[] {
  const files = [a.jobId ? jobFile(panesDir(), a.jobId) : '', a.pane ? paneFile(panesDir(), TABS_SOCKET, a.pane.pane) : ''].filter(Boolean)
  for (const f of files) {
    const text = readTextFile(f)
    if (text === undefined) continue
    try {
      const s = paneState(JSON.parse(text))
      // The file names the session that drew them: one left by a session
      // that ended (a crash, a reboot that reused the pane's number) isn't
      // this agent's.
      if (s && typeof s.session === 'string' && s.session !== a.id) continue
      // Less those dv asked to close, which the mod takes on its next change.
      if (s) return withoutClosing(s, closing(f)).diagrams
    } catch (err) {
      ctx.log.warn('diagram file unreadable', { path: f, err })
    }
  }
  return []
}

const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }

// Each session's diagram file, which the mod rewrites as it adds and closes
// diagrams, and the closes dv asked for that it hasn't taken yet.
const paneVersions = (): string[] => {
  const dir = panesDir()
  const closes = filesVersion(dir, name => name.endsWith('.closed')).flatMap(entry => {
    const name = entry.slice(0, entry.indexOf('@'))
    return filesVersion(join(dir, name)).map(f => `${name}/${f}`)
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
        bytes = readFileSync(d.file)
      } catch (err) {
        ctx.log.warn('diagram image unreadable', { path: d.file, err })
        throw notFound(t('desktop.api.diagramGone'))
      }
      return { status: 200, bytes, type: extname(d.file) === '.svg' ? 'image/svg+xml' : 'image/png' }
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
