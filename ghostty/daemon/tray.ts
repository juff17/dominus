// The KDE tray's rows and buttons (services/inbox/inbox.ts), which the
// widget reads through tray/tray.ts: the list of rows, marking them seen, and
// a button's action on one. Notes from agents are dismissed here too.

import { t } from '../core/text.ts'
import { dropNote, readNotes } from '../services/inbox/items.ts'
import { type Snapshot, act, approves, markSeen, snapshot } from '../services/inbox/inbox.ts'
import type { Context } from './context.ts'
import { type Route, Problem, none, notFound, objectBody, ok, oneOf, route, str, strings } from './http.ts'

const ACTIONS = ['allow', 'deny', 'go', 'dismiss', 'skip', 'post', 'push', 'run', 'approve', 'retry', 'move', 'again', 'review', 'edit'] as const

// The widget asks every few seconds, often from more than one panel: the
// rows are read again only once the agents changed, a row was acted on, or
// a second has passed, for the proposals and notes that change on disk.
const CACHE_MS = 1000

export function trayRoutes(ctx: Context): Route[] {
  let cached: { at: number; made: number; value: Snapshot } | null = null
  const forget = () => {
    cached = null
  }
  const tray = (): Snapshot => {
    const state = ctx.state()
    const at = state?.at ?? 0
    const now = Date.now()
    if (cached && cached.at === at && now - cached.made < CACHE_MS) return cached.value
    cached = { at, made: now, value: snapshot(state, ctx.steppedAt()) }
    return cached.value
  }
  return [
    route('GET', '/v1/tray', 'read', () => ok(tray())),

    route('POST', '/v1/tray/seen', 'act', async req => {
      const ids = strings(objectBody(await req.body()), 'itemIds') ?? []
      forget()
      return ok({ count: markSeen(ids, ctx.agents()) })
    }),

    route('POST', '/v1/tray/act', 'act', async req => {
      const o = objectBody(await req.body())
      const action = oneOf(o, 'action', ACTIONS, true) ?? ''
      const id = str(o, 'itemId', { required: true }) ?? ''
      // Answering a prompt, or approving, turning down or dismissing a
      // proposal, goes out under your name.
      if (!req.scopes.has('approve') && approves(action, id, ctx.agents())) throw new Problem(403, 'forbidden', "This token can't approve")
      const r = await act(action, id, ctx.agents())
      forget()
      ctx.publish()
      return ok({ isOk: r.ok, message: r.message, shouldRaise: Boolean(r.raise), ...(r.layout ? { layout: r.layout } : {}) })
    }),

    route('DELETE', '/v1/notes/{noteId}', 'act', req => {
      const id = decodeURIComponent(req.params.noteId)
      const note = readNotes().find(n => n.file === id)
      if (!note) throw notFound(t('desktop.api.noteGone'))
      dropNote({ id: `n:${note.file}` })
      forget()
      ctx.publish()
      return none()
    }),
  ]
}
