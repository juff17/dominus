import { t } from '../core/text.ts'
import { dropNote, notified, readNotes } from '../services/inbox/items.ts'
import { type Snapshot, act, approves, markSeen, snapshot } from '../services/inbox/inbox.ts'
import type { AgentServices } from '../services/agents.ts'
import { ACTIONS } from '../services/inbox/rows.ts'
import { MESSAGE_MOST, TITLE_MOST, writeNote } from '../services/notes.ts'
import { ownsNote } from './caller.ts'
import type { Context } from './context.ts'
import { type Route, Problem, invalid, none, notFound, objectBody, ok, oneOf, route, str, strings } from './http.ts'

const LOCAL_ACTIONS = new Set(['go', 'review', 'edit'])


const CACHE_MS = 1000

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
    return { ...cached.value, items: notified(cached.value.items) }
  }
  return [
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
      if (!req.scopes.has('approve') && approves(action, id, ctx.agents())) throw new Problem(403, 'forbidden', "This token can't approve")
      if (!req.scopes.has('local') && LOCAL_ACTIONS.has(action)) throw new Problem(403, 'forbidden', "This token can't act on this desktop")
      const r = await act(action, id, ctx.agents(), svc.answer)
      forget()
      ctx.publish()
      return ok({ isOk: r.ok, message: r.message, shouldRaise: Boolean(r.raise), ...(r.layout ? { layout: r.layout } : {}) })
    }),

    route('POST', '/v1/notes', 'propose', async req => {
      const o = objectBody(await req.body())
      for (const k of Object.keys(o)) if (k !== 'title' && k !== 'message') throw invalid(k, `${k} is not a field of a note`)
      const field = (key: string, most: number) => {
        const v = str(o, key, { required: true }) ?? ''
        if (v.length > most) throw invalid(key, `${key} is at most ${most} characters`)
        return v
      }
      const title = field('title', TITLE_MOST)
      const message = field('message', MESSAGE_MOST)
      const a = req.caller
      if (!a) throw new Problem(403, 'unknown-caller', 'A note is made for the agent calling', "Only the MCP server's token names an agent")
      let note: ReturnType<typeof writeNote>
      try {
        note = writeNote(title, message, { session: a.id, pane: a.pane?.pane ?? '', pid: a.pid })
      } catch (err) {
        ctx.log.error('tray note failed', { id: a.id, err })
        throw err
      }
      ctx.log.info('tray note written', { id: note.file, agent: a.id })
      forget()
      ctx.publish()
      return { ...ok({ id: note.file, title: note.title, message: note.message, at: note.at }, 201), headers: { location: `/v1/notes/${encodeURIComponent(note.file)}` } }
    }),

    route('DELETE', '/v1/notes/{noteId}', 'act', req => {
      const id = req.params.noteId
      const note = readNotes().find(n => n.file === id)
      if (!note || (req.caller && !ownsNote(req.caller, note, ctx.agents()))) throw notFound(t('desktop.api.noteGone'))
      dropNote({ id: `n:${note.file}` })
      forget()
      ctx.publish()
      return none()
    }),
  ]
}
