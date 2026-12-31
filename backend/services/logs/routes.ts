import type { Agent } from '../../agents/classify.ts'
import { ChatError, type Comment, CommentState, readAsked, typedOf } from './chat.ts'
import { type Pane, TimeMode } from './context.ts'
import { filterLines } from './search.ts'
import type { Context } from '../../server/context.ts'
import type { Body } from '../../server/endpoint.ts'
import { Problem, conflict, invalid, none, notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { aroundAsk, envOf, levelsOf, nearest, placeOf, podPlace, queryOf, reading, searchAll, whenOf } from './ask.ts'
import { isReadable } from '../../core/log-place.ts'
import type { Part } from '../../server/module.ts'
import { LOG_API } from './api.ts'
import type { Logs } from './open.ts'

const serve = serving(LOG_API)

export const notYours = (): Problem => new Problem(403, 'forbidden', 'Only a logs chat or a log watcher can do this')

function agentPlaces(l: Logs, a: Agent): string[] | null {
  const chat = l.chats.chatOfAgent(a)
  if (chat) return l.chats.placesOnScreen(chat)
  return l.watchers.ofAgent(a)?.reads ?? null
}

function placesFor(l: Logs, asked: readonly string[], caller: Agent | null): readonly string[] {
  if (asked.length) return asked
  if (!caller) throw invalid('place', 'place is required')
  const own = agentPlaces(l, caller)
  if (own?.length) return own
  throw invalid('place', own ? 'Name a place: nothing is open on screen, and no reads are set' : 'Name a place: service_status with no place lists them')
}

const chatIdOf = (text: string): string => {
  const p = placeOf(text.replace(/\//g, '%2F'), 'chatId')
  return envOf(p)
}

const commentView = (c: Comment) => ({ ...c, refs: c.lines.map(x => x.ref), typed: c.state === CommentState.Waiting ? typedOf(c) : null })

type AskedPane = Body<(typeof LOG_API)['PUT /v1/logs/chats/{chatId}/view']>['panes'][number]

function paneOf({ place, query, levels = null, time }: AskedPane, i: number): Pane {
  placeOf(place, `panes[${i}].place`)
  queryOf(query, `panes[${i}].query`)
  const { mode, from, to = null } = time
  return { place, query, levels, time: mode === TimeMode.Range ? { mode, from: from ?? 0, to } : { mode } }
}

function chatting<T>(work: () => T): T {
  try {
    return work()
  } catch (err) {
    if (err instanceof ChatError) throw conflict('gone', err.message)
    throw err
  }
}

export function logRoutes(ctx: Context, l: Logs): Part {
  const { hub, chats } = l
  const needComment = (id: string): Comment => {
    const c = chats.commentOf(readAsked(id).id)
    if (!c) throw notFound('That comment is gone')
    return c
  }
  const routes = [
    serve('GET /v1/logs/stream', async ({ query }) => {
      const place = placeOf(query.place)
      const early: { event: string; data: unknown }[] = []
      let send = (event: string, data: unknown): void => void early.push({ event, data })
      const opened = await reading(async () =>
        hub.open(place, e => {
          if (e.type === 'lines') send('lines', { lines: e.lines })
          else if (e.type === 'status') send('status', { status: e.status })
          else send('problem', { problem: e.problem })
        }),
      )
      const { stream } = opened
      return {
        status: 200,
        stream: to => {
          const release = ctx.hold(to)
          early.length = 0
          to.send('open', { place: stream.place, lines: stream.lines, status: stream.status, problem: stream.problem, isSettled: stream.isSettled })
          send = to.send
          if (!stream.isSettled) void stream.settled().then(() => to.send('settled', {}))
          return () => {
            send = () => {}
            release()
            opened.close()
          }
        },
      }
    }),

    serve('GET /v1/logs/search', async ({ query: { place = [], q, level, levels: list, from, to, before: until, around, selection, previous, limit }, caller, answer }) => {
      const query = queryOf(q)
      const levels = levelsOf(level, list)
      const asked = place.filter(Boolean)
      if (selection) {
        if (caller && !agentPlaces(l, caller)) throw notYours()
        const s = chats.selection(selection)
        if (!s) throw notFound('Those lines are no longer saved')
        const hits = await reading(async () => filterLines(s.lines, query, levels))
        const isCut = hits.length > limit
        return answer(200, { places: [...new Set(s.lines.map(x => x.place))], problems: [], total: hits.length, groups: [], lines: hits.slice(0, limit), reach: null, searched: { n: 0, of: 0 }, isCut, why: isCut ? `These are the first ${limit} of ${hits.length} picked lines. Give text or level to see others` : null })
      }
      if (around) {
        const line = hub.find(around) ?? chats.selection(around.replace(/^#/, ''))?.lines[0]
        if (!line) throw notFound(`${around} is no longer in memory: search for its text instead`)
        const places = asked.length ? asked.map(p => placeOf(p)) : [podPlace(line)]
        const got = await reading(() => searchAll(places, p => hub.search(p, aroundAsk(line, query, levels)), Number.POSITIVE_INFINITY))
        return answer(200, nearest(got, line, limit))
      }
      const places = placesFor(l, asked, caller).map(p => placeOf(p))
      const before = whenOf(until, 'before')
      if (before !== null) return answer(200, await reading(() => searchAll(places, p => hub.earlier(p, before, limit, { query, levels }), limit)))
      const ask = { query, levels, from: whenOf(from, 'from'), to: whenOf(to, 'to'), previous, limit }
      return answer(200, await reading(() => searchAll(places, p => hub.search(p, ask), limit)))
    }),

    serve('GET /v1/logs/places', async ({ query: { path }, answer }) => answer(200, await hub.choices(path === '' ? null : placeOf(path, 'path')))),

    serve('GET /v1/logs/status', async ({ query, caller, answer }) => {
      const text = query.place ?? (caller && agentPlaces(l, caller)?.[0]) ?? ''
      const place = text === '' ? null : placeOf(text)
      if (!place || !isReadable(place)) return answer(200, { inside: await hub.choices(place), details: null, reach: null })
      const { pods, events } = query
      const details = await reading(() => hub.details(place, { pods, events, find: query.find.slice(0, 200) }))
      return answer(200, { inside: null, details, reach: query.reach ? await hub.reach(place) : null })
    }),

    serve('GET /v1/logs/chats', ({ answer }) => answer(200, { chats: chats.list() })),

    serve('POST /v1/logs/chats', ({ body, isWaiting }) => {
      const id = chatIdOf(body.chatId)
      return ctx.act({ isWaiting }, 'open logs chat', { id }, async () => {
        const r = await chats.open(id)
        return { isOk: r.isOk, message: r.isOk ? '' : r.message, ...(r.jobId ? { jobId: r.jobId } : {}) }
      })
    }),

    serve('PUT /v1/logs/chats/{chatId}/view', ({ params, body }) => {
      chats.setView(chatIdOf(params.chatId), body.panes.map(paneOf))
      return none()
    }),

    serve('POST /v1/logs/selections', ({ body, answer }) => {
      const { selection, label } = chatting(() => chats.select(body.refs))
      return answer(201, { id: selection.id, label, refs: selection.lines.map(x => x.ref) })
    }),

    serve('GET /v1/logs/context', async ({ query: { chatId = '', refs, whole, since = 0 }, caller, answer }) => {
      const id = caller ? chats.chatOfAgent(caller) : chatIdOf(chatId)
      if (!id) throw notYours()
      const named = refs.split(',').filter(r => /^k\d+$/.test(r))
      return answer(200, { block: await chats.context(id, named, whole, since > 0 && since <= Date.now() ? since : undefined) })
    }),

    serve('GET /v1/logs/comments', ({ query: { chatId }, answer }) => answer(200, { comments: chats.commentsIn(chatId ? chatIdOf(chatId) : null).map(commentView) })),

    serve('POST /v1/logs/comments', ({ body: { chatId, selection, text }, answer }) => {
      const r = chatting(() => chats.comment(chatIdOf(chatId), selection, text))
      ctx.publish()
      return answer(201, { comment: commentView(r.comment), typed: r.typed })
    }),

    serve('PATCH /v1/logs/comments/{commentId}', ({ params: { commentId }, body, caller, answer }) => {
      const c = needComment(commentId)
      const saved = (comment: Comment, typed: string | null = null) => {
        ctx.publish()
        return answer(200, { comment: commentView(comment), typed })
      }
      if (caller) {
        if (chats.chatOfAgent(caller) !== c.chatId) throw notFound('That comment is gone')
        for (const k of Object.keys(body)) if (k !== 'answer') throw invalid(k, 'An agent only answers a comment')
        if (!body.answer) throw invalid('answer', 'answer is required')
        return saved(chats.answer(commentId, body.answer))
      }
      if (body.reply) {
        const r = chats.reply(c.id, body.reply)
        return saved(r.comment, r.typed)
      }
      if (!body.state) throw invalid('state', 'Give a reply, or state resolved')
      return saved(chats.resolve(c.id))
    }),
  ]
  return { routes }
}
