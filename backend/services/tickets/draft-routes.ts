
import type { Agent } from '../../agents/classify.ts'
import { mainCheckoutOf } from '../../agents/main-checkout.ts'
import { Kind, imagesDir } from '../../core/images.ts'
import { errorMessage } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { expandHome } from '../../core/paths.ts'
import type { DraftsService, Written } from './draft-service.ts'
import { DRAFT_ID, DraftRefused, DraftState, current } from './drafts.ts'
import { isCustomId } from '../../clients/jira/field-values.ts'
import type { Context } from '../../server/context.ts'
import { Why } from '../../clients/jira/tracker.ts'
import type { Body } from '../../server/endpoint.ts'
import { Problem, conflict, invalid, none, notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { Tone } from '../../core/result.ts'
import { picture, typeOf } from '../../core/pictures.ts'
import { type Part, resource } from '../../server/module.ts'
import { noteReady } from './open-drafts.ts'
import { DRAFT_API, type TicketDraftFields } from './drafts-api.ts'

const serve = serving(DRAFT_API)

const REFUSED: Record<string, number> = { 'not-found': 404, 'not-yours': 403, stale: 409, filed: 409, filing: 409, writing: 409, invalid: 422, 'not-set-up': 422 }

function problemOf(err: unknown): never {
  if (err instanceof DraftRefused) throw new Problem(REFUSED[err.code] ?? 409, err.code, err.message)
  throw err
}

const draftId = (id: string): string => {
  if (!DRAFT_ID.test(id)) throw notFound(`no draft ${id}`)
  return id
}

const known = (fields: TicketDraftFields): TicketDraftFields => {
  if (!Object.keys(fields.custom ?? {}).every(isCustomId)) throw invalid('fields.custom', 'custom is { field id: value }')
  return fields
}

const notAgent = (caller: Agent | null): void => {
  if (caller) throw new Problem(403, 'forbidden', 'Only the user changes a draft this way: the writer saves with save_ticket_draft')
}

type Saving = Body<(typeof DRAFT_API)['POST /v1/tickets/session-drafts']>
const writtenOf = ({ title, body, fields, why }: Omit<Saving, 'repo'>): Omit<Written, 'repo'> => ({ title, body, ...(fields ? { fields: known(fields) } : {}), ...(why ? { why } : {}) })

export function draftRoutes(ctx: Context, d: DraftsService): Part {
  const resources = [
    resource('drafts', () => new Map(d.list().map(x => [x.id, [x.state, x.version, x.updatedAt, x.writer.state, x.writer.agentId, x.isUnseen].join(' ')]))),
  ]
  const ticketImages = imagesDir(Kind.Ticket)
  const act = async <T>(fn: () => T): Promise<T> => {
    try {
      const r = fn()
      ctx.publish()
      return r
    } catch (err) {
      return problemOf(err)
    }
  }

  const routes = [
    serve('GET /v1/tickets/drafts', ({ caller, answer }) => {
      if (caller) throw new Problem(403, 'forbidden', 'A writer reads its own draft with get_ticket_draft')
      return answer(200, { drafts: d.list(), unseen: d.unseen() })
    }),

    serve('GET /v1/tickets/fields', async ({ query: { fresh, all, draftId: asked }, caller, answer }) => {
      if (asked !== undefined && caller && !d.owns(draftId(asked), caller)) throw notFound(`no draft ${asked} of yours`)
      const id = asked === undefined ? caller && d.writtenBy(caller) : draftId(asked)
      const r = await d.fields(fresh, id || '').catch(problemOf)
      if (!r.ok) throw r.why === Why.Missing ? new Problem(422, 'not-set-up', r.err) : conflict('tracker-failed', r.err)
      if (all) return answer(200, r.value)
      return answer(200, { ...r.value, types: r.value.types.map(t => ({ ...t, fields: t.fields.filter(f => !f.isExtra) })) })
    }),

    serve('POST /v1/tickets/drafts', async ({ body: { ask, skill, repo, images, sprint }, caller, answer }) => {
      notAgent(caller)
      const bad = images.find(p => !p.startsWith(`${ticketImages}/`))
      if (bad) throw invalid('images', `${bad} wasn’t pasted for a ticket`)
      const r = await d.create({ ask, skill: skill || undefined, repo: repo ? expandHome(repo) : '', images, sprint: sprint || undefined })
      ctx.publish()
      if (!r.ok) throw conflict('not-started', r.err)
      return answer(201, d.view(r.value))
    }),

    serve('POST /v1/tickets/session-drafts', ({ body: { repo: asked, ...written }, caller, answer }) => {
      if (!caller) throw new Problem(403, 'unknown-caller', 'Only a session writes a draft this way', 'Only the MCP server’s token names an agent')
      const repo = asked ? expandHome(asked) : (mainCheckoutOf(caller.cwd) ?? '')
      return act(() => {
        const made = d.createFromSession(caller, { ...writtenOf(written), repo })
        noteReady(ctx, made, caller)
        return answer(201, { id: made.id, version: current(made)?.n ?? 0, state: made.state })
      })
    }),

    serve('GET /v1/tickets/drafts/{draftId}', ({ params, caller, answer }) => {
      const id = draftId(params.draftId)
      try {
        if (caller && !d.owns(id, caller)) throw notFound(`no draft ${id} of yours`)
        if (caller) d.writerRead(id)
        return answer(200, d.view(d.get(id)))
      } catch (err) {
        return problemOf(err)
      }
    }),

    serve('GET /v1/tickets/drafts/{draftId}/images/{n}', ({ params, caller }) => {
      notAgent(caller)
      const id = draftId(params.draftId)
      const n = /^\d{1,3}$/.test(params.n) ? Number(params.n) : -1
      const path = (() => {
        try {
          return d.get(id).images[n]
        } catch (err) {
          return problemOf(err)
        }
      })()
      if (!path) throw notFound(`no image ${params.n} on draft ${id}`)
      try {
        const bytes = picture(path, process.env)
        return { status: 200, bytes, type: typeOf(bytes) }
      } catch (err) {
        ctx.log.warn('draft image refused', { id, path, err: errorMessage(err) })
        throw notFound(`couldn’t read image ${params.n} of draft ${id}: ${errorMessage(err)}`)
      }
    }),

    serve('GET /v1/tickets/drafts/{draftId}/versions/{n}', ({ params, caller, answer }) => {
      notAgent(caller)
      const id = draftId(params.draftId)
      const n = /^\d{1,4}$/.test(params.n) ? Number(params.n) : -1
      try {
        const v = d.get(id).versions.find(x => x.n === n)
        if (!v) throw notFound(`no v${params.n} of draft ${id}`)
        return answer(200, { n: v.n, by: v.by, at: v.at, why: v.why ?? '', title: v.title, body: v.body })
      } catch (err) {
        return problemOf(err)
      }
    }),

    serve('PUT /v1/tickets/drafts/{draftId}', ({ params, body, caller, answer }) => {
      notAgent(caller)
      const id = draftId(params.draftId)
      if (body.fields) known(body.fields)
      return act(() => answer(200, d.view(d.edit(id, body))))
    }),

    serve('POST /v1/tickets/drafts/{draftId}/versions', ({ params, body: { version, answering, reply, ...written }, caller, answer }) => {
      const id = draftId(params.draftId)
      if (!caller) throw new Problem(403, 'unknown-caller', 'Only the draft writer saves a version', 'Only the MCP server’s token names an agent')
      return act(() => {
        const was = d.get(id).state
        const saved = d.saveFromAgent(id, caller, { ...writtenOf(written), version, ...(answering ? { answering } : {}), ...(reply ? { reply } : {}) })
        if (saved.state === DraftState.Ready && was !== DraftState.Ready) noteReady(ctx, saved, caller)
        const v = d.view(saved)
        return answer(201, { id: v.id, version: v.version, state: v.state, openNotes: v.notes.filter(n => !n.answered).length })
      })
    }),

    serve('POST /v1/tickets/drafts/{draftId}/notes', ({ params, body: { text, quote, replyTo, version }, caller, isWaiting }) => {
      notAgent(caller)
      const id = draftId(params.draftId)
      return ctx.act({ isWaiting }, 'draft note', { id }, async () => {
        try {
          const r = await d.note(id, { text, quote: quote || undefined, replyTo: replyTo || undefined, version })
          return r.ok ? { isOk: true, message: 'Sent to the writer' } : { isOk: true, tone: Tone.Warn, message: t('tickets.notes.noteKept', { err: r.err }) }
        } catch (err) {
          if (err instanceof DraftRefused) return { isOk: false, message: err.message }
          throw err
        }
      })
    }),

    serve('POST /v1/tickets/drafts/{draftId}/file', ({ params, body: { version }, caller, isWaiting }) => {
      notAgent(caller)
      const id = draftId(params.draftId)
      return ctx.act({ isWaiting }, 'file draft', { id, version }, async () => {
        try {
          const r = await d.file(id, version)
          if (!r.ok) return { isOk: false, tone: Tone.Bad, message: r.err }
          const { key, warnings } = r.value.filed ?? {}
          return warnings ? { isOk: true, tone: Tone.Warn, message: `Submitted as ${key}, but ${warnings.join(', and ')}` } : { isOk: true, message: `Submitted as ${key}` }
        } catch (err) {
          if (err instanceof DraftRefused) return { isOk: false, tone: Tone.Bad, message: err.message }
          throw err
        }
      })
    }),

    serve('PUT /v1/tickets/drafts/{draftId}/marks', ({ params, caller }) => {
      notAgent(caller)
      const id = draftId(params.draftId)
      return act(() => {
        d.markSeen(id)
        return none()
      })
    }),

    serve('DELETE /v1/tickets/drafts/{draftId}', ({ params, caller }) => {
      notAgent(caller)
      const id = draftId(params.draftId)
      return act(() => {
        d.discard(id)
        return none()
      })
    }),
  ]
  return { routes, resources }
}
