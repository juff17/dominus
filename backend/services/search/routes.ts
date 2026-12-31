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
import { type Chat, type ChatIndex, chatIndex } from './chat-index.ts'

const serve = serving(SEARCH_API)
const WAIT_MS = 300
const MOST = 20

const isChat = (a: Agent): boolean => !a.watcher && !a.draftWriter && !isHiddenRole(a.role)

export function searchRoutes(ctx: Context, past: Pick<History, 'list'>, claudeDir = CLAUDE_DIR, file = join(STATE, 'chats.db')): Part {
  let index: ChatIndex | null = null
  let isReading = false
  let reads = 0
  const opened = (): ChatIndex => {
    index ??= chatIndex({ file, log: ctx.log, saidOn: (line, chat) => saidOn(line, chat.path, chat.coder) })
    return index
  }

  async function upToDate(chats: readonly Chat[]): Promise<void> {
    const work = opened().sync(chats)
    const isDone = await Promise.race([work.then(() => true), sleep(WAIT_MS, false)])
    if (isDone || isReading) return
    isReading = true
    void work.finally(() => {
      isReading = false
      reads++
      ctx.publish()
    })
  }

  const routes = [
    serve('GET /v1/search', async ({ query, answer }) => {
      const live = ctx.agents()
      const listed = [
        ...live.filter(isChat).map(a => ({ id: a.id, title: a.title, repo: a.repo, cwd: a.cwd, coder: a.coder, how: null })),
        ...past.list(new Set(live.map(a => a.id))).filter(p => p.kind === PastKind.Agent),
      ]
      const chats = listed.flatMap(a => {
        const path = findTranscript(projectsOf(claudeDir), { sessionId: a.id, cwd: a.cwd, coder: a.coder })
        return path ? [{ id: a.id, path, coder: a.coder, title: a.title, repo: a.repo, how: a.how }] : []
      })
      await upToDate(chats)
      const byId = new Map(chats.map(c => [c.id, c]))
      const found = opened().search(query.q, MOST).flatMap(({ id, said }) => {
        const c = byId.get(id)
        return c ? [{ id, title: c.title, repo: c.repo, at: statSync(c.path, { throwIfNoEntry: false })?.mtimeMs ?? 0, how: c.how, said }] : []
      })
      return answer(200, { chats: found, isReading })
    }),
  ]
  return { routes, resources: [resource('search', () => reads)] }
}
