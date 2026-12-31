import { t } from '../../core/text.ts'
import { DETAIL_MOST, MESSAGE_MOST, TITLE_MOST, URL_MOST, dropNote, isWebUrl, readNotes, writeNote } from './notes.ts'
import { ownsNote } from '../../server/caller.ts'
import type { Context } from '../../server/context.ts'
import { Problem, invalid, none, notFound, objectBody, ok, route, str } from '../../server/http.ts'
import { RouteScope } from '../../server/auth.ts'
import type { Part } from '../../server/module.ts'

const FIELDS = new Set(['title', 'message', 'detail', 'url'])

export function noteRoutes(ctx: Context, dismissed: (id: string) => void): Part {
  const routes = [
    route('POST', '/v1/notes', RouteScope.Propose, async req => {
      const o = objectBody(await req.body())
      for (const k of Object.keys(o)) if (!FIELDS.has(k)) throw invalid(k, `${k} is not a field of a note`)
      const field = (key: string, most: number, required: boolean) => {
        const v = str(o, key, { required }) ?? ''
        if (v.length > most) throw invalid(key, `${key} is at most ${most} characters`)
        return v
      }
      const title = field('title', TITLE_MOST, true)
      const message = field('message', MESSAGE_MOST, true)
      const detail = field('detail', DETAIL_MOST, false)
      const url = field('url', URL_MOST, false)
      if (url && !isWebUrl(url)) throw invalid('url', 'url is an http or https link')
      const a = req.caller
      if (!a) throw new Problem(403, 'unknown-caller', 'A note is made for the agent calling', 'Only the MCP server’s token names an agent')
      let note: ReturnType<typeof writeNote>
      try {
        note = writeNote(title, message, { session: a.id, pane: a.pane?.pane ?? '', pid: a.pid }, { detail, url })
      } catch (err) {
        ctx.log.error('note failed', { id: a.id, err })
        throw err
      }
      ctx.log.info('note written', { id: note.file, agent: a.id })
      ctx.publish()
      return { ...ok({ id: note.file, title: note.title, message: note.message, ...(note.detail ? { detail: note.detail } : {}), ...(note.url ? { url: note.url } : {}), at: note.at }, 201), headers: { location: `/v1/notes/${encodeURIComponent(note.file)}` } }
    }),

    route('DELETE', '/v1/notes/{noteId}', RouteScope.Act, req => {
      const id = req.params.noteId
      const note = readNotes().find(n => n.file === id)
      if (!note || (req.caller && !ownsNote(req.caller, note, ctx.agents()))) throw notFound(t('desktop.api.noteGone'))
      dropNote(note.file)
      dismissed(note.file)
      ctx.publish()
      return none()
    }),
  ]
  return { routes }
}
