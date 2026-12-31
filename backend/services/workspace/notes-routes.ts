import { t } from '../../core/text.ts'
import { dropNote, isWebUrl, readNotes, writeNote } from './notes.ts'
import { ownsNote } from '../../server/caller.ts'
import type { Context } from '../../server/context.ts'
import { invalid, none, notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { WORKSPACE_API } from './api.ts'
import type { Part } from '../../server/module.ts'

const serve = serving(WORKSPACE_API)

export function noteRoutes(ctx: Context, dismissed: (id: string) => void): Part {
  const routes = [
    serve('POST /v1/notes', ({ caller: a, body: { title, message, detail, url }, answer }) => {
      if (url && !isWebUrl(url)) throw invalid('url', 'url is an http or https link')
      let note: ReturnType<typeof writeNote>
      try {
        note = writeNote(title, message, { session: a.id, pane: a.pane?.pane ?? '', pid: a.pid }, { detail, url })
      } catch (err) {
        ctx.log.error('note failed', { id: a.id, err })
        throw err
      }
      ctx.log.info('note written', { id: note.file, agent: a.id })
      ctx.publish()
      const { detail: more, url: link } = note
      return answer(201, { id: note.file, title: note.title, message: note.message, ...(more ? { detail: more } : {}), ...(link ? { url: link } : {}), at: note.at }, { location: `/v1/notes/${encodeURIComponent(note.file)}` })
    }),

    serve('POST /v1/watched/notes', ({ body: { title, message, detail, url, isKept, id, ...to } }) => {
      const note = writeNote(title, message, to, { detail, url, isKept, id })
      ctx.log.info('watcher note written', { id: note.file, session: to.session })
      ctx.publish()
      return none()
    }),

    serve('DELETE /v1/notes/{noteId}', ({ params: { noteId: id }, caller }) => {
      const note = readNotes().find(n => n.file === id)
      if (!note || (caller && !ownsNote(caller, note, ctx.agents()))) throw notFound(t('desktop.api.noteGone'))
      dropNote(note.file)
      dismissed(note.file)
      ctx.publish()
      return none()
    }),
  ]
  return { routes }
}
