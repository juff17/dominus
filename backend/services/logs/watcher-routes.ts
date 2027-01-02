import type { Agent } from '../../agents/classify.ts'
import type { LogLine } from '../../core/logline.ts'
import { type Report, ReportError } from './reports.ts'
import { RuleError, readRules, sayRule } from './wake.ts'
import type { Watcher } from './saved-watcher.ts'
import { LimitReached, type Patch, type WatcherView } from './watchers.ts'
import type { Context } from '../../server/context.ts'
import { Problem, conflict, invalid, notFound } from '../../server/http.ts'
import { notYours } from './routes.ts'
import { placeOf } from './ask.ts'
import { Tone } from '../../core/result.ts'
import type { Part } from '../../server/module.ts'
import { serving } from '../../server/serve.ts'
import type { Logs } from './open.ts'
import { WATCHER_API } from './watchers-api.ts'
import { ReportState } from './words.ts'

const ME = 'me'
const MOST_REPORTS = 200
const serve = serving(WATCHER_API)

const watcherView = (x: WatcherView) => ({ ...x, wakeSays: x.wakeOn.map(sayRule) })
const reportView = ({ note: _, isDismissed: _dismissed, ...r }: Report) => r

async function ruled<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work()
  } catch (err) {
    if (err instanceof RuleError || err instanceof ReportError) throw invalid(err.field, err.message)
    throw err
  }
}

export function watcherRoutes(ctx: Context, l: Logs): Part {
  const { hub, chats, watchers, reports } = l
  const own = (caller: Agent | null): Watcher => {
    const x = caller ? watchers.ofAgent(caller) : undefined
    if (!x) throw notYours()
    return x
  }
  const need = (id: string, caller: Agent | null): Watcher => {
    const x = caller ? own(caller) : watchers.get(id)
    if (!x || (caller && id !== ME && id !== x.id)) throw notFound('That watcher is gone')
    return x
  }

  const linesOf = (refs: readonly string[]): LogLine[] => {
    const found = refs.map(ref => hub.find(ref))
    const missing = refs.filter((_, i) => !found[i])
    if (missing.length) throw invalid('lines', `No line has the ref ${missing.join(', ')}. Copy refs exactly from search_logs or a wake-up, and search again if they are old`)
    return found.filter(x => x !== undefined).sort((a, b) => a.at - b.at)
  }

  const routes = [
    serve('GET /v1/watchers', ({ answer }) => {
      const views = watchers.views()
      const kept = new Set(views.map(x => x.id))
      const closed = reports.all().filter(r => r.state !== ReportState.Open && kept.has(r.watcherId)).slice(-MOST_REPORTS)
      const shown = reports.all().filter(r => r.state === ReportState.Open || closed.includes(r))
      return answer(200, { watchers: views.map(watcherView), reports: shown.map(reportView), limit: l.watchers.limit() })
    }),

    serve('POST /v1/watchers', ({ body: { prompt, place, until = null, selection }, isWaiting }) => {
      if (place) placeOf(place)
      if (until !== null && !(until > Date.now())) throw invalid('until', 'until is a time still to come')
      const saved = selection ? chats.selection(selection) : undefined
      if (selection && !saved) throw conflict('gone', 'Those lines are no longer saved: pick them again')
      return ctx.act({ isWaiting }, 'start log watcher', { path: place }, async () => {
        try {
          const { result, watcher } = await watchers.start({ prompt, place, until, lines: saved?.lines ?? [] })
          return { isOk: result.isOk, message: result.isOk ? `Watching: ${watcher?.name ?? ''}` : result.message, ...(result.jobId ? { jobId: result.jobId } : {}), ...(watcher ? { name: watcher.id } : {}) }
        } catch (err) {
          if (err instanceof LimitReached) return { isOk: false, tone: Tone.Info, message: err.message }
          throw err
        }
      })
    }),

    serve('PATCH /v1/watchers/{watcherId}', async ({ params, body: { wakeOn, ...rest }, caller, answer }) => {
      const x = need(params.watcherId, caller)
      const patch: Patch = await ruled(() => ({ ...rest, ...(wakeOn ? { wakeOn: readRules(wakeOn) } : {}) }))
      if (!Object.keys(patch).length) throw invalid('name', 'Give at least one of name, reads, wakeOn, quietAbout and doing')
      const next = await ruled(() => watchers.update(x, patch))
      ctx.log.info('log watcher changed', { id: x.id, keys: Object.keys(patch) })
      ctx.publish()
      return answer(200, watcherView(watchers.view(next)))
    }),

    serve('GET /v1/watchers/{watcherId}/feed', ({ params, caller }) => {
      const x = need(params.watcherId, caller)
      if (watchers.isOver(x)) throw new Problem(410, 'stopped', `This watcher has stopped: ${x.why || 'it ended'}`)
      return {
        status: 200,
        stream: to => {
          const release = ctx.hold(to)
          const off = watchers.take(
            x,
            events => {
              to.send('wake', { events, open: reports.open().filter(r => r.watcherId === x.id).map(({ id, at, kind, title }) => ({ id, at, kind, title })) })
              to.close()
            },
            why => {
              to.send('ended', { why })
              to.close()
            },
          )
          return () => {
            off()
            release()
          }
        },
      }
    }),

    serve('GET /v1/reports', ({ query, caller, answer }) => {
      if (caller) own(caller)
      const services = query.service.map(s => s.toLowerCase()).filter(Boolean)
      const about = (r: Report): boolean => !services.length || r.services.some(s => services.some(q => s.toLowerCase().includes(q) || q.includes(s.toLowerCase())))
      return answer(200, { reports: reports.open().filter(about).map(reportView) })
    }),

    serve('POST /v1/reports', async ({ body: { services, lines: refs, sameAs = null, ...said }, caller, answer }) => {
      const x = own(caller)
      const lines = linesOf(refs)
      const made = await ruled(() => reports.add({ ...said, watcherId: x.id, watcher: x.name, services: services ?? x.reads, lines, sameAs }))
      ctx.log.info('log report made', { id: made.id, watcher: x.id, kind: made.kind, lines: lines.length })
      ctx.publish()
      return answer(201, reportView(made))
    }),

    serve('POST /v1/reports/{reportId}/updates', async ({ params: { reportId: id }, body: { lines: refs, why, ...news }, caller, answer }) => {
      const x = own(caller)
      const lines = linesOf(refs)
      const made = await ruled(() => reports.update(id, { ...news, ...(why ? { why } : {}), watcherId: x.id, lines }))
      ctx.log.info('log report updated', { id, watcher: x.id, kind: made.kind, lines: lines.length, updates: made.updates.length })
      ctx.publish()
      return answer(201, reportView(made))
    }),

    serve('PATCH /v1/reports/{reportId}', ({ params: { reportId: id }, body: { state, isSeen }, answer }) => {
      if (!state && !isSeen) throw invalid('state', 'Give state done, or isSeen true')
      const r = state ? reports.done(id) : reports.seen(id)
      if (!r) throw notFound('That report is gone')
      ctx.publish()
      return answer(200, reportView(r))
    }),
  ]
  return { routes }
}
