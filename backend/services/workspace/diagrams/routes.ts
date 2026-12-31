import { realpathSync, unlinkSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import type { Agent } from '../../../agents/classify.ts'
import type { History } from '../../../agents/history.ts'
import { file } from '../../../core/contract.ts'
import { readPlainBytes, readTextFile, writeAtomic } from '../../../core/json.ts'
import { type Logger, errCode, errorMessage, warnOnce } from '../../../core/log.ts'
import { TABS_SOCKET } from '../../../core/paths.ts'
import { t } from '../../../core/text.ts'
import { fileVersion, filesVersion } from '../../../core/versions.ts'
import { type DiagramStore, diagramStore } from './store.ts'
import { type Diagram, type DiagramSource, type PaneState, askClose, closing, idOf, isEndedFile, jobFile, paneFile, paneState, panesDir, pictureId, sourceOf, takesCloses, withoutClosing, withoutDiagram } from './diagrams.ts'
import { load as settings } from '../../../settings/settings.ts'
import type { Context } from '../../../server/context.ts'
import { none, notFound, ok, route } from '../../../server/http.ts'
import { RouteScope } from '../../../server/auth.ts'
import { type Part, resource } from '../../../server/module.ts'

export const CLOSED_FOR_MS = 10 * 60_000

export type Diagrams = { store: DiagramStore; past: Pick<History, 'find' | 'version'>; removesOnClose: () => boolean; sync: () => void }

type DiagramsOptions = { store?: DiagramStore; removesOnClose?: () => boolean; now?: () => number }

type Pane = { file: string; state: PaneState }
type Shown = { id: string; title: string; width: number; height: number; source: DiagramSource | undefined; path: string }

const filesOf = (a: Agent): string[] => [a.jobId ? jobFile(panesDir(), a.jobId) : '', a.pane ? paneFile(panesDir(), TABS_SOCKET, a.pane.pane) : ''].filter(Boolean)

function readPane(path: string, log: Context['log']): PaneState | undefined {
  const text = readTextFile(path)
  if (text === undefined) return undefined
  try {
    const s = paneState(JSON.parse(text))
    return s && withoutClosing(s, closing(path))
  } catch (err) {
    log.warn('diagram file unreadable', { path, err })
    return undefined
  }
}

const sessionOf = (s: PaneState): string => (typeof s.session === 'string' ? s.session : '')

function paneOf(a: Agent, log: Context['log']): Pane | undefined {
  for (const path of filesOf(a)) {
    const state = readPane(path, log)
    if (state && (typeof state.session !== 'string' || state.session === a.id)) return { file: path, state }
  }
  return undefined
}

const paneVersions = (log: Logger): string[] => {
  const dir = panesDir()
  const closes = filesVersion(dir, name => name.endsWith('.closed')).flatMap(entry => {
    const name = entry.slice(0, entry.indexOf('@'))
    try {
      return filesVersion(join(dir, name)).map(f => `${name}/${f}`)
    } catch (err) {
      warnOnce(log, 'diagram closes unreadable', err, { path: join(dir, name) })
      return [`${name}/?`]
    }
  })
  return [...filesVersion(dir, name => name.endsWith('.json')), ...closes]
}

function isDrawn(path: string, log: Logger): boolean {
  if (!['.png', '.svg'].includes(extname(path))) return false
  try {
    return dirname(realpathSync(path)) === realpathSync(dirname(panesDir()))
  } catch (err) {
    warnOnce(log, 'diagram path not resolved', err, { path })
    return false
  }
}

const drawnReader =
  (log: Logger) =>
  (path: string): Buffer => {
    if (!isDrawn(path, log)) throw new Error('not a picture the mod drew')
    return readPlainBytes(path)
  }

export function openDiagrams(ctx: Pick<Context, 'log' | 'agent' | 'agents' | 'state'>, past: Diagrams['past'], o: DiagramsOptions = {}): Diagrams {
  const store = o.store ?? diagramStore({ dir: file('diagrams'), log: ctx.log })
  const removesOnClose = o.removesOnClose ?? (() => settings()['diagrams.removeOnClose'])
  const now = o.now ?? Date.now
  const readDrawn = drawnReader(ctx.log)
  const taken = new Map<string, string>()
  const closedAt = new Map<string, number>()
  let was: unknown

  function takeFiles(): void {
    const dir = panesDir()
    const names = new Set<string>()
    for (const entry of filesVersion(dir, n => n.endsWith('.json'))) {
      const name = entry.slice(0, entry.lastIndexOf('@'))
      names.add(name)
      if (taken.get(name) === entry) continue
      const path = join(dir, name)
      const state = readPane(path, ctx.log)
      if (state?.diagrams.length) {
        const session = sessionOf(state) || ctx.agents().find(a => filesOf(a).includes(path))?.id
        if (!session) continue
        try {
          store.add(session, ctx.agent(session)?.title ?? '', state.diagrams, readDrawn)
        } catch (err) {
          warnOnce(ctx.log, 'session diagrams not kept', err, { claude_session: session })
          continue
        }
      }
      taken.set(name, `${name}@${fileVersion(path)}` === entry ? entry : '')
      if (state && isEndedFile(name)) dropEnded(path)
    }
    for (const name of taken.keys()) if (!names.has(name)) taken.delete(name)
  }

  function dropEnded(path: string): void {
    try {
      unlinkSync(path)
    } catch (err) {
      if (errCode(err) !== 'ENOENT') ctx.log.warn('ended diagram file not removed', { path, err: errorMessage(err) })
    }
  }

  function dropClosed(): void {
    if (!removesOnClose() || !ctx.state()) {
      closedAt.clear()
      return
    }
    for (const s of store.sessions()) {
      if (ctx.agent(s.id)) {
        closedAt.delete(s.id)
        continue
      }
      const since = closedAt.get(s.id)
      if (since === undefined) closedAt.set(s.id, now())
      else if (now() - since >= CLOSED_FOR_MS) {
        store.remove(s.id, s.diagrams.map(d => d.id))
        closedAt.delete(s.id)
        ctx.log.info('closed session diagrams removed', { claude_session: s.id, n: s.diagrams.length })
      }
    }
  }

  return {
    store,
    past,
    removesOnClose,
    sync: () => {
      try {
        takeFiles()
        if (was !== ctx.state()) {
          for (const a of ctx.agents()) store.rename(a.id, a.title)
          was = ctx.state()
        }
        dropClosed()
      } catch (err) {
        warnOnce(ctx.log, 'diagrams not kept', err)
      }
    },
  }
}

export function diagramRoutes(ctx: Context, d: Diagrams): Part {
  const { store, past, removesOnClose } = d
  const onBoard = () => ctx.agents().map(a => a.id)
  const versions = () => [paneVersions(ctx.log), store.version(), removesOnClose()]
  const resources = [
    resource('/v1/agents/*/diagrams', versions),
    resource('/v1/diagrams', () => [versions(), onBoard(), past.version()]),
  ]
  const keptIn = (session: string): Shown[] =>
    (store.session(session)?.diagrams ?? []).map(k => ({ id: k.id, title: k.title, width: k.width, height: k.height, source: k.kind && k.source ? { kind: k.kind, source: k.source } : undefined, path: store.picture(session, k) ?? '' }))

  const liveIn = (a: Agent): Shown[] =>
    (paneOf(a, ctx.log)?.state.diagrams ?? []).map((x: Diagram) => ({ id: pictureId(x), title: x.title, width: x.width, height: x.height, source: sourceOf(x), path: isDrawn(x.file, ctx.log) ? x.file : '' })).filter(x => !store.isRemoved(x.id))

  const shownIn = (session: string): Shown[] => {
    const a = ctx.agent(session)
    if (!a) return removesOnClose() ? [] : keptIn(session)
    const kept = keptIn(session)
    const ids = new Set(kept.map(x => x.id))
    return [...kept, ...liveIn(a).filter(x => !ids.has(x.id))]
  }

  const listed = (x: Shown) => ({ id: x.id, title: x.title, width: x.width, height: x.height, kind: x.source?.kind, path: x.path })

  const need = (params: Record<string, string>): Shown => {
    const { agentId = '', diagramId } = params
    const shown = shownIn(agentId)
    if (!shown.length && !ctx.agent(agentId)) throw notFound(t('desktop.api.agentGone'))
    const x = shown.find(s => s.id === diagramId)
    if (!x) throw notFound(t('desktop.api.diagramGone'))
    return x
  }

  const routes = [
    route('GET', '/v1/diagrams', RouteScope.Read, () => {
      const open = [...new Set(onBoard())].map(id => ({ id, title: ctx.agent(id)?.title ?? '', isOpen: true, isInHistory: false, diagrams: shownIn(id) }))
      const board = new Set(onBoard())
      const closed = (removesOnClose() ? [] : store.sessions())
        .filter(s => !board.has(s.id))
        .sort((a, b) => Math.max(...b.diagrams.map(x => x.at)) - Math.max(...a.diagrams.map(x => x.at)))
        .map(s => {
          const p = past.find(s.id, board)
          return { id: s.id, title: p?.title || s.title || t('desktop.api.closedSession'), isOpen: false, isInHistory: !!p, diagrams: shownIn(s.id) }
        })
      return ok({ sessions: [...open, ...closed].filter(s => s.diagrams.length).map(s => ({ ...s, diagrams: s.diagrams.map(listed) })) })
    }),

    route('GET', '/v1/agents/{agentId}/diagrams', RouteScope.Read, req => {
      const id = req.params.agentId
      const shown = shownIn(id)
      if (!shown.length && !ctx.agent(id)) throw notFound(t('desktop.api.agentGone'))
      return ok({ diagrams: shown.map(listed) })
    }),

    route('GET', '/v1/agents/{agentId}/diagrams/{diagramId}/source', RouteScope.Read, req => {
      const { source } = need(req.params)
      if (!source) throw notFound(t('desktop.api.diagramGone'))
      return ok(source)
    }),

    route('GET', '/v1/agents/{agentId}/diagrams/{diagramId}/image', RouteScope.Read, req => {
      const x = need(req.params)
      if (!x.path) {
        ctx.log.warn('diagram image refused', { id: x.id })
        throw notFound(t('desktop.api.diagramGone'))
      }
      let bytes: Buffer
      try {
        bytes = readPlainBytes(x.path)
      } catch (err) {
        ctx.log.warn('diagram image unreadable', { path: x.path, err })
        throw notFound(t('desktop.api.diagramGone'))
      }
      return { status: 200, bytes, type: extname(x.path) === '.svg' ? 'image/svg+xml' : 'image/png' }
    }),

    route('DELETE', '/v1/agents/{agentId}/diagrams/{diagramId}', RouteScope.Act, req => {
      const { id } = need(req.params)
      const session = req.params.agentId
      store.remove(session, [id])
      const a = ctx.agent(session)
      const pane = a && paneOf(a, ctx.log)
      const drawn = pane?.state.diagrams.find(x => pictureId(x) === id)
      if (pane && drawn) tellMod(pane, drawn)
      ctx.log.info('diagram removed', { id, agent: session })
      return none()
    }),
  ]
  return { routes, resources }
}

function tellMod(pane: Pane, d: Diagram): void {
  const asked = idOf(d)
  if (asked && takesCloses(pane.state)) {
    askClose(pane.file, asked)
    return
  }
  const next = withoutDiagram(pane.state, pictureId(d))
  if (next) writeAtomic(pane.file, JSON.stringify(next))
}
