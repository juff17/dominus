import type { LogLine } from '../core/logline.ts'
import { KINDS, LIMITS as REPORT_LIMITS, type Report, ReportError, ReportKind, ReportState } from '../services/logs/reports.ts'
import { RuleError, readRules, sayRule } from '../services/logs/wake.ts'
import { LIMITS, LimitReached, type Patch, type Watcher, type WatcherView } from '../services/logs/watchers.ts'
import type { Context } from './context.ts'
import { type Request, type Route, Problem, conflict, invalid, notFound, objectBody, ok, oneOf, route, str, strings } from './http.ts'
import { type Logs, notYours } from './logs.ts'
import { placeOf } from './logs-ask.ts'
import { Tone } from '../services/result.ts'
import { RouteScope } from './auth.ts'

const ME = 'me'
const MOST_REPORTS = 200
const UPDATE_KINDS = [ReportKind.NeedsYou, ReportKind.WorthKnowing] as const

const watcherView = (x: WatcherView) => ({ ...x, wakeSays: x.wakeOn.map(sayRule) })
const reportView = ({ note: _, ...r }: Report) => r

function atMost(o: Record<string, unknown>, key: string, most: number, required = false): string | undefined {
  const v = str(o, key, { required })?.trim()
  if (v !== undefined && v.length > most) throw invalid(key, `${key} is at most ${most} characters, and this is ${v.length}: make it shorter`)
  return v
}

async function ruled<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work()
  } catch (err) {
    if (err instanceof RuleError || err instanceof ReportError) throw invalid(err.field, err.message)
    throw err
  }
}

export function watcherRoutes(ctx: Context, l: Logs): Route[] {
  const { hub, chats, watchers, reports } = l
  const own = (req: Request): Watcher => {
    const x = req.caller ? watchers.ofAgent(req.caller) : undefined
    if (!x) throw notYours()
    return x
  }
  const need = (req: Request): Watcher => {
    const id = req.params.watcherId
    const x = req.caller ? own(req) : watchers.get(id)
    if (!x || (req.caller && id !== ME && id !== x.id)) throw notFound('That watcher is gone')
    return x
  }

  const linesIn = (o: Record<string, unknown>): LogLine[] => {
    const refs = [...new Set(strings(o, 'lines') ?? [])]
    if (refs.length > REPORT_LIMITS.lines) throw invalid('lines', `Cite at most ${REPORT_LIMITS.lines} lines`)
    const found = refs.map(ref => hub.find(ref))
    const missing = refs.filter((_, i) => !found[i])
    if (missing.length) throw invalid('lines', `No line has the ref ${missing.join(', ')}. Copy refs exactly from search_logs or a wake-up, and search again if they are old`)
    return (found as LogLine[]).sort((a, b) => a.at - b.at)
  }
  const servicesIn = (o: Record<string, unknown>): string[] | undefined => {
    const services = strings(o, 'services')
    if (services && (services.length > REPORT_LIMITS.services || services.some(s => s.length > 200))) throw invalid('services', `Name at most ${REPORT_LIMITS.services} services`)
    return services
  }

  return [
    route('GET', '/v1/watchers', RouteScope.Read, () => {
      const views = watchers.views()
      const kept = new Set(views.map(x => x.id))
      const closed = reports.all().filter(r => r.state !== ReportState.Open && kept.has(r.watcherId)).slice(-MOST_REPORTS)
      const shown = reports.all().filter(r => r.state === ReportState.Open || closed.includes(r))
      return ok({ watchers: views.map(watcherView), reports: shown.map(reportView), limit: l.watchers.limit() })
    }),

    route('POST', '/v1/watchers', RouteScope.Spawn, async req => {
      const o = objectBody(await req.body())
      const prompt = atMost(o, 'prompt', LIMITS.prompt, true) ?? ''
      const place = str(o, 'place', { empty: true }) ?? ''
      if (place) placeOf(place)
      const until = o.until === undefined || o.until === null ? null : Number(o.until)
      if (until !== null && !(until > Date.now())) throw invalid('until', 'until is a time still to come')
      const selection = str(o, 'selection')
      const saved = selection ? chats.selection(selection) : undefined
      if (selection && !saved) throw conflict('gone', 'Those lines are no longer saved: pick them again')
      return ctx.act(req, 'start log watcher', { path: place }, async () => {
        try {
          const { result, watcher } = await watchers.start({ prompt, place, until, lines: saved?.lines ?? [] })
          return { isOk: result.isOk, message: result.isOk ? `Watching: ${watcher?.name ?? ''}` : result.message, ...(result.jobId ? { jobId: result.jobId } : {}), ...(watcher ? { name: watcher.id } : {}) }
        } catch (err) {
          if (err instanceof LimitReached) return { isOk: false, tone: Tone.Info, message: err.message }
          throw err
        }
      })
    }),

    route('PATCH', '/v1/watchers/{watcherId}', RouteScope.Act, async req => {
      const x = need(req)
      const o = objectBody(await req.body())
      const name = atMost(o, 'name', LIMITS.name)
      if (name === '') throw invalid('name', 'name must not be empty')
      const quietAbout = atMost(o, 'quietAbout', LIMITS.quietAbout)
      const doing = atMost(o, 'doing', LIMITS.doing)
      const reads = strings(o, 'reads')
      const patch: Patch = await ruled(() => ({
        ...(name !== undefined ? { name } : {}),
        ...(quietAbout !== undefined ? { quietAbout } : {}),
        ...(doing !== undefined ? { doing } : {}),
        ...(reads ? { reads } : {}),
        ...(o.wakeOn !== undefined ? { wakeOn: readRules(o.wakeOn) } : {}),
      }))
      if (!Object.keys(patch).length) throw invalid('name', 'Give at least one of name, reads, wakeOn, quietAbout and doing')
      const next = await ruled(() => watchers.update(x, patch))
      ctx.log.info('log watcher changed', { id: x.id, keys: Object.keys(patch) })
      ctx.publish()
      return ok(watcherView(watchers.view(next)))
    }),

    route('GET', '/v1/watchers/{watcherId}/feed', RouteScope.Read, req => {
      const x = need(req)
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

    route('GET', '/v1/reports', RouteScope.Read, req => {
      if (req.caller) own(req)
      const services = req.query.getAll('service').map(s => s.toLowerCase()).filter(Boolean)
      const about = (r: Report): boolean => !services.length || r.services.some(s => services.some(q => s.toLowerCase().includes(q) || q.includes(s.toLowerCase())))
      return ok({ reports: reports.open().filter(about).map(reportView) })
    }),

    route('POST', '/v1/reports', RouteScope.Propose, async req => {
      const x = own(req)
      const o = objectBody(await req.body())
      const kind = oneOf(o, 'kind', KINDS, true) ?? ReportKind.WorthKnowing
      const title = atMost(o, 'title', REPORT_LIMITS.title, true) ?? ''
      const why = atMost(o, 'why', REPORT_LIMITS.why, true) ?? ''
      const next = atMost(o, 'next', REPORT_LIMITS.next) ?? ''
      const lines = linesIn(o)
      const services = servicesIn(o) ?? x.reads
      const made = await ruled(() => reports.add({ watcherId: x.id, watcher: x.name, kind, title, why, next, services, lines, sameAs: str(o, 'sameAs') ?? null }))
      ctx.log.info('log report made', { id: made.id, watcher: x.id, kind, lines: lines.length })
      ctx.publish()
      return ok(reportView(made), 201)
    }),

    route('POST', '/v1/reports/{reportId}/updates', RouteScope.Propose, async req => {
      const x = own(req)
      const o = objectBody(await req.body())
      const id = req.params.reportId ?? ''
      const news = atMost(o, 'news', REPORT_LIMITS.news, true) ?? ''
      const kind = oneOf(o, 'kind', UPDATE_KINDS)
      const title = atMost(o, 'title', REPORT_LIMITS.title)
      const why = atMost(o, 'why', REPORT_LIMITS.why)
      const next = atMost(o, 'next', REPORT_LIMITS.next)
      if (title === '') throw invalid('title', 'title must not be empty')
      const lines = linesIn(o)
      const services = servicesIn(o) ?? []
      const made = await ruled(() => reports.update(id, { watcherId: x.id, news, ...(kind ? { kind } : {}), ...(title ? { title } : {}), ...(why ? { why } : {}), ...(next !== undefined ? { next } : {}), services, lines }))
      ctx.log.info('log report updated', { id, watcher: x.id, kind: made.kind, lines: lines.length, updates: made.updates.length })
      ctx.publish()
      return ok(reportView(made), 201)
    }),

    route('PATCH', '/v1/reports/{reportId}', RouteScope.Act, async req => {
      const o = objectBody(await req.body())
      const id = req.params.reportId
      const done = oneOf(o, 'state', ['done'] as const)
      if (!done && o.isSeen !== true) throw invalid('state', 'Give state done, or isSeen true')
      const r = done ? reports.done(id) : reports.seen(id)
      if (!r) throw notFound('That report is gone')
      ctx.publish()
      return ok(reportView(r))
    }),
  ]
}
