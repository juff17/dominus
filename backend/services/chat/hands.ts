import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Agent } from '../../agents/classify.ts'
import type { Host } from '../../agents/coders/host.ts'
import { choicesOn, plainScreen, promptBox, promptId, questionOn, showsWords, squash, tickedOn } from '../../agents/screen.ts'
import { brief } from '../../core/plain.ts'
import type { RunResult } from '../../core/proc.ts'
import { t } from '../../core/text.ts'
import type { Tmux } from '../../core/tmux.ts'
import type { Question } from './items.ts'

const LOOK_MS = 120
const OPEN_MS = 10_000
const TAKE_MS = 4000
const MENU_MS = 1200
const REDRAW_MS = 300
const CHUNK_CHARS = 2000
const CLIENT = ['-x', '160', '-y', '50']
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

type Reached = Pick<Agent, 'id' | 'jobId' | 'pane' | 'cwd' | 'coder'>
type HandsWorld = { tabs: Tmux; hosted: Tmux; hidden: Tmux; host: Pick<Host, 'has'>; claude: string; takeMs?: number; menuMs?: number }
export type Done = { ok: true; isMenu?: boolean } | { ok: false; why: string }

const done: Done = { ok: true }
const refused = (why: string): Done => ({ ok: false, why })

type Hands = {
  look: () => Promise<string>
  key: (...keys: string[]) => Promise<void>
  paste: (text: string) => Promise<void>
}

class HandsError extends Error {}

const worked = (r: RunResult): RunResult => {
  if (!r.ok) throw new HandsError(brief(r.err) || t('chat.noTerminal'))
  return r
}

const cleanText = (text: string): string => text.replace(/\r\n?/g, '\n').replace(CONTROLS, '')

const literal = (chunk: string): string => (chunk.endsWith(';') ? `${chunk.slice(0, -1)}\\;` : chunk)

function chunks(text: string): string[] {
  const letters = Array.from(text)
  return Array.from({ length: Math.ceil(letters.length / CHUNK_CHARS) }, (_, i) => letters.slice(i * CHUNK_CHARS, (i + 1) * CHUNK_CHARS).join(''))
}

const inOrder = <T>(items: readonly T[], use: (x: T, i: number) => Promise<void>): Promise<void> => items.reduce((before, x, i) => before.then(() => use(x, i)), Promise.resolve())

function handsOn(tmux: Tmux, target: string): Hands {
  return {
    look: async () => worked(await tmux('capture-pane', '-e', '-p', '-t', target)).out,
    key: async (...keys) => void worked(await tmux('send-keys', '-t', target, ...keys)),
    paste: async text => {
      const buffer = `chat-${randomBytes(4).toString('hex')}`
      await inOrder(chunks(cleanText(text)), async (chunk, i) => void worked(await tmux('set-buffer', ...(i ? ['-a'] : []), '-b', buffer, '--', literal(chunk))))
      worked(await tmux('paste-buffer', '-p', '-d', '-b', buffer, '-t', target))
    },
  }
}

const unscroll = (tmux: Tmux, target: string): Promise<RunResult> => tmux('if-shell', '-F', '-t', target, '#{pane_in_mode}', `send-keys -t ${target} -X cancel`)

async function through<T>(w: HandsWorld, a: Reached, use: (h: Hands) => Promise<T>): Promise<T> {
  if (a.jobId && w.host.has(a.jobId)) {
    await unscroll(w.hosted, `${a.jobId}:`)
    return use(handsOn(w.hosted, `${a.jobId}:`))
  }
  if (a.pane) {
    await unscroll(w.tabs, a.pane.pane)
    return use(handsOn(w.tabs, a.pane.pane))
  }
  if (!a.jobId || a.coder) throw new HandsError(t('chat.noTerminal'))
  const name = `chat-${randomBytes(4).toString('hex')}`
  worked(await w.hidden('-f', '/dev/null', 'new-session', '-d', '-s', name, ...CLIENT, ...(a.cwd ? ['-c', a.cwd] : []), '--', w.claude, 'attach', a.jobId))
  try {
    const hands = handsOn(w.hidden, `=${name}:`)
    await seen(hands, OPEN_MS, s => promptBox(s) !== null || choicesOn(s).length > 0)
    return await use(hands)
  } finally {
    await w.hidden('kill-session', '-t', `=${name}`)
  }
}

async function seen(h: Hands, ms: number, isSo: (screen: string) => boolean, until = performance.now() + ms): Promise<boolean> {
  if (isSo(await h.look())) return true
  if (performance.now() >= until) return false
  // ast-grep-ignore: fixed-wait
  await sleep(LOOK_MS)
  return seen(h, ms, isSo, until)
}

async function step(h: Hands, ms: number, act: () => Promise<void>): Promise<void> {
  const was = await h.look()
  await act()
  if (!(await seen(h, ms, s => s !== was))) throw new HandsError(t('chat.notTaken'))
}

const INTERRUPTS = /\besc to interrupt\b/

const isReady = (screen: string): boolean => promptBox(screen)?.typed === ''

async function sendText(w: HandsWorld, h: Hands, text: string, isBlind: boolean): Promise<Done> {
  const takeMs = w.takeMs ?? TAKE_MS
  if (isBlind) {
    await step(h, takeMs, () => h.paste(text))
    await h.key('Enter')
    return done
  }
  if (!isReady(await h.look())) {
    if (choicesOn(await h.look()).length) {
      await h.key('Escape')
      if (!(await seen(h, takeMs, isReady))) return refused(t('chat.menuOpen'))
    } else return refused(t(promptBox(await h.look()) ? 'chat.halfTyped' : 'chat.menuOpen'))
  }
  await h.paste(text)
  if (!(await seen(h, takeMs, s => !!promptBox(s)?.typed))) return refused(t('chat.notTaken'))
  await h.key('Enter')
  const left = (s: string): boolean => !promptBox(s)?.typed
  if (!(await seen(h, takeMs / 2, left))) {
    await h.key('Enter')
    if (!(await seen(h, takeMs / 2, left))) return refused(t('chat.notTaken'))
  }
  if (!text.startsWith('/')) return done
  const isGone = (s: string): boolean => promptBox(s) === null
  const isMenu = (await seen(h, w.menuMs ?? MENU_MS, isGone)) && !(await seen(h, REDRAW_MS, s => !isGone(s)))
  return { ok: true, isMenu }
}

async function pick(h: Hands, takeMs: number, question: Question, picks: readonly number[], other: string): Promise<void> {
  const isShown = (s: string): boolean => showsWords(s, question.question) && question.options.every(o => showsWords(s, o.label))
  if (!(await seen(h, takeMs, isShown))) throw new HandsError(t('chat.questionGone'))
  const write = async () => {
    await step(h, takeMs, () => h.key(String(question.options.length + 1)))
    await h.paste(other)
    if (!(await seen(h, takeMs, s => showsWords(s, other)))) throw new HandsError(t('chat.notTaken'))
  }
  if (!question.isMany) {
    if (!other) return h.key(String(picks[0] + 1))
    await write()
    return h.key('Enter')
  }
  const ticked = tickedOn(await h.look())
  await inOrder(question.options, async (_, i) => {
    if (ticked.has(i + 1) === picks.includes(i)) return
    await h.key(String(i + 1))
    if (!(await seen(h, takeMs, s => tickedOn(s).has(i + 1) === picks.includes(i)))) throw new HandsError(t('chat.notTaken'))
  })
  if (other) await write()
}

const isAllAnswered = (screen: string): boolean => {
  const tabs = plainScreen(screen).split('\n').findLast(l => /^\s{1,3}Ask\s/.test(l)) ?? ''
  const names = tabs.trim().split(/\s{2,}/).slice(1, -1)
  return names.length > 0 && names.every(n => /[✔✓]$/.test(n))
}

export type Given = { picks: number[]; other: string }

async function giveAnswers(w: HandsWorld, h: Hands, questions: readonly Question[], given: readonly Given[], isOnlyShown: boolean): Promise<Done> {
  const takeMs = w.takeMs ?? TAKE_MS
  const isReviewed = isOnlyShown ? (questionOn(await h.look())?.isOneOfMany ?? false) : questions.length > 1
  await inOrder(questions, async (q, i) => {
    const { picks, other } = given[i]
    await pick(h, takeMs, q, picks, other)
    if (!q.isMany) return
    await step(h, takeMs, () => h.key(other ? 'Enter' : 'Right'))
    if (other || !isReviewed) await h.key('Enter')
  })
  const last = questions[questions.length - 1].question
  const isLast = (s: string): boolean => /submit/i.test(choicesOn(s)[0]?.label ?? '')
  const isAsking = (s: string): boolean => squash(questionOn(s)?.question ?? '') === squash(last)
  const isDone = (s: string): boolean => isLast(s) || !isAsking(s)
  if (isOnlyShown && isReviewed) {
    if (!(await seen(h, takeMs, isDone))) return refused(t('chat.notTaken'))
    const now = await h.look()
    if (!isLast(now) || !isAllAnswered(now)) return done
    await h.key('1')
  } else if (isReviewed) {
    if (!(await seen(h, takeMs, isLast))) return refused(t('chat.questionGone'))
    await h.key('1')
  }
  return (await seen(h, takeMs, s => !isLast(s) && !isAsking(s))) ? done : refused(t('chat.notTaken'))
}

export type Chat = {
  send: (a: Reached, text: string) => Promise<Done>
  stop: (a: Reached) => Promise<Done>
  screen: (a: Reached) => Promise<string>
  choose: (a: Reached, n: number, prompt: string) => Promise<Done>
  answer: (a: Reached, questions: readonly Question[], given: readonly Given[], isOnlyShown?: boolean) => Promise<Done>
}

export function chatHands(w: HandsWorld): Chat {
  const lines = new Map<string, Promise<unknown>>()
  const inTurn = <T>(a: Reached, use: (h: Hands) => Promise<T>): Promise<T> => {
    const next = (lines.get(a.id) ?? Promise.resolve()).then(
      () => through(w, a, use),
      () => through(w, a, use),
    )
    lines.set(a.id, next)
    const clear = () => {
      if (lines.get(a.id) === next) lines.delete(a.id)
    }
    next.then(clear, clear)
    return next
  }
  const safely = (a: Reached, use: (h: Hands) => Promise<Done>): Promise<Done> =>
    inTurn(a, use).catch((err: unknown) => {
      if (err instanceof HandsError) return refused(err.message)
      throw err
    })
  return {
    send: (a, text) => safely(a, h => sendText(w, h, text, a.coder !== undefined)),
    stop: a =>
      safely(a, async h => {
        await h.key('Escape')
        await seen(h, w.takeMs ?? TAKE_MS, s => !INTERRUPTS.test(plainScreen(s)) && !choicesOn(s).length)
        return done
      }),
    screen: a => inTurn(a, h => h.look()),
    choose: (a, n, prompt) =>
      safely(a, async h => {
        const screen = await h.look()
        if (promptId(screen) !== prompt || !choicesOn(screen).some(c => c.n === n)) return refused(t('desktop.api.promptChanged'))
        await h.key(String(n))
        return (await seen(h, w.takeMs ?? TAKE_MS, s => promptId(s) !== prompt)) ? done : refused(t('chat.notTaken'))
      }),
    answer: (a, questions, given, isOnlyShown = false) => safely(a, h => giveAnswers(w, h, questions, given, isOnlyShown)),
  }
}
