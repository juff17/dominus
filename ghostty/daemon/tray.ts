// The KDE tray's rows and buttons, from the same code its widget runs
// (services/inbox/inbox.ts): the list of rows, marking them seen, and a button's
// action on one. Notes from agents are dismissed here too.

import { readState } from '../agents/client.ts'
import { t } from '../core/text.ts'
import { dropNote, readNotes } from '../services/inbox/items.ts'
import { act, markSeen, snapshot } from '../services/inbox/inbox.ts'
import type { Context } from './context.ts'
import { type Route, none, notFound, objectBody, ok, oneOf, route, str, strings } from './http.ts'

const ACTIONS = ['allow', 'deny', 'go', 'dismiss', 'skip', 'post', 'push', 'run', 'approve', 'retry', 'move', 'again', 'review', 'edit'] as const

export function trayRoutes(ctx: Context): Route[] {
  // The tray reads agentd's own file; dominusd has the same state in hand.
  const state = () => readState()
  return [
    route('GET', '/v1/tray', () => ok(snapshot(state()))),

    route('POST', '/v1/tray/seen', async req => {
      const ids = strings(objectBody(await req.body()), 'itemIds') ?? []
      return ok({ count: markSeen(ids, ctx.agents()) })
    }),

    route('POST', '/v1/tray/act', async req => {
      const o = objectBody(await req.body())
      const action = oneOf(o, 'action', ACTIONS, true) ?? ''
      const id = str(o, 'itemId', { required: true }) ?? ''
      const r = await act(action, id, ctx.agents())
      ctx.publish()
      return ok({ isOk: r.ok, message: r.message, ...(r.layout ? { layout: r.layout } : {}) })
    }),

    route('DELETE', '/v1/notes/{noteId}', req => {
      const id = decodeURIComponent(req.params.noteId)
      const note = readNotes().find(n => n.file === id)
      if (!note) throw notFound(t('desktop.api.noteGone'))
      dropNote({ id: `n:${note.file}` })
      ctx.publish()
      return none()
    }),
  ]
}
