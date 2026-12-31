import { randomInt } from 'node:crypto'
import { join } from 'node:path'
import type { Agent } from '../agents/classify.ts'
import { CoderId } from '../agents/coders/coder.ts'
import { type AgainResult, heldStarts } from '../agents/holds.ts'
import { findTranscript } from '../agents/tail.ts'
import { isTrusted } from '../agents/trust.ts'
import { claimRestart, restartedDir } from '../agents/respawn.ts'
import { readTextFile, writeAtomic } from '../core/json.ts'
import { errorMessage, logger } from '../core/log.ts'
import { CLAUDE_DIR, RUN, bin, expandHome, hasClaude, stable } from '../core/paths.ts'
import { run } from '../core/proc.ts'
import { t } from '../core/text.ts'
import type { AgentServices } from '../services/agents.ts'
import { ANSWER_MOST, COMMENT_MOST, ChatError, type ChatService, type Comment, CommentState, chatService, readAsked, typedOf } from '../services/logs/chat.ts'
import { type Pane, TimeMode } from '../services/logs/context.ts'
import { type LogHub, logHub } from '../services/logs/hub.ts'
import { type ReportBook, reportBook } from '../services/logs/reports.ts'
import { centerDir } from '../services/logs/store.ts'
import { type WatcherService, watcherService } from '../services/logs/watchers.ts'
import { filterLines } from '../services/logs/search.ts'
import { TIMING } from '../services/logs/world.ts'
import { loginId } from '../services/monitors/resume.ts'
import type { Result } from '../core/result.ts'
import { startStream } from '../services/watchers/logs-stream.ts'
import { defaultFolder, load as settings } from '../settings/settings.ts'
import { type ActionResult, type Context, actionBody } from '../server/context.ts'
import { Problem, type Request, atMost, conflict, flag, invalid, isObj, limitOf, none, notFound, objectBody, ok, oneOf, route, str, strings } from '../server/http.ts'
import { LIMIT_MOST, aroundAsk, envOf, levelsOf, nearest, placeOf, podPlace, queryOf, reading, searchAll, whenOf } from './logs-ask.ts'
import { transcriptPage } from './transcript.ts'
import { SourceId } from '../core/log-place.ts'
import { RouteScope } from '../server/auth.ts'
import { LogsRole } from '../agents/shared-settings.ts'
import { type Module, type Part, resource } from '../server/module.ts'
import type { Job } from '../core/jobs.ts'
import { dropNote, editNote, writeNote } from '../services/workspace/public.ts'

const STEP_MS = 2000
const TURNS_READ = 200
const MOST_PICKED = 2000
const GATHER_MS = 3000

export type Logs = { hub: LogHub; chats: ChatService; watchers: WatcherService; reports: ReportBook }

const picked = (v: string, fallback: string): string => (v === 'default' ? fallback : v)
const started = (r: Result<{ name: string; jobId?: string; isHeld?: boolean }>): ActionResult => ({ ...actionBody(r), ...(r.data?.jobId ? { jobId: r.data.jobId } : {}), ...(r.data?.isHeld ? { isHeld: true } : {}) })
const isAntigravity = (sessionId: string): boolean => sessionId !== '' && findTranscript(join(CLAUDE_DIR, 'projects'), { sessionId, cwd: '', coder: CoderId.Antigravity }) !== null
const holdKey = (id: string): string => `log watcher ${id}`

export function openLogs(ctx: Context, svc: Pick<AgentServices, 'start' | 'restart' | 'close'>, isCut: (session: string) => boolean): Partial<Module> & { logs: Logs } {
  const log = logger('logs')
  const codeFolder = (): string | null => {
    const set = settings()['general.folder']
    return set ? expandHome(set) : null
  }
  const pace = Number(process.env.DOMINUS_LOGS_PACE) || 1
  const timing = { ...(Object.fromEntries(Object.entries(TIMING).map(([k, v]) => [k, Math.max(10, Math.round(v * pace))])) as typeof TIMING), search: TIMING.search }
  const hub = logHub({ run, start: startStream, now: Date.now, log, kubeconfig: () => expandHome(settings()['monitors.logs.kubeconfig']), contexts: () => settings()['logs.contexts'], timing }, codeFolder)
  const listed = (): Agent[] | null => {
    const st = ctx.state()
    return st?.isListed ? st.agents : null
  }
  const noClaude = (): ActionResult => {
    log.warn('logs agent not started', { reason: 'claude not found' })
    return { isOk: false, message: t('logs.noClaude') }
  }
  const chats = chatService({
    hub,
    agents: listed,
    start: async (env, again) => {
      if (!hasClaude()) return noClaude()
      const v = settings()
      return started(await svc.start({ kind: 'logs', role: LogsRole.Chat, cwd: defaultFolder(), name: `${env} logs`.slice(0, 60), model: v['newAgent.task.model'], effort: v['newAgent.task.effort'], hook: stable(bin('dominus-logs-context')), gate: stable(bin('dominus-logs-gate')) }, again))
    },
    restart: async a => ({ ...actionBody(await svc.restart(a)), jobId: a.jobId ?? '' }),
    turnsOf: a => [...transcriptPage(a, null, TURNS_READ).turns].reverse(),
    now: Date.now,
    log,
  })
  const reports = reportBook({
    now: Date.now,
    log,
    note: r => {
      const x = watchers.get(r.watcherId)
      return writeNote(r.title, r.why, { session: x?.session ?? '', pane: '', pid: process.pid }, { detail: r.next }).file
    },
    editNote: (id, r) => editNote(id, r.title, r.why, r.next),
    dropNote: id => {
      dropNote(id)
      ctx.publish()
    },
  })
  const loginFile = join(centerDir(), 'login')
  const login = loginId(join(RUN, 'login'))
  const isNewLogin = readTextFile(loginFile)?.trim() !== login
  const nameOf = (x: { name: string }): string => `watch ${x.name}`.slice(0, 60)
  const begin = async (x: { id: string; name: string; cwd: string }, prompt: string, again: () => Promise<AgainResult>, resume?: string): Promise<ActionResult> => {
    if (!hasClaude()) return noClaude()
    const v = settings()
    return started(await svc.start({ kind: 'logs', role: LogsRole.Watcher, cwd: x.cwd, name: nameOf(x), model: picked(v['newAgent.logs.model'], 'haiku'), effort: picked(v['newAgent.logs.effort'], 'low'), prompt, command: waitCommand(x.id), gate: stable(bin('dominus-logs-gate')), ...(resume ? { resume } : {}) }, again, holdKey(x.id)))
  }
  const watchers = watcherService({
    hub,
    reports,
    agents: listed,
    start: begin,
    resume: (x, prompt, again) => begin(x, prompt, again, x.session || x.jobId),
    isAntigravity,
    dropHold: x => heldStarts.drop(`${holdKey(x.id)}\n${nameOf(x)}`),
    isHeld: x => heldStarts.waiting(`${holdKey(x.id)}\n${nameOf(x)}`) !== null,
    isTrusted: dir => isTrusted(dir),
    close: async a => actionBody(await svc.close(a, '')),
    note: (x, title, message) => {
      const { file } = writeNote(title, message, { session: x.session, pane: '', pid: process.pid })
      ctx.publish()
      return file
    },
    dropNote: id => {
      dropNote(id)
      ctx.publish()
    },
    command: waitCommand,
    folder: () => defaultFolder(),
    limit: () => settings()['logs.maxWatchers'],
    timing: () => ({ gather: Math.max(10, GATHER_MS * pace), hush: settings()['logger.dedup'] * 1000, flood: settings()['logger.floodLimit'] }),
    isNewLogin,
    isCut,
    resumesAfterRestart: () => settings()['hub.restartStopped'],
    claim: jobId => void claimRestart(restartedDir(RUN), jobId),
    now: Date.now,
    random: () => randomInt(36 ** 4, 36 ** 5).toString(36),
    log,
  })
  if (isNewLogin) {
    try {
      writeAtomic(loginFile, `${login}\n`)
    } catch (err) {
      log.warn('login not written', { path: loginFile, err: errorMessage(err) })
    }
  }
  const jobs: Job[] = [
    {
      name: 'check log watchers',
      everyMs: Math.max(100, STEP_MS * pace),
      run: async () => {
        chats.settle()
        await watchers.step()
      },
    },
  ]
  const resources = [
    resource('/v1/logs/chats', () => chats.version()),
    resource('/v1/logs/comments', () => chats.version()),
    resource('/v1/watchers', () => [watchers.version(), reports.version(), settings()['logs.maxWatchers']]),
    resource('/v1/reports', () => reports.version()),
  ]
  return { logs: { hub, chats, watchers, reports }, jobs, resources, on: [{ 'agent closed': a => watchers.closed(a.id, a.jobId) }] }
}

const waitCommand = (id: string): string => `${stable(bin('dominus-watch-logs'))} hub ${id}`

export const notYours = (): Problem => new Problem(403, 'forbidden', 'Only a logs chat or a log watcher can do this')

function agentPlaces(l: Logs, a: Agent): string[] | null {
  const chat = l.chats.chatOfAgent(a)
  if (chat) return l.chats.placesOnScreen(chat)
  return l.watchers.ofAgent(a)?.reads ?? null
}

function placesFor(l: Logs, req: Request): string[] {
  const asked = req.query.getAll('place').filter(Boolean)
  if (asked.length) return asked
  if (!req.caller) throw invalid('place', 'place is required')
  const own = agentPlaces(l, req.caller)
  if (own?.length) return own
  throw invalid('place', own ? 'Name a place: nothing is open on screen, and no reads are set' : 'Name a place: service_status with no place lists them')
}

const chatIdOf = (text: string): string => {
  const p = placeOf(text.replace(/\//g, '%2F'), 'chatId')
  return envOf(p)
}

const commentView = (c: Comment) => ({ ...c, refs: c.lines.map(x => x.ref), typed: c.state === CommentState.Waiting ? typedOf(c) : null })

function panesOf(v: unknown): Pane[] {
  if (!Array.isArray(v) || v.length > 2) throw invalid('panes', 'panes lists what is on screen, two at most')
  return v.map((raw, i): Pane => {
    const at = `panes[${i}]`
    if (!isObj(raw)) throw invalid(at, 'A pane is an object')
    const place = str(raw, 'place', { required: true }) ?? ''
    placeOf(place, `${at}.place`)
    const query = str(raw, 'query', { empty: true }) ?? ''
    queryOf(query, `${at}.query`)
    const levels = raw.levels === null || raw.levels === undefined ? null : levelsOf(new URLSearchParams({ levels: (strings(raw, 'levels') ?? []).join(',') }))
    if (raw.time !== undefined && raw.time !== null && !isObj(raw.time)) throw invalid(`${at}.time`, 'time is an object')
    const time: Record<string, unknown> = isObj(raw.time) ? raw.time : { mode: 'live' }
    for (const k of ['from', 'to'])
      if (time[k] !== undefined && time[k] !== null && !Number.isInteger(time[k])) throw invalid(`${at}.time.${k}`, `${k} is a time in epoch milliseconds`)
    const mode = oneOf(time, 'mode', [TimeMode.Live, TimeMode.Range, TimeMode.Previous] as const, true)
    if (mode !== TimeMode.Range) return { place, query, levels, time: { mode: mode ?? TimeMode.Live } }
    if (typeof time.from !== 'number') throw invalid(`${at}.time.from`, 'A range needs from')
    return { place, query, levels, time: { mode, from: time.from, to: typeof time.to === 'number' ? time.to : null } }
  })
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
    route('GET', '/v1/logs/places', RouteScope.Read, async req => {
      const at = req.query.get('path')
      return ok(await hub.choices(at ? placeOf(at, 'path') : null))
    }),

    route('GET', '/v1/logs/stream', RouteScope.Read, async req => {
      const place = placeOf(req.query.get('place') ?? '')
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

    route('GET', '/v1/logs/search', RouteScope.Read, async req => {
      const q = req.query
      const query = queryOf(q.get('q') ?? '')
      const levels = levelsOf(q)
      const limit = limitOf(q, 50, LIMIT_MOST)
      const selection = q.get('selection')
      if (selection) {
        if (req.caller && !agentPlaces(l, req.caller)) throw notYours()
        const s = chats.selection(selection)
        if (!s) throw notFound('Those lines are no longer saved')
        const hits = await reading(async () => filterLines(s.lines, query, levels))
        const isCut = hits.length > limit
        return ok({ places: [...new Set(s.lines.map(x => x.place))], problems: [], total: hits.length, groups: [], lines: hits.slice(0, limit), reach: null, searched: { n: 0, of: 0 }, isCut, why: isCut ? `These are the first ${limit} of ${hits.length} picked lines. Give text or level to see others` : null })
      }
      const around = q.get('around')
      if (around) {
        const line = hub.find(around) ?? chats.selection(around.replace(/^#/, ''))?.lines[0]
        if (!line) throw notFound(`${around} is no longer in memory: search for its text instead`)
        const asked = q.getAll('place').filter(Boolean)
        const places = asked.length ? asked.map(p => placeOf(p)) : [podPlace(line)]
        const got = await reading(() => searchAll(places, p => hub.search(p, aroundAsk(line, query, levels)), Number.POSITIVE_INFINITY))
        return ok(nearest(got, line, limit))
      }
      const places = placesFor(l, req).map(p => placeOf(p))
      const before = whenOf(q, 'before')
      if (before !== null) return ok(await reading(() => searchAll(places, p => hub.earlier(p, before, limit, { query, levels }), limit)))
      const ask = { query, levels, from: whenOf(q, 'from'), to: whenOf(q, 'to'), previous: flag(q, 'previous'), limit }
      return ok(await reading(() => searchAll(places, p => hub.search(p, ask), limit)))
    }),

    route('GET', '/v1/logs/status', RouteScope.Read, async req => {
      const asked = req.query.get('place')
      const own = (req.caller && agentPlaces(l, req.caller)) ?? []
      const o = { pods: flag(req.query, 'pods'), events: flag(req.query, 'events'), find: (req.query.get('find') ?? '').slice(0, 200) }
      const isReach = flag(req.query, 'reach')
      const text = asked ?? own[0]
      if (asked === '' || text === undefined) return ok({ inside: await hub.choices(null), details: null, reach: null })
      const place = placeOf(text)
      const inside = place.path.length < (place.source === SourceId.Docker ? 2 : 3)
      if (inside) return ok({ inside: await hub.choices(place), details: null, reach: null })
      const details = await reading(() => hub.details(place, o))
      return ok({ inside: null, details, reach: isReach ? await hub.reach(place) : null })
    }),

    route('GET', '/v1/logs/chats', RouteScope.Read, () => ok({ chats: chats.list() })),

    route('POST', '/v1/logs/chats', RouteScope.Spawn, async req => {
      const id = chatIdOf(str(objectBody(await req.body()), 'chatId', { required: true }) ?? '')
      return ctx.act(req, 'open logs chat', { id }, async () => {
        const r = await chats.open(id)
        return { isOk: r.isOk, message: r.isOk ? '' : r.message, ...(r.jobId ? { jobId: r.jobId } : {}) }
      })
    }),

    route('PUT', '/v1/logs/chats/{chatId}/view', RouteScope.Act, async req => {
      chats.setView(chatIdOf(req.params.chatId), panesOf(objectBody(await req.body()).panes))
      return none()
    }),

    route('POST', '/v1/logs/selections', RouteScope.Act, async req => {
      const refs = [...new Set(strings(objectBody(await req.body()), 'refs') ?? [])]
      if (!refs.length || refs.length > MOST_PICKED) throw invalid('refs', `Pick 1 to ${MOST_PICKED} lines`)
      const { selection, label } = chatting(() => chats.select(refs))
      return ok({ id: selection.id, label, refs: selection.lines.map(x => x.ref) }, 201)
    }),

    route('GET', '/v1/logs/context', RouteScope.Read, async req => {
      const id = req.caller ? chats.chatOfAgent(req.caller) : chatIdOf(req.query.get('chatId') ?? '')
      if (!id) throw notYours()
      const refs = (req.query.get('refs') ?? '').split(',').filter(r => /^k\d+$/.test(r))
      const asked = req.query.get('since') ?? '0'
      if (!/^\d{1,15}$/.test(asked)) throw invalid('since', 'since is a time in epoch milliseconds')
      const since = Number(asked)
      return ok({ block: await chats.context(id, refs, flag(req.query, 'whole'), since > 0 && since <= Date.now() ? since : undefined) })
    }),

    route('GET', '/v1/logs/comments', RouteScope.Read, req => {
      const id = req.query.get('chatId')
      return ok({ comments: chats.commentsIn(id ? chatIdOf(id) : null).map(commentView) })
    }),

    route('POST', '/v1/logs/comments', RouteScope.Act, async req => {
      const o = objectBody(await req.body())
      const text = atMost(o, 'text', COMMENT_MOST, true) ?? ''
      const r = chatting(() => chats.comment(chatIdOf(str(o, 'chatId', { required: true }) ?? ''), str(o, 'selection', { required: true }) ?? '', text))
      ctx.publish()
      return ok({ comment: commentView(r.comment), typed: r.typed }, 201)
    }),

    route('PATCH', '/v1/logs/comments/{commentId}', RouteScope.Act, async req => {
      const o = objectBody(await req.body())
      const c = needComment(req.params.commentId)
      if (req.caller) {
        if (chats.chatOfAgent(req.caller) !== c.chatId) throw notFound('That comment is gone')
        for (const k of Object.keys(o)) if (k !== 'answer') throw invalid(k, 'An agent only answers a comment')
        const answer = atMost(o, 'answer', ANSWER_MOST, true) ?? ''
        const done = chats.answer(req.params.commentId, answer)
        ctx.publish()
        return ok({ comment: commentView(done), typed: null })
      }
      const reply = atMost(o, 'reply', COMMENT_MOST)
      if (reply) {
        const r = chats.reply(c.id, reply)
        ctx.publish()
        return ok({ comment: commentView(r.comment), typed: r.typed })
      }
      if (oneOf(o, 'state', ['resolved'] as const, true)) {
        const done = chats.resolve(c.id)
        ctx.publish()
        return ok({ comment: commentView(done), typed: null })
      }
      throw invalid('reply', 'Give a reply, or state resolved')
    }),
  ]
  return { routes }
}
