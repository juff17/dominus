// The KDE tray's rows and buttons (services/inbox/inbox.ts), which the
// widget reads through tray/tray.ts: the list of rows, marking them seen, and
// a button's action on one. Notes from agents are dismissed here too.

import { t } from '../core/text.ts'
import { dropNote, notified, readNotes } from '../services/inbox/items.ts'
import { type Snapshot, act, approves, markSeen, snapshot } from '../services/inbox/inbox.ts'
import type { AgentServices } from '../services/agents.ts'
import { ACTIONS } from '../services/inbox/rows.ts'
import type { Context } from './context.ts'
import { type Route, Problem, none, notFound, objectBody, ok, oneOf, route, str, strings } from './http.ts'

// What a token needs the local scope for, as the agents routes do.
const LOCAL_ACTIONS = new Set(['go', 'review', 'edit'])


// The widget asks every few seconds, often from more than one panel: the
// rows are read again only once the agents changed, a row was acted on, or
// a second has passed, for the proposals and notes that change on disk.
const CACHE_MS = 1000

// `svc` is the agent services the agents routes use: one set of answer
// guards, whichever client presses.
export function trayRoutes(ctx: Context, svc: Pick<AgentServices, 'answer'>): Route[] {
  let cached: { at: number; made: number; value: Snapshot } | null = null
  const forget = () => {
    cached = null
  }
  const tray = (): Snapshot => {
    const state = ctx.state()
    const at = state?.at ?? 0
    const now = Date.now()
    if (!cached || cached.at !== at || now - cached.made >= CACHE_MS) cached = { at, made: now, value: snapshot(state, ctx.steppedAt(), false) }
    // Claimed per call, not cached: of two widgets asking in one second,
    // only the first pops up and chimes for a new row.
    return { ...cached.value, items: notified(cached.value.items) }
  }
  return [
    // Before the watch's first look there are no rows to give: an empty list
    // would read as "all quiet" and drop the ones the widget shows, so it's
    // refused, and the widget keeps them and says it's not updating.
    route('GET', '/v1/tray', 'read', () => {
      if (!ctx.state()) throw new Problem(503, 'starting', t('tray.stale.starting'))
      return ok(tray())
    }),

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
      // Going to an agent or opening a popup acts on this desktop, as
      // POST /v1/agents/{id}/go does: the same scope.
      if (!req.scopes.has('local') && LOCAL_ACTIONS.has(action)) throw new Problem(403, 'forbidden', "This token can't act on this desktop")
      const r = await act(action, id, ctx.agents(), svc.answer)
      forget()
      ctx.publish()
      return ok({ isOk: r.ok, message: r.message, shouldRaise: Boolean(r.raise), ...(r.layout ? { layout: r.layout } : {}) })
    }),

    route('DELETE', '/v1/notes/{noteId}', 'act', req => {
      const id = req.params.noteId
      const note = readNotes().find(n => n.file === id)
      if (!note) throw notFound(t('desktop.api.noteGone'))
      dropNote({ id: `n:${note.file}` })
      forget()
      ctx.publish()
      return none()
    }),
  ]
}
