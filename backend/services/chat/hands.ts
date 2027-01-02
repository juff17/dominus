import { randomBytes } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Agent } from '../../agents/classify.ts'
import type { Host } from '../../agents/coders/host.ts'
import { showsAntigravityPermission } from '../../agents/coders/antigravity.ts'
import { type ModelMenu, askedOn, asksSwitch, choicesOn, limitOn, modeOn, modelMenuOn, plainScreen, promptBox, promptId, questionOn, showsWords, squash, tickedOn } from '../../agents/screen.ts'
import { file } from '../../core/contract.ts'
import { brief } from '../../core/plain.ts'
import type { RunResult } from '../../core/proc.ts'
import { t } from '../../core/text.ts'
import type { Tmux } from '../../core/tmux.ts'
import { EFFORTS, type Effort, type ModelId } from '../../settings/models.ts'
import type { Question } from './items.ts'

const LOOK_MS = 120
const OPEN_MS = 6000
const TAKE_MS = 4000
const TEMP_SECONDS = '120'
const MENU_MS = 1200
const REDRAW_MS = 300
const CLEARS = '20'
const CLEAR_MS = 400
const CLOSES = 3
const CLIENT = ['-x', '160', '-y', '50']
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

type Reached = Pick<Agent, 'id' | 'jobId' | 'pane' | 'cwd' | 'coder'>
type Waits = { takeMs?: number; menuMs?: number; openMs?: number }
type HandsWorld = Waits & { tabs: Tmux; hosted: Tmux; hidden: Tmux; host: Pick<Host, 'has'>; claude: () => string }
export type Done = { ok: true; isMenu?: boolean; isUnsent?: boolean } | { ok: false; why: string; isTyped?: boolean; isUnsent?: boolean }
type Switched = Done & { model?: string; effort?: string }

const done: Done = { ok: true }
const refused = (why: string): Done => ({ ok: false, why })

type Hands = {
  look: () => Promise<string>
  key: (key: string) => Promise<void>
  clear: () => Promise<void>
  submit: () => Promise<void>
  paste: (text: string) => Promise<void>
}

class HandsError extends Error {}

const worked = (r: RunResult): RunResult => {
  if (!r.ok) throw new HandsError(brief(r.err) || t('chat.noTerminal'))
  return r
}

const cleanText = (text: string): string => text.replace(/\r\n?/g, '\n').replace(CONTROLS, '')

const inOrder = <T>(items: readonly T[], use: (x: T, i: number) => Promise<void>): Promise<void> => items.reduce((before, x, i) => before.then(() => use(x, i)), Promise.resolve())

const CHOOSING = '❯ 1. '
const MODE_PRESSES = 4

function handsOn(tmux: Tmux, target: string): Hands {
  const unscroll = (): Promise<RunResult> => tmux('if-shell', '-F', '-t', target, '#{pane_in_mode}', `send-keys -t ${target} -X cancel`)
  return {
    look: async () => worked(await tmux('capture-pane', '-e', '-p', '-t', target)).out,
    key: async key => {
      await unscroll()
      worked(await tmux('send-keys', '-t', target, key))
    },
    clear: async () => {
      await unscroll()
      worked(await tmux('send-keys', '-N', CLEARS, '-t', target, 'C-u'))
    },
    submit: async () => void worked(await tmux('if-shell', '-F', '-t', target, `#{C:${CHOOSING}}`, '', `send-keys -t ${target} Enter`)),
    paste: async text => {
      await unscroll()
      const buffer = `chat-${randomBytes(4).toString('hex')}`
      const folder = file('pastes')
      const path = join(folder, buffer)
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 })
        writeFileSync(path, cleanText(text), { mode: 0o600, flag: 'wx' })
        worked(await tmux('load-buffer', '-b', buffer, path))
      } finally {
        rmSync(path, { force: true })
      }
      const pasted = await tmux('paste-buffer', '-p', '-d', '-b', buffer, '-t', target)
      if (!pasted.ok) await tmux('delete-buffer', '-b', buffer)
      worked(pasted)
    },
  }
}

async function through<T>(w: HandsWorld, a: Reached, use: (h: Hands) => Promise<T>): Promise<T> {
  if (a.jobId && w.host.has(a.jobId)) return use(handsOn(w.hosted, `${a.jobId}:`))
  if (a.pane) return use(handsOn(w.tabs, a.pane.pane))
  if (!a.jobId || a.coder) throw new HandsError(t('chat.noTerminal'))
  const name = `chat-${randomBytes(4).toString('hex')}`
  worked(await w.hidden('-f', '/dev/null', 'new-session', '-d', '-s', name, ...CLIENT, ...(a.cwd ? ['-c', a.cwd] : []), '--', 'timeout', '--foreground', TEMP_SECONDS, w.claude(), 'attach', a.jobId))
  try {
    const hands = handsOn(w.hidden, `=${name}:`)
    await opened(hands, w.openMs)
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

const isBlank = (screen: string): boolean => !plainScreen(screen).trim()

async function opened(h: Hands, openMs = OPEN_MS): Promise<string> {
  await seen(h, openMs, s => promptBox(s) !== null || choicesOn(s).length > 0 || limitOn(s) !== null)
  const now = await h.look()
  if (isBlank(now)) throw new HandsError(t('chat.noTerminal'))
  return now
}

async function step(h: Hands, ms: number, act: () => Promise<void>): Promise<void> {
  const was = await h.look()
  await act()
  if (!(await seen(h, ms, s => s !== was))) throw new HandsError(t('chat.notTaken'))
}

const INTERRUPTED = 'Interrupted'
const INTERRUPTS = /\besc to interrupt\b/

const isReady = (screen: string): boolean => promptBox(screen)?.typed === ''

const leftTyped = (): Done => ({ ok: false, why: t('chat.leftTyped'), isTyped: true })

async function sendBlind(h: Hands, takeMs: number, text: string): Promise<Done> {
  const isAsking = (s: string): boolean => choicesOn(s).length > 0 || showsAntigravityPermission(plainScreen(s))
  if (isAsking(await h.look())) return refused(t('chat.menuOpen'))
  await step(h, takeMs, () => h.paste(text))
  if (isAsking(await h.look())) return leftTyped()
  await step(h, takeMs, () => h.submit())
  return done
}

const BASH_LINE = /─{8,}[^\n]*\n\s*!/

const isPanel = (screen: string): boolean => {
  const plain = plainScreen(screen)
  return !!plain.trim() && !INTERRUPTS.test(plain) && !BASH_LINE.test(plain) && promptBox(screen) === null && askedOn(screen) === null && !choicesOn(screen).length && limitOn(screen) === null
}

const stays = async (h: Hands, isSo: (screen: string) => boolean): Promise<boolean> => isSo(await h.look()) && !(await seen(h, REDRAW_MS, s => !isSo(s)))

async function closeMenu(h: Hands, takeMs: number, isOpen: (screen: string) => boolean, left = CLOSES): Promise<void> {
  if (!left || !(await stays(h, isOpen))) return
  await h.key('Escape')
  await seen(h, takeMs / CLOSES, s => promptBox(s) !== null)
  return closeMenu(h, takeMs, isOpen, left - 1)
}

async function sendText(h: Hands, { takeMs = TAKE_MS, menuMs = MENU_MS, openMs }: Waits, menus: Map<string, string>, id: string, text: string, denies: string): Promise<Done> {
  const opener = menus.get(id)
  if (!denies) await closeMenu(h, takeMs, s => isPanel(s) || (!!opener && promptId(s) === opener))
  menus.delete(id)
  const now = await opened(h, openMs)
  if (!isReady(now)) {
    if (promptBox(now)) return refused(t('chat.halfTyped'))
    if (!choicesOn(now).length || !denies) return refused(t(denies ? 'desktop.api.promptChanged' : 'chat.menuOpen'))
    if (promptId(now) !== denies) return refused(t('desktop.api.promptChanged'))
    await h.key('Escape')
    if (!(await seen(h, takeMs, isReady))) return refused(t('chat.menuOpen'))
  }
  const wasWorking = INTERRUPTS.test(plainScreen(now))
  await h.paste(text)
  if (!(await seen(h, takeMs, s => !!promptBox(s)?.typed))) return leftTyped()
  const isMenu = (s: string): boolean => text.startsWith('/') && promptBox(s) === null
  const isSent = (s: string): boolean => isReady(s) || isMenu(s)
  await h.submit()
  if (!(await seen(h, takeMs / 2, isSent))) {
    await h.submit()
    if (!(await seen(h, takeMs / 2, isSent))) return leftTyped()
  }
  if (!text.startsWith('/')) return done
  const isOpened = (await seen(h, menuMs, isMenu)) && !(await seen(h, REDRAW_MS, s => !isMenu(s)))
  if (isOpened && !wasWorking) menus.set(id, promptId(await h.look()))
  return { ok: true, isMenu: isOpened }
}

const interruptions = (s: string): number => plainScreen(s).split(INTERRUPTED).length

const PASTED = /^\[Pasted text #\d+[^\]]*\]/
const holds = (screen: string, text: string): boolean => {
  const typed = promptBox(screen)?.typed
  return !!typed && (squash(typed) === squash(text) || PASTED.test(typed))
}

async function emptied(h: Hands, until: number): Promise<boolean> {
  await h.clear()
  if ((await seen(h, CLEAR_MS, isReady)) && !(await seen(h, REDRAW_MS, s => !isReady(s)))) return true
  return performance.now() < until && emptied(h, until)
}

async function stopTurn(h: Hands, { takeMs = TAKE_MS, openMs }: Waits, unanswered: () => Promise<string | null>): Promise<Done> {
  const shown = await h.look()
  const was = isBlank(shown) ? await opened(h, openMs) : shown
  await h.key('Escape')
  const isStopped = (s: string): boolean => !choicesOn(s).length && (!INTERRUPTS.test(plainScreen(s)) || showsWords(s, INTERRUPTED))
  if (!(await seen(h, takeMs, isStopped))) return refused(t('chat.notStopped'))
  const text = isReady(was) ? await unanswered() : null
  if (text === null) return done
  const isBack = (s: string): boolean => holds(s, text)
  const isOver = (s: string): boolean => isBack(s) || interruptions(s) > interruptions(was)
  if (!(await seen(h, takeMs, isOver)) || !isBack(await h.look())) return done
  const isEmpty = await emptied(h, performance.now() + takeMs)
  return isEmpty ? { ok: true, isUnsent: true } : { ...refused(t('chat.halfTyped')), isUnsent: true }
}

async function switchMode(h: Hands, takeMs: number, mode: string, presses = MODE_PRESSES): Promise<Done> {
  const now = await h.look()
  if (!promptBox(now)) return refused(t('chat.menuOpen'))
  const was = modeOn(now)
  if (was === mode) return done
  if (!was || !presses) return refused(t('chat.noMode'))
  await h.key('BTab')
  if (!(await seen(h, takeMs, s => modeOn(s) !== was))) return refused(t('chat.notTaken'))
  return switchMode(h, takeMs, mode, presses - 1)
}

async function towards(h: Hands, takeMs: number, [back, on]: readonly [string, string], away: (menu: ModelMenu) => number | null): Promise<boolean> {
  const menu = modelMenuOn(await h.look())
  const far = menu && away(menu)
  if (far === null) return false
  if (far === 0) return true
  await h.key(far < 0 ? back : on)
  const isNearer = (s: string): boolean => {
    const now = modelMenuOn(s)
    const left = now && away(now)
    return left !== null && Math.abs(left) < Math.abs(far)
  }
  return (await seen(h, takeMs, isNearer)) && towards(h, takeMs, [back, on], away)
}

type ModelPick = { model?: ModelId; effort?: Effort }

async function chooseModel(h: Hands, takeMs: number, { model, effort }: ModelPick): Promise<Switched> {
  if (model) {
    if (!modelMenuOn(await h.look())?.models.includes(model)) return refused(t('chat.noModel'))
    if (!(await towards(h, takeMs, ['Up', 'Down'], m => m.models.indexOf(model) - m.at))) return refused(t('chat.notTaken'))
  }
  if (effort && !(await towards(h, takeMs, ['Left', 'Right'], m => (m.effort ? EFFORTS.indexOf(effort) - EFFORTS.indexOf(m.effort) : null)))) return refused(t('chat.notTaken'))
  const menu = modelMenuOn(await h.look())
  if (!menu) return refused(t('chat.notTaken'))
  const name = menu.names[menu.at] ?? ''
  await h.key('s')
  const isSaid = (s: string): boolean => isReady(s) && squash(plainScreen(s)).includes(squash(`Set model to ${name}`))
  if (!(await seen(h, takeMs, s => asksSwitch(s) || isSaid(s)))) return refused(t('chat.notTaken'))
  if (asksSwitch(await h.look())) {
    await h.key('1')
    if (!(await seen(h, takeMs, isSaid))) return refused(t('chat.notTaken'))
  }
  return { ok: true, model: name, effort: menu.effort }
}

async function leaveModel(h: Hands, takeMs: number): Promise<void> {
  await closeMenu(h, takeMs, s => promptBox(s) === null)
  if (promptBox(await h.look())?.typed === '/model') await h.clear()
}

async function setModel(h: Hands, { takeMs = TAKE_MS, openMs }: Waits, wanted: ModelPick): Promise<Switched> {
  const now = await opened(h, openMs)
  if (!isReady(now)) return refused(t(promptBox(now) ? 'chat.halfTyped' : 'chat.menuOpen'))
  let how: Switched = refused(t('chat.notTaken'))
  try {
    await h.paste('/model')
    if (!(await seen(h, takeMs, s => !!promptBox(s)?.typed))) return how
    const isOpen = (s: string): boolean => modelMenuOn(s) !== null
    await h.submit()
    if (!(await seen(h, takeMs / 2, isOpen))) {
      if (promptBox(await h.look())?.typed) await h.submit()
      if (!(await seen(h, takeMs / 2, isOpen))) return how
    }
    how = await chooseModel(h, takeMs, wanted)
    return how
  } finally {
    if (!how.ok) await leaveModel(h, takeMs)
  }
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
  const isFirst = (s: string): boolean => squash(askedOn(s) ?? '') === squash(questions[0].question)
  if (isReviewed && !isOnlyShown)
    await inOrder(questions, async () => {
      if (!isFirst(await h.look())) await step(h, takeMs, () => h.key('Left'))
    })
  await inOrder(questions, async (q, i) => {
    const { picks, other } = given[i]
    await pick(h, takeMs, q, picks, other)
    if (!q.isMany) return
    await step(h, takeMs, () => h.key(other ? 'Enter' : 'Right'))
    if (other || !isReviewed) await h.key('Enter')
  })
  const last = questions[questions.length - 1].question
  const isLast = (s: string): boolean => questionOn(s) === null && /^submit answers$/i.test(choicesOn(s)[0]?.label ?? '')
  const isNext = (s: string): boolean => !isLast(s) && !!askedOn(s) && squash(askedOn(s) ?? '') !== squash(last)
  if (isOnlyShown && isReviewed) {
    if (!(await seen(h, takeMs, s => isLast(s) || isNext(s)))) return refused(t('chat.notTaken'))
    const now = await h.look()
    if (!isLast(now) || !isAllAnswered(now)) return done
    await h.key('1')
  } else if (isReviewed) {
    if (!(await seen(h, takeMs, isLast))) return refused(t('chat.questionGone'))
    await h.key('1')
  }
  return (await seen(h, takeMs, s => askedOn(s) === null)) ? done : refused(t('chat.notTaken'))
}

export type Chat = {
  send: (a: Reached, text: string, denies?: string) => Promise<Done>
  stop: (a: Reached, unanswered: () => Promise<string | null>) => Promise<Done>
  screen: (a: Reached) => Promise<string>
  setMode: (a: Reached, mode: string) => Promise<Done>
  setModel: (a: Reached, wanted: ModelPick) => Promise<Switched>
  choose: (a: Reached, n: number, prompt: string) => Promise<Done>
  answer: (a: Reached, questions: readonly Question[], given: readonly Given[], isOnlyShown?: boolean) => Promise<Done>
}

export function chatHands(w: HandsWorld): Chat {
  const lines = new Map<string, Promise<unknown>>()
  const menus = new Map<string, string>()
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
  const safely = <T extends Done>(a: Reached, use: (h: Hands) => Promise<T>): Promise<T | Done> =>
    inTurn(a, use).catch((err: unknown) => {
      if (err instanceof HandsError) return refused(err.message)
      throw err
    })
  return {
    send: (a, text, denies = '') => safely(a, h => (a.coder ? sendBlind(h, w.takeMs ?? TAKE_MS, text) : sendText(h, w, menus, a.id, text, denies))),
    stop: (a, unanswered) => safely(a, h => stopTurn(h, w, unanswered)),
    screen: a => inTurn(a, h => h.look()),
    setMode: (a, mode) => safely(a, h => (a.coder ? Promise.resolve(refused(t('chat.noMode'))) : switchMode(h, w.takeMs ?? TAKE_MS, mode))),
    setModel: (a, wanted) => safely(a, h => (a.coder ? Promise.resolve(refused(t('chat.noModel'))) : setModel(h, w, wanted))),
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
