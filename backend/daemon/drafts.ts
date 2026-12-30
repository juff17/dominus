import { spawn } from 'node:child_process'
import { join } from 'node:path'

import { launch } from '../agents/launch.ts'
import { mainCheckoutOf } from '../agents/sandbox.ts'
import { type Agent, AgentState } from '../agents/classify.ts'
import { sandboxHostRefusal } from '../agents/sandbox-host.ts'
import { findTranscript } from '../agents/tail.ts'
import { Kind, imagesDir } from '../core/images.ts'
import { errorMessage } from '../core/log.ts'
import { t } from '../core/text.ts'
import { CLAUDE_DIR, JOBS_DIR, JOBS_SOCKET, claudeBin, expandHome } from '../core/paths.ts'
import { createHost } from '../agents/coders/host.ts'
import { tmuxOf } from '../core/tmux.ts'
import { run } from '../core/proc.ts'
import { installedSkills } from '../core/skills.ts'
import { closable } from '../services/agents.ts'
import { writeNote } from '../services/notes.ts'
import { nudge } from '../services/nudge.ts'
import { picture, typeOf } from '../services/proposals/pictures.ts'
import { BgWhatKind, startInBackground } from '../services/launch.ts'
import { closeFiledWriters } from '../services/tickets/filed-cleanup.ts'
import { type DraftsService, type Written, draftsService } from '../services/tickets/draft-service.ts'
import { DRAFT_ID, type Draft, type DraftFields, DraftRefused, DraftState, type DraftStore, NOTE_MOST, current, draftStore } from '../services/tickets/drafts.ts'
import { isCustomId } from '../services/tickets/field-values.ts'
import { ticketsDir } from '../services/tickets/ticket-world.ts'
import { defaultFolder, load as settings } from '../settings/settings.ts'
import { servicesOf } from './agents.ts'
import { openClients } from './clients.ts'
import type { Context } from './context.ts'
import { Why } from '../services/tickets/tracker.ts'
import { Problem, type Route, conflict, flag, invalid, none, notFound, objectBody, ok, route, str, strings } from './http.ts'
import type { Tickets } from './tickets.ts'
import { Tone } from '../services/result.ts'
import { RouteScope } from './auth.ts'

const CLOSE_TICK_MS = 2000
const NOTES_TICK_MS = 2000
const STOP_MS = 20_000

const agentsOf = (ctx: Context) => (ctx.state() ? ctx.agents() : null)

function watchFiled(ctx: Context, store: DraftStore): void {
  const svc = servicesOf(ctx)
  let busy = false
  setInterval(() => {
    if (busy) return
    busy = true
    closeFiledWriters({ store, settings, agents: () => agentsOf(ctx), closable, close: a => svc.close(a, ''), now: Date.now, log: ctx.log })
      .catch(err => ctx.log.error('ticket writers not closed', { err: errorMessage(err) }))
      .finally(() => {
        busy = false
      })
  }, CLOSE_TICK_MS).unref()
}

function watchNotes(ctx: Context, drafts: DraftsService): void {
  let busy = false
  setInterval(() => {
    if (busy) return
    busy = true
    drafts
      .wakeWriters()
      .catch(err => ctx.log.error('draft writers not woken', { err: errorMessage(err) }))
      .finally(() => {
        busy = false
      })
  }, NOTES_TICK_MS).unref()
}

export function openDrafts(ctx: Context, k: Tickets): DraftsService {
  const store = draftStore(join(ticketsDir(), 'drafts'))
  watchFiled(ctx, store)
  const { tabs: hostTmux } = tmuxOf({ log: ctx.log, run: args => run(args, { timeout: STOP_MS }), socket: JOBS_SOCKET })
  const host = createHost({ dir: JOBS_DIR, tmux: hostTmux, log: ctx.log })
  const clients = openClients(ctx.log)
  const drafts = draftsService({
    store,
    now: Date.now,
    agents: () => agentsOf(ctx),
    start: (spec, again, title) => startInBackground({ spawn, claude: claudeBin(), host, log: ctx.log, sandboxHost: sockets => sandboxHostRefusal(sockets) }, launch(spec), spec.cwd, { id: spec.id, kind: BgWhatKind.Agent, title, again, fields: { model: spec.model, effort: spec.effort } }),
    stop: jobId => (host.has(jobId) ? host.stop(jobId) : run([claudeBin(), 'stop', jobId], { timeout: STOP_MS })),
    tell: (a, prompt) => {
      const at = Date.now()
      const isMoving = (id: string): boolean => {
        const now = ctx.agent(id)
        return !!now && !now.stopped && (now.state === AgentState.Working || now.state === AgentState.Needs || now.since > at)
      }
      return nudge({ ...clients, isMoving }, a, prompt)
    },
    hasSession: (session, cwd) => findTranscript(join(CLAUDE_DIR, 'projects'), { sessionId: session, cwd }) !== null,
    writer: board => k.svc.writer(board),
    board: () => (k.m.board ? { id: k.m.board.id, name: k.m.board.name, sprint: k.m.board.sprint } : null),
    provider: 'jira',
    settings,
    folder: () => {
      const v = settings()
      return v['tickets.folder'] ? expandHome(v['tickets.folder']) : defaultFolder(v)
    },
    installed: skill => installedSkills().some(s => s.id === skill),
  })
  watchNotes(ctx, drafts)
  return drafts
}

const REFUSED: Record<string, number> = { 'not-found': 404, 'not-yours': 403, stale: 409, filed: 409, filing: 409, writing: 409, invalid: 422, 'not-set-up': 422 }

function problemOf(err: unknown): never {
  if (err instanceof DraftRefused) throw new Problem(REFUSED[err.code] ?? 409, err.code, err.message)
  throw err
}

const draftId = (id: string): string => {
  if (!DRAFT_ID.test(id)) throw notFound(`no draft ${id}`)
  return id
}

const customOf = (v: unknown): Record<string, string> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw invalid('fields.custom', 'custom is { field id: value }')
  const out: Record<string, string> = {}
  for (const [id, value] of Object.entries(v)) {
    if (!isCustomId(id) || typeof value !== 'string' || value.length > 5000) throw invalid('fields.custom', 'custom is { field id: value }')
    out[id] = value
  }
  return out
}

const fieldsOf = (o: Record<string, unknown>): DraftFields | undefined => {
  if (o.fields === undefined) return undefined
  const f = o.fields
  if (typeof f !== 'object' || f === null || Array.isArray(f)) throw invalid('fields', 'fields is { type, priority, components, labels, sprint, custom }')
  const r = f as Record<string, unknown>
  for (const key of Object.keys(r)) if (!['type', 'priority', 'components', 'labels', 'sprint', 'custom'].includes(key)) throw invalid(`fields.${key}`, `${key} is not a draft field`)
  return {
    ...(str(r, 'type', { empty: true }) !== undefined ? { type: str(r, 'type', { empty: true }) } : {}),
    ...(str(r, 'priority', { empty: true }) !== undefined ? { priority: str(r, 'priority', { empty: true }) } : {}),
    ...(strings(r, 'components') ? { components: strings(r, 'components') } : {}),
    ...(strings(r, 'labels') ? { labels: strings(r, 'labels') } : {}),
    ...(str(r, 'sprint', { empty: true }) !== undefined ? { sprint: str(r, 'sprint', { empty: true }) } : {}),
    ...(r.custom !== undefined ? { custom: customOf(r.custom) } : {}),
  }
}

const versionOf = (o: Record<string, unknown>): number => {
  if (!Number.isSafeInteger(o.version) || (o.version as number) < 0) throw invalid('version', 'version is the draft version you read')
  return o.version as number
}

const notAgent = (req: { caller: unknown }): void => {
  if (req.caller) throw new Problem(403, 'forbidden', 'Only the user changes a draft this way: the writer saves with save_ticket_draft')
}

function noteReady(ctx: Context, d: Draft, caller: Agent): void {
  try {
    writeNote('Ticket draft ready to review', current(d)?.title ?? d.id, { session: caller.id, pane: caller.pane?.pane ?? '', pid: caller.pid })
  } catch (err) {
    ctx.log.warn('draft note not written', { id: d.id, err: errorMessage(err) })
  }
}

const writtenOf = (o: Record<string, unknown>): Omit<Written, 'repo'> => {
  const fields = fieldsOf(o)
  const why = str(o, 'why')
  return { title: str(o, 'title', { required: true }) ?? '', body: str(o, 'body', { required: true, empty: true }) ?? '', ...(fields ? { fields } : {}), ...(why ? { why } : {}) }
}

export function draftRoutes(ctx: Context, d: DraftsService): Route[] {
  ctx.resource('/v1/tickets/drafts', () => [d.list().map(x => [x.id, x.state, x.version, x.updatedAt, x.writer.state, x.isUnseen])])
  const ticketImages = imagesDir(Kind.Ticket)
  const act = async (fn: () => unknown) => {
    try {
      const r = await fn()
      ctx.publish()
      return r
    } catch (err) {
      return problemOf(err)
    }
  }

  return [
    route('GET', '/v1/tickets/drafts', RouteScope.Read, req => {
      if (req.caller) throw new Problem(403, 'forbidden', 'A writer reads its own draft with get_ticket_draft')
      return ok({ drafts: d.list(), unseen: d.unseen() })
    }),

    route('GET', '/v1/tickets/fields', RouteScope.Read, async req => {
      const asked = req.query.get('draftId')
      if (asked !== null && req.caller && !d.owns(draftId(asked), req.caller)) throw notFound(`no draft ${asked} of yours`)
      const id = asked === null ? req.caller && d.writtenBy(req.caller) : draftId(asked)
      const r = await d.fields(flag(req.query, 'fresh'), id || '').catch(problemOf)
      if (!r.ok) throw r.why === Why.Missing ? new Problem(422, 'not-set-up', r.err) : conflict('tracker-failed', r.err)
      if (flag(req.query, 'all')) return ok(r.value)
      return ok({ ...r.value, types: r.value.types.map(t => ({ ...t, fields: t.fields.filter(f => !f.isExtra) })) })
    }),

    route('POST', '/v1/tickets/drafts', RouteScope.Spawn, async req => {
      notAgent(req)
      const o = objectBody(await req.body())
      const ask = str(o, 'ask', { required: true }) ?? ''
      const images = strings(o, 'images') ?? []
      const bad = images.find(p => !p.startsWith(`${ticketImages}/`))
      if (bad) throw invalid('images', `${bad} wasn’t pasted for a ticket`)
      const r = await d.create({ ask, skill: str(o, 'skill') || undefined, repo: str(o, 'repo') ? expandHome(str(o, 'repo') ?? '') : '', images, sprint: str(o, 'sprint') || undefined })
      ctx.publish()
      if (!r.ok) throw conflict('not-started', r.err)
      return ok(d.view(r.value), 201)
    }),

    route('POST', '/v1/tickets/session-drafts', RouteScope.Propose, async req => {
      if (!req.caller) throw new Problem(403, 'unknown-caller', 'Only a session writes a draft this way', 'Only the MCP server’s token names an agent')
      const caller = req.caller
      const o = objectBody(await req.body())
      const asked = str(o, 'repo')
      const repo = asked ? expandHome(asked) : (mainCheckoutOf(caller.cwd) ?? '')
      return act(() => {
        const made = d.createFromSession(caller, { ...writtenOf(o), repo })
        noteReady(ctx, made, caller)
        return ok({ id: made.id, version: current(made)?.n ?? 0, state: made.state }, 201)
      }) as Promise<ReturnType<typeof ok>>
    }),

    route('GET', '/v1/tickets/drafts/{draftId}', RouteScope.Read, req => {
      const id = draftId(req.params.draftId)
      try {
        if (req.caller && !d.owns(id, req.caller)) throw notFound(`no draft ${id} of yours`)
        return ok(d.view(d.get(id)))
      } catch (err) {
        return problemOf(err)
      }
    }),

    route('GET', '/v1/tickets/drafts/{draftId}/images/{n}', RouteScope.Read, req => {
      notAgent(req)
      const id = draftId(req.params.draftId)
      const n = /^\d{1,3}$/.test(req.params.n) ? Number(req.params.n) : -1
      const path = (() => {
        try {
          return d.get(id).images[n]
        } catch (err) {
          return problemOf(err)
        }
      })()
      if (!path) throw notFound(`no image ${req.params.n} on draft ${id}`)
      try {
        const bytes = picture(path, process.env)
        return { status: 200, bytes, type: typeOf(bytes) }
      } catch (err) {
        ctx.log.warn('draft image refused', { id, path, err: errorMessage(err) })
        throw notFound(`couldn’t read image ${req.params.n} of draft ${id}: ${errorMessage(err)}`)
      }
    }),

    route('GET', '/v1/tickets/drafts/{draftId}/versions/{n}', RouteScope.Read, req => {
      notAgent(req)
      const id = draftId(req.params.draftId)
      const n = /^\d{1,4}$/.test(req.params.n) ? Number(req.params.n) : -1
      try {
        const v = d.get(id).versions.find(x => x.n === n)
        if (!v) throw notFound(`no v${req.params.n} of draft ${id}`)
        return ok({ n: v.n, by: v.by, at: v.at, why: v.why ?? '', title: v.title, body: v.body })
      } catch (err) {
        return problemOf(err)
      }
    }),

    route('PUT', '/v1/tickets/drafts/{draftId}', RouteScope.Act, async req => {
      notAgent(req)
      const id = draftId(req.params.draftId)
      const o = objectBody(await req.body())
      const fields = fieldsOf(o)
      return act(() => ok(d.view(d.edit(id, { version: versionOf(o), ...(str(o, 'title', { empty: true }) !== undefined ? { title: str(o, 'title', { empty: true }) } : {}), ...(str(o, 'body', { empty: true }) !== undefined ? { body: str(o, 'body', { empty: true }) } : {}), ...(fields ? { fields } : {}) })))) as Promise<ReturnType<typeof ok>>
    }),

    route('POST', '/v1/tickets/drafts/{draftId}/versions', RouteScope.Propose, async req => {
      const id = draftId(req.params.draftId)
      if (!req.caller) throw new Problem(403, 'unknown-caller', 'Only the draft writer saves a version', 'Only the MCP server’s token names an agent')
      const caller = req.caller
      const o = objectBody(await req.body())
      return act(() => {
        const was = d.get(id).state
        const saved = d.saveFromAgent(id, caller, {
          ...writtenOf(o),
          version: versionOf(o),
          ...(strings(o, 'answering') ? { answering: strings(o, 'answering') } : {}),
          ...(str(o, 'reply') ? { reply: str(o, 'reply') } : {}),
        })
        if (saved.state === DraftState.Ready && was !== DraftState.Ready) noteReady(ctx, saved, caller)
        const v = d.view(saved)
        return ok({ id: v.id, version: v.version, state: v.state, openNotes: v.notes.filter(n => !n.answered).length }, 201)
      }) as Promise<ReturnType<typeof ok>>
    }),

    route('POST', '/v1/tickets/drafts/{draftId}/notes', RouteScope.Act, async req => {
      notAgent(req)
      const id = draftId(req.params.draftId)
      const o = objectBody(await req.body())
      const text = str(o, 'text', { required: true }) ?? ''
      if (text.length > NOTE_MOST) throw invalid('text', `a note is at most ${NOTE_MOST} characters`)
      const version = o.version === undefined ? undefined : versionOf(o)
      const quote = str(o, 'quote') || undefined
      const replyTo = str(o, 'replyTo') || undefined
      return ctx.act(req, 'draft note', { id }, async () => {
        try {
          const r = await d.note(id, { text, quote, replyTo, version })
          return r.ok ? { isOk: true, message: 'Sent to the writer' } : { isOk: true, tone: Tone.Warn, message: t('tickets.notes.noteKept', { err: r.err }) }
        } catch (err) {
          if (err instanceof DraftRefused) return { isOk: false, message: err.message }
          throw err
        }
      })
    }),

    route('POST', '/v1/tickets/drafts/{draftId}/file', RouteScope.Approve, async req => {
      notAgent(req)
      const id = draftId(req.params.draftId)
      const o = objectBody(await req.body())
      const version = versionOf(o)
      return ctx.act(req, 'file draft', { id, version }, async () => {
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

    route('POST', '/v1/tickets/drafts/{draftId}/seen', RouteScope.Act, req => {
      notAgent(req)
      const id = draftId(req.params.draftId)
      return act(() => {
        d.markSeen(id)
        return none()
      }) as Promise<ReturnType<typeof none>>
    }),

    route('DELETE', '/v1/tickets/drafts/{draftId}', RouteScope.Act, req => {
      notAgent(req)
      const id = draftId(req.params.draftId)
      return act(() => {
        d.discard(id)
        return none()
      }) as Promise<ReturnType<typeof none>>
    }),
  ]
}
