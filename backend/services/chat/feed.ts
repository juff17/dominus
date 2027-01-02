import { randomBytes } from 'node:crypto'
import { type Stats, existsSync, fstatSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Agent } from '../../agents/classify.ts'
import { IN_BACKGROUND, IN_ONE_GO, lineAt, lineStart, linesFrom, withFile } from '../../agents/lines.ts'
import { findTranscript } from '../../agents/tail.ts'
import { typedText, withoutPasteTags } from '../../agents/transcript.ts'
import { imagePaths, withoutImagesLine } from '../../core/images.ts'
import { errorMessage, logger, warnOnce } from '../../core/log.ts'
import { CLAUDE_DIR } from '../../core/paths.ts'
import { t } from '../../core/text.ts'
import { backgroundNow } from './background.ts'
import { type Entry, type Feed, type Queued, type Talker, type ToolItem, type Prompt, agentsNow, hearLines, isLost, newFeed, runningIn, setMode, switchModel, unanswered, unsend } from './hear.ts'
import type { BackgroundCommand, ChatItem, Subagent, Task } from './items.ts'
import { ItemKind, ToolState } from './kinds.ts'
import { type Subagents, readSubagents, subagentOf } from './subagents.ts'
import { taskList } from './tasks.ts'

const log = logger('chat')

const MOST_READ = 64 * 1024 * 1024
const MOST_KEPT = 12
const KEEP_WHOLE = 240
const PAGE = 80
const AT_ONCE = 4

type Undelivered = { n: number; text: string; images: string[] }
type Asked = { since?: string; before?: number }
type Page = { version: string; isWhole: boolean; items: ChatItem[]; hasOlder: boolean; running: ToolItem[]; queued: { text: string; images: number }[]; undelivered: Undelivered[]; tasks: Task[]; agents: Subagent[]; commands: BackgroundCommand[]; mode: string; model: string; effort: string; problem: string }
type Speaker = Pick<Agent, 'id' | 'cwd' | 'coder' | 'startedAt' | 'stopped'>
type Talk = { id: string; isStopped: boolean; subs: Subagents; talker: Talker; run: string; file: string; size: number; base: number; isAll: boolean; feed: Feed; slimTo: number; problem: string; turn: Promise<unknown>; rest: Promise<void> | null }

export type Feeds = {
  pathsOf: (a: Speaker) => string[]
  page: (a: Speaker, asked: Asked) => Promise<Page>
  subagent: (a: Speaker, id: string, asked: Asked) => Promise<Page | null>
  running: (a: Speaker) => Promise<ToolItem[]>
  unanswered: (a: Speaker) => Promise<Prompt | null>
  unsend: (a: Speaker, n: number) => Promise<void>
  setMode: (a: Speaker, mode: string) => Promise<void>
  setModel: (a: Speaker, model: string, effort: string) => Promise<void>
}

const NOTHING: Page = { version: '', isWhole: true, items: [], hasOlder: false, running: [], queued: [], undelivered: [], tasks: [], agents: [], commands: [], mode: '', model: '', effort: '', problem: '' }

async function hearTo(f: Feed, file: number, size: number): Promise<void> {
  for await (const { lines, end } of linesFrom(file, f.end, size)) {
    hearLines(f, lines)
    f.end = end
  }
}

function slim(f: Feed, from = 0): number {
  const to = Math.max(from, f.entries.length - KEEP_WHOLE)
  const started = new Set(f.agentCalls.values())
  for (let i = from; i < to; i++) {
    const { item } = f.entries[i]
    if (!started.has(i) && (item?.kind !== ItemKind.Tool || item.state !== ToolState.Running)) f.entries[i].item = null
  }
  return to
}

async function lastOf(talker: Talker, file: number, base: number, size: number, span = IN_ONE_GO): Promise<{ feed: Feed; isAll: boolean }> {
  const feed = newFeed(talker, await lineStart(file, Math.max(base, size - span)))
  await hearTo(feed, file, size)
  const isAll = size - span <= base
  const { length } = feed.entries
  return isAll || length > PAGE ? { feed, isAll } : lastOf(talker, file, base, size, span * Math.max(2, Math.ceil((PAGE * 1.5) / Math.max(1, length))))
}

const idOf = ({ dev, ino }: Stats): string => `${dev}:${ino}`

async function itemsOf(talk: Talk, entries: readonly Entry[]): Promise<ChatItem[]> {
  const places = [...new Set(entries.flatMap(e => (e.item ? [] : e.done < 0 ? [e.line] : [e.line, e.done])))].sort((a, b) => a - b)
  if (!places.length) return entries.flatMap(e => e.item ?? [])
  const again = newFeed(talk.talker, 0, true)
  await withFile(talk.talker.path, async file => {
    if (idOf(fstatSync(file)) !== talk.file) return
    for (let i = 0; i < places.length; i += AT_ONCE) {
      hearLines(again, await Promise.all(places.slice(i, i + AT_ONCE).map(at => lineAt(file, at))))
    }
  })
  const found = new Map(again.entries.map(e => [e.n, e.item]))
  const items = entries.flatMap(e => e.item ?? found.get(e.n) ?? [])
  if (items.length === entries.length) return items
  talk.file = ''
  throw new Error(t('chat.olderUnread'))
}

const subagentsDir = ({ path, isSub }: Talker): string => (isSub ? dirname(path) : join(path.replace(/\.jsonl$/, ''), 'subagents'))

async function watchSubagents({ feed: f, talker, subs }: Talk): Promise<void> {
  if (!f.agentCalls.size) return
  await readSubagents(subagentsDir(talker), subs, talker.cwd)
  for (const k of subs.values()) {
    const entry = f.entries[f.agentCalls.get(k.toolUseId) ?? -1]
    const item = entry?.item
    if (item?.kind !== ItemKind.Tool) continue
    const agent = subagentOf(k, { at: item.at, isFailed: item.state === ToolState.Failed, end: f.agentEnds.get(k.toolUseId) }, talker.since ?? 0)
    if (JSON.stringify(agent) !== JSON.stringify(item.agent)) Object.assign(entry, { item: { ...item, agent }, rev: ++f.rev })
  }
}

const told = (f: Feed): string => JSON.stringify([f.queued, f.mode, f.model, f.effort, runningIn(f), taskList(f.tasks), agentsNow(f), [...f.background.keys()]])

async function replace(talk: Talk, now: Feed): Promise<boolean> {
  const was = talk.feed
  if (was.unsent >= 0 && unanswered(now)?.n === was.unsent) unsend(now)
  const had = new Map(was.entries.map(e => [e.n, e]))
  for (const e of now.entries) {
    const before = had.get(e.n)
    e.rev = before?.rev ?? 0
    if (e.item?.kind === ItemKind.Tool && before?.item?.kind === ItemKind.Tool) e.item.agent = before.item.agent
  }
  Object.assign(now, { rev: was.rev, cut: was.cut, unsent: was.unsent })
  Object.assign(talk, { feed: now, isAll: true })
  await watchSubagents(talk)
  if (told(was) !== told(now)) now.rev++
  return now.rev !== was.rev
}

const isUndelivered = ({ feed, isStopped }: Talk, q: Queued): boolean => isStopped || isLost(feed, q)

function pageOf(talk: Talk): Omit<Page, 'items' | 'isWhole'> {
  const { run, isAll, feed: f, problem, talker } = talk
  const mine = f.queued.filter(q => typedText(q.text) !== null).map(q => ({ q, text: withoutPasteTags(q.text).trim() }))
  const queued = mine.filter(({ q }) => !isUndelivered(talk, q)).map(({ text }) => withoutImagesLine(text))
  const undelivered = mine.filter(({ q }) => isUndelivered(talk, q)).map(({ q, text }) => ({ n: q.n, text: withoutImagesLine(text).text, images: imagePaths(text) }))
  return { version: `${run}:${f.rev}`, hasOlder: !isAll, running: [...f.started.values()], queued, undelivered, tasks: taskList(f.tasks), agents: agentsNow(f), commands: backgroundNow(f.background, talker.since ?? 0, Date.now()), mode: f.mode, model: f.model, effort: f.effort, problem }
}

function latest(talk: Talk, since: string | undefined): Page {
  const { feed: f, run } = talk
  const page = pageOf(talk)
  const cut = since?.lastIndexOf(':') ?? -1
  const known = since !== undefined && since.slice(0, cut) === run ? Number(since.slice(cut + 1)) : Number.NaN
  const isKnown = Number.isInteger(known) && known >= f.cut && known <= f.rev
  const changed = isKnown ? f.entries.filter(e => e.rev > known) : []
  if (isKnown && changed.length <= PAGE && changed.every(e => e.item)) return { ...page, isWhole: false, items: changed.flatMap(e => e.item ?? []), hasOlder: false }
  return { ...page, isWhole: true, items: f.entries.slice(-PAGE).flatMap(e => e.item ?? []), hasOlder: page.hasOlder || f.entries.length > PAGE }
}

const countBefore = ({ entries }: Feed, before: number): number => {
  const i = entries.findIndex(e => e.n >= before)
  return i < 0 ? entries.length : i
}

export function openFeeds({ claudeDir = CLAUDE_DIR, settled = () => {} }: { claudeDir?: string; settled?: (id: string) => void } = {}): Feeds {
  const talks = new Map<string, Talk>()
  let reading: Promise<void> = Promise.resolve()

  function talkAt(path: string, a: Speaker, isSub = false): Talk {
    const talker: Talker = isSub ? { path, cwd: a.cwd, isSub } : { path, cwd: a.cwd, coder: a.coder }
    const talk = talks.get(path) ?? { id: a.id, isStopped: false, subs: new Map(), talker, run: '', file: '', size: 0, base: 0, isAll: true, feed: newFeed(talker), slimTo: 0, problem: '', turn: Promise.resolve(), rest: null }
    const undelivered = () => talk.feed.queued.filter(q => isUndelivered(talk, q)).length
    const was = undelivered()
    talk.talker.since = a.startedAt ?? 0
    talk.isStopped = a.stopped === true
    if (undelivered() !== was) talk.feed.rev++
    talks.delete(path)
    talks.set(path, talk)
    for (const old of [...talks.keys()].slice(0, Math.max(0, talks.size - MOST_KEPT))) talks.delete(old)
    return talk
  }

  function inTurn<T>(talk: Talk, work: () => Promise<T> | T): Promise<T> {
    const done = talk.turn.then(work)
    talk.turn = Promise.allSettled([done])
    return done
  }

  async function begin(talk: Talk, file: number, id: string, size: number): Promise<void> {
    const base = Math.max(0, size - MOST_READ)
    const { feed, isAll } = await lastOf(talk.talker, file, base, size)
    Object.assign(talk, { run: randomBytes(6).toString('hex'), subs: new Map(), file: id, base, isAll, feed, slimTo: slim(feed), rest: null })
    if (!isAll) void readRest(talk)
  }

  async function follow(talk: Talk): Promise<void> {
    const { path } = talk.talker
    try {
      const seen = statSync(path)
      if (talk.file !== idOf(seen) || talk.size !== seen.size) await withFile(path, async file => {
        const now = fstatSync(file)
        const [id, size] = [idOf(now), now.size]
        if (talk.file !== id || size < talk.feed.end) await begin(talk, file, id, size)
        else if (size !== talk.size) {
          await hearTo(talk.feed, file, size)
          talk.slimTo = slim(talk.feed, talk.slimTo)
        }
        talk.size = size
      })
      await watchSubagents(talk)
      talk.problem = ''
    } catch (err) {
      warnOnce(log, 'transcript unreadable', err, { path })
      talk.run ||= randomBytes(6).toString('hex')
      talk.problem = errorMessage(err)
    }
  }

  async function readAll(talk: Talk): Promise<void> {
    const started = performance.now()
    const { run, base, talker } = talk
    const isKept = () => talk.run === run && talks.get(talker.path) === talk
    if (!isKept()) return
    await withFile(talker.path, async file => {
      if (idOf(fstatSync(file)) !== talk.file) return
      const all = newFeed(talker, await lineStart(file, base))
      let slimTo = 0
      for await (const { lines, end } of linesFrom(file, all.start, talk.feed.end, IN_BACKGROUND)) {
        if (!isKept()) return
        hearLines(all, lines)
        all.end = end
        slimTo = slim(all, slimTo)
      }
      await inTurn(talk, async () => {
        if (!isKept()) return
        await hearTo(all, file, talk.feed.end)
        if (all.end !== talk.feed.end) return
        slimTo = slim(all, slimTo)
        const isNew = await replace(talk, all)
        talk.slimTo = slimTo
        log.debug('long chat read', { path: talker.path, n: all.entries.length, ms: Math.round(performance.now() - started) })
        if (isNew) settled(talk.id)
      })
    })
  }

  function readRest(talk: Talk): Promise<void> {
    if (talk.rest) return talk.rest
    const rest = reading
      .then(() => readAll(talk))
      .catch((err: unknown) => warnOnce(log, 'long chat not read', err, { path: talk.talker.path }))
      .finally(() => {
        if (talk.rest === rest) talk.rest = null
      })
    talk.rest = rest
    reading = rest
    return rest
  }

  async function older(talk: Talk, before: number): Promise<Page> {
    const isHere = await inTurn(talk, async () => {
      await follow(talk)
      return talk.isAll || countBefore(talk.feed, before) >= PAGE
    })
    if (!isHere) await readRest(talk)
    return inTurn(talk, async () => {
      const to = countBefore(talk.feed, before)
      const from = Math.max(0, to - PAGE)
      const page = pageOf(talk)
      const items = await itemsOf(talk, talk.feed.entries.slice(from, to))
      const hasOlder = page.hasOlder || from > 0
      if (!items.length && hasOlder) throw new Error(talk.problem || t('chat.olderUnread'))
      return { ...page, isWhole: false, items, hasOlder }
    })
  }

  const pathOf = (a: Speaker): string | null => findTranscript(join(claudeDir, 'projects'), { sessionId: a.id, cwd: a.cwd, coder: a.coder })

  function pageFor(talk: Talk, { since, before }: Asked): Promise<Page> {
    if (before !== undefined) return older(talk, before)
    return inTurn(talk, async () => {
      await follow(talk)
      return latest(talk, since)
    })
  }

  return {
    pathsOf: a => {
      const path = pathOf(a)
      if (!path) return []
      const talk = talks.get(path)
      return talk?.feed.agentCalls.size ? [path, subagentsDir(talk.talker)] : [path]
    },
    page: async (a, asked) => {
      const path = pathOf(a)
      return path ? pageFor(talkAt(path, a), asked) : NOTHING
    },
    subagent: async (a, id, asked) => {
      const main = pathOf(a)
      if (!main) return null
      const talk = talkAt(main, a)
      const dir = subagentsDir(talk.talker)
      const isKnown = await inTurn(talk, async () => {
        await follow(talk)
        if (!talk.subs.has(id)) await readSubagents(dir, talk.subs, a.cwd)
        return talk.subs.has(id)
      })
      const path = join(dir, `${id}.jsonl`)
      return isKnown && existsSync(path) ? pageFor(talkAt(path, a, true), asked) : null
    },
    running: async a => {
      const path = pathOf(a)
      if (!path) return []
      const talk = talkAt(path, a)
      return inTurn(talk, async () => {
        await follow(talk)
        return runningIn(talk.feed)
      })
    },
    unanswered: async a => {
      const path = pathOf(a)
      if (!path) return null
      const talk = talkAt(path, a)
      return inTurn(talk, async () => {
        await follow(talk)
        return unanswered(talk.feed)
      })
    },
    unsend: async (a, n) => {
      const path = pathOf(a)
      if (!path) return
      const talk = talkAt(path, a)
      await inTurn(talk, () => {
        if (unanswered(talk.feed)?.n === n) unsend(talk.feed)
      })
    },
    setModel: async (a, model, effort) => {
      const path = pathOf(a)
      if (!path) return
      const talk = talkAt(path, a)
      await inTurn(talk, async () => {
        await follow(talk)
        switchModel(talk.feed, model, effort)
      })
    },
    setMode: async (a, mode) => {
      const path = pathOf(a)
      if (!path) return
      const talk = talkAt(path, a)
      await inTurn(talk, async () => {
        await follow(talk)
        setMode(talk.feed, mode)
      })
    },
  }
}
