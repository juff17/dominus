import { createHash } from 'node:crypto'
import { type Agent, AgentState } from '../../agents/classify.ts'
import { choicesOn, dialogOn, limitOn, promptId, questionOn, showsWords, squash } from '../../agents/screen.ts'
import { warnOnce } from '../../core/log.ts'
import { imagePaths, imagesLine, renumber, withoutImagesLine } from '../../core/images.ts'
import { t } from '../../core/text.ts'
import { type Ask, CHAT_API, type CommandList } from './api.ts'
import { askClaude, commandLists } from './commands.ts'
import { openFeeds } from './feed.ts'
import { type Chat, type Done, type Given, chatHands } from './hands.ts'
import type { Prompt, ToolItem } from './hear.ts'
import type { Question } from './items.ts'
import { openChats } from './open-chats.ts'
import { agentClients } from '../../agents/clients.ts'
import type { Context } from '../../server/context.ts'
import { conflict, invalid, notFound } from '../../server/http.ts'
import type { Part } from '../../server/module.ts'
import { serving } from '../../server/serve.ts'

const serve = serving(CHAT_API)

type Lists = (a: Agent) => Promise<CommandList>

function permissionOf(a: Agent, screen: string, running: readonly ToolItem[]): Ask {
  const choices = choicesOn(screen)
  if (!choices.length) return { kind: 'terminal' }
  const id = promptId(screen)
  const dialog = dialogOn(screen)
  const shown = squash(dialog)
  const command = running.find(i => i.name === 'Bash' && [i.about, ''].some(about => shown === squash(`Bash command ${about} ${i.input}`)))
  if (command) return { kind: 'permission', id, tool: command.name, what: command.input, about: command.about, isScreen: false, choices }
  return { kind: 'permission', id, tool: '', what: dialog, about: a.via, isScreen: true, choices }
}

const SHOWN = 'shown-'

function onlyShown(screen: string): { id: string; question: Question } | null {
  const q = questionOn(screen)
  if (!q) return null
  const { question, isMany, options } = q
  return { id: `${SHOWN}${createHash('sha256').update(JSON.stringify([question, options])).digest('hex').slice(0, 16)}`, question: { question, header: '', isMany, options } }
}

function askOf(a: Agent, screen: string, running: readonly ToolItem[]): Ask {
  const question = running.find(i => i.questions.length > 0 && i.questions.some(q => showsWords(screen, q.question)))
  if (question) return { kind: 'question', id: question.id, prompt: promptId(screen), questions: question.questions }
  const only = onlyShown(screen)
  return only ? { kind: 'question', id: only.id, prompt: promptId(screen), questions: [only.question] } : permissionOf(a, screen, running)
}

function isAnswer(q: Question, { picks, other }: Given): boolean {
  if (picks.some(p => p >= q.options.length)) return false
  const n = picks.length + (other.trim() ? 1 : 0)
  return q.isMany ? n > 0 : n === 1
}

type ChatWorld = { chat: Chat; lists: Lists }

function chatWorld(ctx: Context): ChatWorld {
  const clients = agentClients(ctx.log)
  const read = commandLists({ ask: cwd => askClaude(clients.claude(), cwd) })
  return { chat: chatHands(clients), lists: a => (a.coder ? Promise.resolve({ commands: [], isPartial: false }) : read(a.cwd)) }
}

export function chatRoutes(ctx: Context, { chat, lists }: ChatWorld = chatWorld(ctx)): Part {
  const tell = (id: string) => ctx.outdated('chat', id)
  const feeds = openFeeds({ settled: tell })
  const watched = openChats(tell)
  const need = (id: string): Agent => {
    const a = ctx.agent(id)
    if (!a) throw notFound(t('desktop.api.agentGone'))
    return a
  }
  const live = (id: string): Agent => {
    const a = need(id)
    if (a.stopped) throw conflict('stopped', t('chat.stopped', { title: a.title }))
    return a
  }
  const does = async (what: string, a: Agent, work: Promise<Done>) => {
    const started = performance.now()
    const r = await work
    const why = r.ok ? '' : r.why
    ctx.log[r.ok ? 'info' : 'warn']('chat action ran', { action: what, id: a.id, ok: r.ok, ms: Math.round(performance.now() - started), ...(why ? { err: why } : {}) })
    return { isOk: r.ok, message: why }
  }
  const looks = new Map<string, Promise<Ask | null>>()
  const askOnce = (a: Agent): Promise<Ask | null> => {
    const under = looks.get(a.id)
    if (under) return under
    const look = askFor(a).finally(() => looks.delete(a.id))
    looks.set(a.id, look)
    return look
  }
  const askFor = async (a: Agent): Promise<Ask | null> => {
    if (a.stopped || a.state !== AgentState.Needs) return null
    try {
      return askOf(a, await chat.screen(a), await feeds.running(a))
    } catch (err) {
      warnOnce(ctx.log, 'agent screen unreadable', err, { id: a.id })
      return { kind: 'terminal' }
    }
  }
  const limits = new Map<string, Promise<string | null>>()
  const limitOnce = (a: Agent): Promise<string | null> => {
    const under = limits.get(a.id)
    if (under) return under
    const look = limitFor(a).finally(() => limits.delete(a.id))
    limits.set(a.id, look)
    return look
  }
  const limitFor = async (a: Agent): Promise<string | null> => {
    if (a.stopped || a.state === AgentState.Working || a.state === AgentState.Needs) return null
    return limitOn(await chat.screen(a))
  }
  const routes = [
    serve('GET /v1/agents/{agentId}/chat', async ({ params, query: { subagent, ...asked }, answer }) => {
      const a = need(params.agentId)
      const isAsked = ctx.sendsChanges() && watched.asked(a.id, feeds.pathsOf(a))
      const page = subagent === undefined ? await feeds.page(a, asked) : await feeds.subagent(a, subagent, asked)
      if (!page) throw notFound(t('chat.noSubagent'))
      return answer(200, { ...page, isWatched: isAsked && watched.covers(a.id, feeds.pathsOf(a)) })
    }),

    serve('POST /v1/agents/{agentId}/chat', async ({ params, body, answer }) => {
      const a = live(params.agentId)
      const { text, images } = renumber(body.text, body.images ?? [])
      if (!text.trim() && !images.length) throw invalid('text', t('chat.nothingToSend'))
      const sent = chat.send(a, [text.trim() && text, imagesLine(images)].filter(Boolean).join('\n\n'), body.denies)
      const how = await does('send', a, sent)
      const r = await sent
      return answer(200, { ...how, isMenu: r.ok && r.isMenu === true, isTyped: !r.ok && r.isTyped === true })
    }),

    serve('POST /v1/agents/{agentId}/chat/stop', async ({ params, answer }) => {
      const a = live(params.agentId)
      if (a.state !== AgentState.Working && a.state !== AgentState.Needs) return answer(200, { isOk: true, message: '', unsent: null })
      const back: { prompt: Prompt | null } = { prompt: null }
      const stopped = chat.stop(a, async () => {
        const prompt = await feeds.unanswered(a)
        back.prompt = prompt?.images ? null : prompt
        return back.prompt?.text ?? null
      })
      const how = await does('stop turn', a, stopped)
      const r = await stopped
      if (!back.prompt || !r.isUnsent) return answer(200, { ...how, unsent: null })
      const { n, text } = back.prompt
      await feeds.unsend(a, n)
      tell(a.id)
      return answer(200, { ...how, unsent: { text: withoutImagesLine(text).text, images: imagePaths(text) } })
    }),

    serve('POST /v1/agents/{agentId}/chat/mode', async ({ params, body, answer }) => {
      const a = live(params.agentId)
      const how = await does('set mode', a, chat.setMode(a, body.mode))
      if (how.isOk) {
        await feeds.setMode(a, body.mode)
        tell(a.id)
      }
      return answer(200, how)
    }),

    serve('POST /v1/agents/{agentId}/chat/model', async ({ params, body, answer }) => {
      const a = live(params.agentId)
      const set = chat.setModel(a, body)
      const how = await does('set model', a, set)
      const r = await set
      if (r.ok && 'effort' in r) {
        await feeds.setModel(a, r.model ?? '', r.effort ?? '')
        tell(a.id)
      }
      return answer(200, how)
    }),

    serve('GET /v1/agents/{agentId}/chat/ask', async ({ params, answer }) => answer(200, { ask: await askOnce(need(params.agentId)) })),

    serve('GET /v1/agents/{agentId}/chat/limit', async ({ params, answer }) => answer(200, { continuing: await limitOnce(need(params.agentId)) })),

    serve('POST /v1/agents/{agentId}/chat/choose', async ({ params, body, answer }) => {
      const a = live(params.agentId)
      if (a.state !== AgentState.Needs) throw conflict('not-waiting', t('hub.notes.answerKeys'))
      return answer(200, await does('choose', a, chat.choose(a, body.n, body.id)))
    }),

    serve('POST /v1/agents/{agentId}/chat/answers', async ({ params, body, answer }) => {
      const a = live(params.agentId)
      const only = body.id.startsWith(SHOWN) ? onlyShown(await chat.screen(a)) : null
      const questions = only ? (only.id === body.id ? [only.question] : []) : ((await feeds.running(a)).find(i => i.id === body.id)?.questions ?? [])
      if (a.state !== AgentState.Needs || !questions.length) throw conflict('not-waiting', t('chat.questionGone'))
      const isComplete = questions.length === body.answers.length && questions.every((q, i) => isAnswer(q, body.answers[i]))
      if (!isComplete) throw invalid('answers', t('chat.answerAll'))
      return answer(200, await does('answer', a, chat.answer(a, questions, body.answers.map(x => ({ picks: x.picks, other: x.other.replace(/\s+/g, ' ').trim() })), only !== null)))
    }),

    serve('GET /v1/agents/{agentId}/commands', async ({ params, answer }) => answer(200, await lists(need(params.agentId)))),
  ]
  return { routes }
}
