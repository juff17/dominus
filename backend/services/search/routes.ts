import { statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Agent } from '../../agents/classify.ts'
import { type History, PastKind, projectsOf } from '../../agents/history.ts'
import { isHiddenRole } from '../../agents/roles.ts'
import { findTranscript } from '../../agents/tail.ts'
import { CLAUDE_DIR, STATE } from '../../core/paths.ts'
import { saidOn } from '../../agents/turns.ts'
import type { Context } from '../../server/context.ts'
import { type Part, resource } from '../../server/module.ts'
import { serving } from '../../server/serve.ts'
import { SEARCH_API } from './api.ts'
import { type Chat, type ChatIndex, type Found, chatIndex, isDamaged, removeIndex } from './chat-index.ts'

const serve = serving(SEARCH_API)
const WAIT_MS = 300
const MOST = 60
const FIRST_READ_MS = 15_000
const READ_EVERY_MS = 10 * 60_000

const isChat = (a: Agent): boolean => !a.watcher && !a.draftWriter && !isHiddenRole(a.role)

export function searchRoutes(ctx: Context, past: Pick<History, 'list' | 'readAhead' | 'version'>, claudeDir = CLAUDE_DIR, file = join(STATE, 'chats.db'), waitMs = WAIT_MS): Part {
  let index: ChatIndex | null = null
  let isReading = false
  let isAhead = false
  let reads = 0

  const opened = (): ChatIndex => {
    index ??= chatIndex({ file, log: ctx.log, saidOn: (line, chat) => saidOn(line, chat.path, chat.coder) })
    return index
  }

  function healed(err: unknown, used: ChatIndex | null): boolean {
    if (!isDamaged(err)) return false
    if (index !== used) return true
    ctx.log.warn('chat index damaged', { path: file, err })
    index?.close()
    index = null
    removeIndex(file)
    return true
  }

  function openedWhole(): ChatIndex {
    const before = index
    try {
      return opened()
    } catch (err) {
      if (!healed(err, before)) throw err
      return opened()
    }
  }

  async function finish(work: Promise<void>, used: ChatIndex): Promise<void> {
    isReading = true
    try {
      await work
      reads++
    } catch (err) {
      if (!healed(err, used)) ctx.log.warn('chats not indexed', { err })
    }
    isReading = false
    ctx.publish()
  }

  async function searchOnce(chats: readonly Chat[], q: string): Promise<Found[]> {
    const used = opened()
    const work = used.sync(chats)
    const isDone = await Promise.race([work.then(() => true), sleep(waitMs, false)])
    if (!isDone && !isReading) void finish(work, used)
    return used.search(q, MOST)
  }

  async function search(chats: readonly Chat[], q: string): Promise<Found[]> {
    const before = index
    try {
      return await searchOnce(chats, q)
    } catch (err) {
      if (!healed(err, before ?? index)) throw err
      return searchOnce(chats, q)
    }
  }

  function allChats() {
    const live = ctx.agents()
    const listed = [
      ...live.filter(isChat).map(a => ({ id: a.id, title: a.title, repo: a.repo, cwd: a.cwd, coder: a.coder, how: null })),
      ...past.list(new Set(live.map(a => a.id))).filter(p => p.kind === PastKind.Agent),
    ]
    return listed.flatMap(a => {
      const path = findTranscript(projectsOf(claudeDir), { sessionId: a.id, cwd: a.cwd, coder: a.coder })
      return path ? [{ id: a.id, path, coder: a.coder, title: a.title, repo: a.repo, how: a.how }] : []
    })
  }

  async function readAhead(): Promise<void> {
    if (!ctx.state() || isReading || isAhead) return
    isAhead = true
    try {
      await past.readAhead(new Set(ctx.agents().map(a => a.id)))
      const used = openedWhole()
      if (!isReading) await finish(used.sync(allChats()), used)
    } catch (err) {
      ctx.log.warn('chats not read ahead', { err })
    } finally {
      isAhead = false
    }
  }

  const routes = [
    serve('GET /v1/search', async ({ query, answer }) => {
      if (!query.q.trim() || !ctx.state()) return answer(200, { chats: [], isReading: false })
      const chats = allChats()
      const byId = new Map(chats.map(c => [c.id, c]))
      const found = (await search(chats, query.q)).flatMap(({ id, said }) => {
        const c = byId.get(id)
        return c ? [{ id, title: c.title, repo: c.repo, at: statSync(c.path, { throwIfNoEntry: false })?.mtimeMs ?? 0, how: c.how, said }] : []
      })
      return answer(200, { chats: found, isReading })
    }),
  ]
  const jobs = [{ name: 'read chats for search', everyMs: READ_EVERY_MS, firstMs: FIRST_READ_MS, run: () => void readAhead() }]
  return { routes, jobs, resources: [resource('search', () => [reads, past.version(), ctx.agents().map(a => a.id).sort()])] }
}
