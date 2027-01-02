import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { type Agent, AgentState } from '../../agents/classify.ts'
import { num, records, str } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import type { LogLine } from '../../core/logline.ts'
import { type PaneFacts, type Picked, type View, contextBlock, viewText } from './context.ts'
import type { LogHub } from './hub.ts'
import { parsePlace } from '../../core/log-place.ts'
import { isAfter, isJustNow } from '../../core/steady.ts'
import { cut, pickedLabel } from './say.ts'
import { type Collection, DAY, centerDir, collection, linesOf } from './store.ts'

const FALLBACK_MOST = 2000
const KEPT_MS = 7 * DAY
const ASK_MS = 700
const LATE_MS = 1200
const SEEN_MS = 60_000
const FINDING_MS = 30_000
const RESTARTED_MS = 60_000
const VIEW_MS = 12 * 3600_000
const LOOK_MS = 250
const MOST_SELECTIONS = 300
const MOST_COMMENTS = 500
const MOST_REFS = 5

type SavedChat = { id: string; jobId: string; session: string; startedAt: number; restartedAt: number }
export type Selection = { id: string; at: number; lines: LogLine[] }
const SaidVia = { Tool: 'tool', Chat: 'chat' } as const
type SaidVia = (typeof SaidVia)[keyof typeof SaidVia]
const SaidBy = { User: 'user', Agent: 'agent' } as const
type SaidBy = (typeof SaidBy)[keyof typeof SaidBy]
type Said = { by: SaidBy; text: string; at: number; via: SaidVia | null }
export const CommentState = { Waiting: 'waiting', Answered: 'answered', Resolved: 'resolved' } as const
export type CommentState = (typeof CommentState)[keyof typeof CommentState]
export type Comment = { id: string; chatId: string; selection: string; lines: LogLine[]; thread: Said[]; state: CommentState; at: number }
const ChatState = { None: 'none', Running: 'running', Stopped: 'stopped' } as const
type ChatState = (typeof ChatState)[keyof typeof ChatState]
export type Chat = { id: string; agentId: string | null; jobId: string; state: ChatState }
const TurnRole = { User: 'user', Assistant: 'assistant', Tool: 'tool' } as const
type TurnRole = (typeof TurnRole)[keyof typeof TurnRole]
export type Turn = { role: TurnRole; text: string; at: number }

type Started = { isOk: boolean; message: string; jobId?: string }
export type ChatWorld = {
  hub: LogHub
  agents: () => readonly Agent[] | null
  start: (env: string, again: () => Promise<Started>) => Promise<Started>
  restart: (a: Agent) => Promise<Started>
  turnsOf: (a: Agent) => Promise<readonly Turn[]>
  now: () => number
  log: Logger
  dir?: string
}

export class ChatError extends Error {}

const chatOf = (v: Record<string, unknown>): SavedChat | null => (str(v.id) ? { id: str(v.id), jobId: str(v.jobId), session: str(v.session), startedAt: num(v.startedAt), restartedAt: num(v.restartedAt) } : null)
const selectionOf = (v: Record<string, unknown>): Selection | null => (/^k\d+$/.test(str(v.id)) ? { id: str(v.id), at: num(v.at), lines: linesOf(v.lines) } : null)
const saidOf = (v: Record<string, unknown>): Said => ({ by: v.by === 'agent' ? SaidBy.Agent : SaidBy.User, text: str(v.text), at: num(v.at), via: v.via === 'tool' || v.via === 'chat' ? v.via : null })
const STATES: readonly CommentState[] = [CommentState.Waiting, CommentState.Answered, CommentState.Resolved]
const commentOf = (v: Record<string, unknown>): Comment | null =>
  /^c\d+$/.test(str(v.id)) ? { id: str(v.id), chatId: str(v.chatId), selection: str(v.selection), lines: linesOf(v.lines), thread: records(v.thread).map(saidOf), state: STATES.find(s => s === v.state) ?? CommentState.Waiting, at: num(v.at) } : null

const roundOf = (c: Pick<Comment, 'thread'>): number => c.thread.filter(s => s.by === SaidBy.User).length
const askedAs = (c: Pick<Comment, 'id' | 'thread'>): string => (roundOf(c) > 1 ? `${c.id}.${roundOf(c)}` : c.id)
export const typedOf = (c: Comment): string => `[comment ${askedAs(c)} · ${pickedLabel(c.lines, c.selection)}] ${(c.thread.findLast(s => s.by === SaidBy.User)?.text ?? '').replace(/\s*\n\s*/g, ' ').trim()}`
export function readAsked(text: string): { id: string; round: number | null } {
  const m = /^(c\d+)(?:\.(\d+))?$/.exec(text)
  return m ? { id: m[1] ?? '', round: m[2] ? Number(m[2]) : text.includes('.') ? null : 1 } : { id: text, round: null }
}

export type ChatService = ReturnType<typeof chatService>

export function chatService(w: ChatWorld) {
  const dir = w.dir ?? centerDir()
  const chats: Collection<SavedChat> = collection(join(dir, 'chats.json'), chatOf, w.log)
  const selections: Collection<Selection> = collection(join(dir, 'selections.json'), selectionOf, w.log)
  const comments: Collection<Comment> = collection(join(dir, 'comments.json'), commentOf, w.log)
  const views = new Map<string, View>()
  const told = new Map<string, string>()
  const openedAt = w.now()
  const isFinding = (): boolean => w.agents() === null && w.now() - openedAt < FINDING_MS
  const starting = new Map<string, Promise<Started>>()

  const agentOf = (c: SavedChat | undefined): Agent | undefined => (c ? w.agents()?.find(a => (c.session && a.id === c.session) || (c.jobId && a.jobId === c.jobId)) : undefined)

  function view(id: string): Chat {
    const saved = chats.get(id)
    const a = agentOf(saved)
    const isNew = !a && saved && (isJustNow(saved.startedAt, 60_000, w.now()) || isFinding())
    const isRestarting = a?.stopped === true && isJustNow(saved?.restartedAt ?? 0, RESTARTED_MS, w.now())
    return { id, agentId: a?.id ?? null, jobId: saved?.jobId ?? '', state: a ? (a.stopped && !isRestarting ? ChatState.Stopped : ChatState.Running) : isNew ? ChatState.Running : ChatState.None }
  }

  const list = (): Chat[] => chats.all().map(c => view(c.id))

  function chatOfAgent(a: Pick<Agent, 'id' | 'jobId'>): string | null {
    const c = chats.all().find(x => x.session === a.id || (x.jobId !== '' && x.jobId === a.jobId))
    if (c && c.session !== a.id) chats.put({ ...c, session: a.id })
    return c?.id ?? null
  }

  async function open(id: string): Promise<Started> {
    const under = starting.get(id)
    if (under) return under
    const work = (async (): Promise<Started> => {
      const saved = chats.get(id)
      const isOlder = saved !== undefined && saved.startedAt < openedAt
      while (isOlder && isFinding()) await new Promise(r => setTimeout(r, LOOK_MS))
      const now = view(id)
      if (now.state === ChatState.Running) return { isOk: true, message: '', jobId: now.jobId }
      const a = agentOf(chats.get(id))
      if (a?.stopped && !a.coder) {
        const r = await w.restart(a)
        const was = chats.get(id)
        if (r.isOk && was) chats.put({ ...was, restartedAt: w.now() })
        return r
      }
      const r = await w.start(id, () => open(id))
      if (r.isOk) {
        if (!r.jobId) w.log.error('chat started without a job id', { id })
        chats.put({ id, jobId: r.jobId ?? '', session: '', startedAt: w.now(), restartedAt: 0 })
        told.delete(id)
      }
      return r
    })().finally(() => starting.delete(id))
    starting.set(id, work)
    return work
  }

  function select(refs: readonly string[]): { selection: Selection; label: string } {
    const lines = refs.map(r => w.hub.find(r))
    const gone = refs.filter((_, i) => !lines[i])
    if (gone.length) throw new ChatError(`${gone.length === refs.length ? 'Those lines are' : `${gone.length} of those lines are`} no longer in memory`)
    const selection = selections.put({ id: `k${selections.next()}`, at: w.now(), lines: (lines as LogLine[]).sort((a, b) => a.at - b.at) })
    const oldest = selections.all().at(-MOST_SELECTIONS)?.at ?? 0
    selections.keep(s => s.at >= oldest && w.now() - s.at < KEPT_MS)
    return { selection, label: pickedLabel(selection.lines, selection.id) }
  }

  const quietly = <T>(p: Promise<T>): Promise<T | null> =>
    p.catch((err: unknown) => {
      w.log.debug('chat context part not read', { err: errorMessage(err) })
      return null
    })
  const within = <T>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([quietly(p), new Promise<null>(r => setTimeout(() => r(null), ms).unref())])

  const seen = new Map<string, { value: unknown; at: number }>()
  async function lastRead<T>(key: string, p: Promise<T>): Promise<T | null> {
    const reading = p.then(
      value => {
        seen.set(key, { value, at: w.now() })
        return { value }
      },
      (err: unknown) => {
        seen.delete(key)
        throw err
      },
    )
    const read = await within(reading, ASK_MS)
    if (read) return read.value
    const was = seen.get(key)
    return was && w.now() - was.at < SEEN_MS ? (was.value as T) : null
  }

  async function factsOf(id: string): Promise<PaneFacts[]> {
    return Promise.all(
      (w.now() - (views.get(id)?.at ?? 0) < VIEW_MS ? (views.get(id)?.panes ?? []) : []).map(async pane => {
        const place = parsePlace(pane.place)
        const stream = w.hub.streamOf(place)
        const [details, reach] = await Promise.all([stream?.status ? null : lastRead(`status ${pane.place}`, w.hub.details(place, { pods: false, events: false, find: '' })), lastRead(`reach ${pane.place}`, w.hub.reach(place))])
        const status = stream?.status ?? details?.status ?? null
        return { pane, status, problem: stream?.problem ?? null, reach, code: w.hub.codeOf(place) ?? status?.code ?? null }
      }),
    )
  }

  async function context(id: string, refs: readonly string[], isWhole: boolean, askedAt = w.now()): Promise<string> {
    const now = w.now()
    const facts = await factsOf(id)
    const text = viewText(facts, now)
    const key = createHash('sha1').update(text.replace(/(no progress for|History: back to) \S+( \S+)?/g, '$1')).digest('hex')
    const isSame = !isWhole && told.get(id) === key
    if (w.now() - askedAt < LATE_MS) told.set(id, key)
    else told.delete(id)
    const shown = refs.slice(0, MOST_REFS)
    const found = shown.map(r => selections.get(r))
    const picked: Picked[] = found.flatMap(s => (s ? [{ ref: s.id, lines: s.lines }] : []))
    return contextBlock({ view: text, isSame, picked, missing: shown.filter((_, i) => !found[i]), left: refs.slice(MOST_REFS), now })
  }

  function comment(chatId: string, selectionId: string, text: string): { comment: Comment; typed: string } {
    const s = selections.get(selectionId)
    if (!s) throw new ChatError('Those lines are no longer saved: pick them again')
    const now = w.now()
    const c = comments.put({ id: `c${comments.next()}`, chatId, selection: s.id, lines: s.lines, thread: [{ by: SaidBy.User, text, at: now, via: null }], state: CommentState.Waiting, at: now })
    const first = comments.all().at(-MOST_COMMENTS)?.at ?? 0
    comments.keep(x => x.at >= first && now - (x.thread.at(-1)?.at ?? x.at) < KEPT_MS)
    return { comment: c, typed: typedOf(c) }
  }

  function need(id: string): Comment {
    const c = comments.get(id)
    if (!c) throw new ChatError('That comment is gone')
    return c
  }

  function reply(id: string, text: string): { comment: Comment; typed: string } {
    const was = need(id)
    const c = comments.put({ ...was, state: CommentState.Waiting, thread: [...was.thread, { by: SaidBy.User, text, at: w.now(), via: null }] })
    return { comment: c, typed: typedOf(c) }
  }

  const resolve = (id: string): Comment => comments.put({ ...need(id), state: CommentState.Resolved })

  function answer(asked: string, text: string, via: 'tool' | 'chat' = SaidVia.Tool): Comment {
    const { id, round } = readAsked(asked)
    const was = need(id)
    const isLatest = round === null || round >= roundOf(was)
    const state = was.state === CommentState.Resolved ? 'resolved' : isLatest ? 'answered' : was.state
    return comments.put({ ...was, state, thread: [...was.thread, { by: SaidBy.Agent, text, at: w.now(), via }] })
  }

  function lastWords(c: Comment, turns: readonly Turn[]): string | null {
    const prefix = `[comment ${askedAs(c)} `
    const asked = turns.findLastIndex(t => t.role === TurnRole.User && t.text.split('\n').some(l => l.trimStart().startsWith(prefix)))
    if (asked < 0) return null
    const next = turns.findIndex((t, i) => i > asked && t.role === TurnRole.User)
    return turns.slice(asked + 1, next < 0 ? undefined : next).findLast(t => t.role === TurnRole.Assistant)?.text ?? null
  }

  async function settle(): Promise<void> {
    for (const c of comments.all().filter(x => x.state === CommentState.Waiting)) {
      const a = agentOf(chats.get(c.chatId))
      if (!a || a.stopped || a.state === AgentState.Working || a.state === AgentState.Needs) continue
      const asked = c.thread.at(-1)?.at ?? c.at
      const said = lastWords(c, (await w.turnsOf(a)).filter(t => !isAfter(asked - 2000, t.at, w.now())))
      if (!said || comments.get(c.id)?.state !== CommentState.Waiting) continue
      w.log.info('comment answered from the chat', { id: c.id })
      answer(askedAs(c), cut(said, FALLBACK_MOST), SaidVia.Chat)
    }
  }

  return {
    list,
    view,
    open,
    chatOfAgent,
    setView: (id: string, panes: View['panes']) => void views.set(id, { panes, at: w.now() }),
    placesOnScreen: (id: string): string[] => (w.now() - (views.get(id)?.at ?? 0) < VIEW_MS ? (views.get(id)?.panes ?? []) : []).map(p => p.place),
    select,
    selection: (id: string) => selections.get(id),
    context,
    comment,
    reply,
    resolve,
    answer,
    settle,
    commentOf: (id: string) => comments.get(id),
    commentsIn: (env: string | null): Comment[] => comments.all().filter(c => env === null || c.chatId === env),
    version: (): unknown => [comments.version(), chats.version(), list().map(c => [c.id, c.state, c.agentId])],
  }
}
