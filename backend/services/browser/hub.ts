import { readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { BROWSER_ID, chromePath } from '../../agents/browser-env.ts'
import { errCode, type Logger } from '../../core/log.ts'
import { type Chrome, launchChrome } from './chrome.ts'
import type { Input, Size } from './input.ts'
import { splitCdp, type Split } from './split.ts'
import { type Frame, type Page, type PageView, pageView } from './view.ts'

export const IDLE_MS = 30 * 60_000
export const PROFILE_DAYS = 14
const DAY_MS = 24 * 60 * 60_000

export const Problem = { NoChrome: 'no-chrome', Failed: 'failed', Step: 'step' } as const
export type Problem = (typeof Problem)[keyof typeof Problem]

export type BrowserState = Page & { isRunning: boolean; problem: Problem | null }
type Watcher = { state: (state: BrowserState) => void; frame: (frame: Frame) => void }
type AgentLink = { send: (message: string) => void; close: () => void }
type Attached = { say: (message: string) => void; gone: () => void }

export type Browsers = {
  attach: (id: string, link: AgentLink) => Promise<Attached | null>
  watch: (id: string, watcher: Watcher) => () => void
  act: (id: string, inputs: readonly Input[]) => Promise<Problem | null>
  sweep: () => void
  isAttached: () => boolean
  close: () => void
}

type Running = { chrome: Chrome; split: Split; view: PageView }
type Entry = { id: string; running: Running | null; starting: Promise<Running | Problem> | null; link: AgentLink | null; watchers: Set<Watcher>; size: Size | null; last: Frame | null; tab: string; problem: Problem | null; usedAt: number }

type Options = { dir: string; log: Logger; now?: () => number; find?: () => string | null; launch?: (path: string, profile: string, log: Logger) => Chrome }

export function browsers({ dir, log, now = Date.now, find = chromePath, launch = launchChrome }: Options): Browsers {
  const entries = new Map<string, Entry>()
  const exiting = new Map<string, Promise<void>>()
  let isClosed = false

  const entryOf = (id: string): Entry => {
    let e = entries.get(id)
    if (!e) {
      e = { id, running: null, starting: null, link: null, watchers: new Set(), size: null, last: null, tab: '', problem: null, usedAt: now() }
      entries.set(id, e)
    }
    return e
  }

  const stateOf = (e: Entry): BrowserState => ({ ...(e.running?.view.page() ?? { tabs: [], tab: '', dialog: null }), isRunning: e.running !== null, problem: e.problem })
  const tell = (e: Entry) => {
    const state = stateOf(e)
    for (const w of e.watchers) w.state(state)
  }

  function forget(e: Entry): void {
    if (!e.running && !e.starting && !e.link && !e.watchers.size) entries.delete(e.id)
  }

  function stopped(e: Entry, running: Running): void {
    if (e.running !== running) return
    running.split.end()
    e.running = null
    e.last = null
    e.link?.close()
    e.link = null
    tell(e)
    forget(e)
  }

  function quit(id: string, chrome: Chrome): void {
    exiting.set(
      id,
      chrome.close().then(() => void exiting.delete(id)),
    )
  }

  async function boot(e: Entry): Promise<Running | Problem> {
    await exiting.get(e.id)
    const path = find()
    if (!path) {
      log.warn('browser not found', { id: e.id })
      return Problem.NoChrome
    }
    const chrome = launch(path, join(dir, e.id), log)
    const split = splitCdp(chrome.send, log)
    const view = pageView(
      split,
      {
        changed: () => {
          const tab = e.running?.view.page().tab ?? ''
          if (tab !== e.tab) e.last = null
          e.tab = tab
          tell(e)
        },
        frame: frame => {
          e.last = frame
          for (const w of e.watchers) w.frame(frame)
        },
      },
      log,
    )
    const running = { chrome, split, view }
    let isDead = false
    chrome.listen(split.chromeSays, () => {
      isDead = true
      split.end()
      stopped(e, running)
    })
    try {
      await split.open()
      await view.start()
    } catch (err) {
      log.error('browser not ready', { id: e.id, err })
      quit(e.id, chrome)
      return Problem.Failed
    }
    if (isDead || isClosed) {
      quit(e.id, chrome)
      return Problem.Failed
    }
    e.running = running
    if (e.size) view.resize(e.size)
    view.watch(e.watchers.size > 0)
    return running
  }

  function start(e: Entry): Promise<Running | Problem> {
    if (e.running) return Promise.resolve(e.running)
    if (isClosed) return Promise.resolve(Problem.Failed)
    e.starting ??= boot(e)
      .catch((err: unknown) => {
        log.error('browser not started', { id: e.id, err })
        return Problem.Failed
      })
      .then(r => {
        e.problem = typeof r === 'string' ? r : null
        e.starting = null
        tell(e)
        return r
      })
    return e.starting
  }

  function stop(e: Entry): void {
    const running = e.running
    if (!running) return
    stopped(e, running)
    quit(e.id, running.chrome)
  }

  return {
    attach: async (id, link) => {
      if (!BROWSER_ID.test(id)) return null
      const e = entryOf(id)
      if (e.link) {
        log.warn('browser already in use', { id })
        return null
      }
      e.link = link
      const running = await start(e)
      if (typeof running === 'string' || e.link !== link) {
        if (e.link === link) e.link = null
        forget(e)
        return null
      }
      running.split.agent(link.send)
      log.info('browser connected', { id })
      return {
        say: message => {
          e.usedAt = now()
          running.split.agentSays(message)
        },
        gone: () => {
          if (e.link !== link) return
          e.link = null
          log.info('browser disconnected', { id })
          stop(e)
          forget(e)
        },
      }
    },
    watch: (id, watcher) => {
      const e = entryOf(id)
      e.watchers.add(watcher)
      watcher.state(stateOf(e))
      if (e.last) watcher.frame(e.last)
      e.running?.view.watch(true)
      return () => {
        if (!e.watchers.delete(watcher)) return
        e.usedAt = now()
        if (!e.watchers.size) e.running?.view.watch(false)
        forget(e)
      }
    },
    act: async (id, inputs) => {
      const e = entryOf(id)
      e.usedAt = now()
      let failed: Problem | null = null
      let isDone = true
      for (const input of inputs) {
        if (input.type === 'size') {
          const { type: _, ...size } = input
          e.size = size
          e.running?.view.resize(size)
          continue
        }
        // ast-grep-ignore: await-in-loop
        const running = input.type === 'navigate' ? await start(e) : e.running
        // ast-grep-ignore: await-in-loop
        // ast-grep-ignore: await-in-loop
        if (typeof running === 'string') failed = running
        // ast-grep-ignore: await-in-loop
        else if (running) isDone = (await running.view.act(input)) && isDone
      }
      return failed ?? (isDone ? null : Problem.Step)
    },
    isAttached: () => [...entries.values()].some(e => e.link !== null),
    sweep: () => {
      for (const e of [...entries.values()]) {
        if (e.watchers.size || now() - e.usedAt < IDLE_MS) continue
        if (e.running) log.info('idle browser stopping', { id: e.id })
        stop(e)
        forget(e)
      }
      let names: string[]
      try {
        names = readdirSync(dir)
      } catch (err) {
        if (errCode(err) !== 'ENOENT') log.warn('browser profiles unreadable', { path: dir, err })
        return
      }
      for (const name of names) {
        if (!BROWSER_ID.test(name) || entries.has(name)) continue
        const path = join(dir, name)
        try {
          if (now() - statSync(path).mtimeMs < PROFILE_DAYS * DAY_MS) continue
          rmSync(path, { recursive: true, force: true })
          log.info('old browser profile removed', { id: name })
        } catch (err) {
          log.warn('old browser profile not removed', { path, err })
        }
      }
    },
    close: () => {
      isClosed = true
      for (const e of [...entries.values()]) stop(e)
    },
  }
}
