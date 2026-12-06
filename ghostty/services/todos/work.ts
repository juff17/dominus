// What starts work from todos, for every client: Claude filing a message as
// todos (ghostty-todo file), asking again for a filing that failed, and
// handing a todo to a background agent. The Todo pane and dominusd call
// these; each returns a Result.

import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { type Image, renumber } from '../../core/images.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { clean } from '../../core/plain.ts'
import { t } from '../../core/text.ts'
import { type BgSpawn, launch } from '../../agents/launch.ts'
import type { Settings } from '../../settings/catalog.ts'
import { startInBackground } from '../launch.ts'
import { type Result, bad, ok, warn } from '../result.ts'
import { type Here, type Item, change, filingState, filingTimeoutMs, handoffPlace, handoffSpec } from './store.ts'
import { sandboxed } from '../../agents/sandbox-policy.ts'

const log = logger('todo')

export type TodoWorld = {
  spawn: (cmd: string, args: readonly string[], opts: SpawnOptions) => ChildProcess
  // A process group's or a process's end, and whether a pid is still a filer.
  kill: (pid: number) => void
  isFiler: (pid: number) => boolean
  settings: () => Settings
  claude: () => string
  node: string
  todoCli: string
}

export type HandoffHow = { worktree: boolean; model: string }

// One todo's hand-off: '' error once its agent runs. `storeError` is set
// when the agent started but the store couldn't record it.
export type HandedOff = { error: string } | { error?: undefined; name: string; storeError?: unknown }

export type TodoServices = {
  // `images` are numbered 1, 2… in order, as --image counts them. A filer
  // that fails after it was started (its program gone) is told to `later`.
  file(folder: string, text: string, images?: readonly Image[], later?: (r: Result) => void): Result
  // Nothing for an item whose filing hasn't failed.
  retry(item: Item, later?: (r: Result) => void): Result
  handOffOne(item: Item, at: Here, how: HandoffHow): Promise<HandedOff>
  handoffResult(started: readonly Pick<Item, 'title'>[], failed: readonly string[], unrecorded?: unknown): Result
  // Stops an item's filer, and the claude it started, which share its
  // process group.
  stopFiler(item: Pick<Item, 'filing'>): void
}

export function todoServices(w: TodoWorld): TodoServices {
  // The failed filings asked again, by id, with the filing that was seen:
  // until the retry's filer writes its own, the item still reads as failed,
  // and a second retry would start a second filer over the first.
  const retrying = new Map<string, number>()

  // ghostty-todo file runs Claude and waits for it, so it runs on its own:
  // closing the popup or the app doesn't stop it. `ended` runs once the
  // filer has exited, or failed to start.
  function runFiler(args: string[], ended?: () => void, later?: (r: Result) => void): string {
    const cmd = [w.node, w.todoCli, 'file', ...args]
    let why = ''
    let returned = false
    const failed = (error: unknown): void => {
      log.warn('filer not started', { cmd, err: errorMessage(error) })
      why = t('todo.say.filerFailed', { err: errorMessage(error) })
      if (returned) later?.(bad(why))
      ended?.()
    }
    try {
      const child = w.spawn(cmd[0], cmd.slice(1), { detached: true, stdio: 'ignore' })
      child.on('error', failed)
      if (ended) child.on('exit', ended)
      child.unref()
    } catch (error) {
      failed(error)
    }
    returned = true
    return why
  }

  function file(folder: string, given: string, shown: readonly Image[] = [], later?: (r: Result) => void): Result {
    // The filer numbers its images by their order: the text's [Image #n]
    // are renumbered to match.
    const { text, images } = renumber(given, shown)
    const why = runFiler(['--dir', folder, ...images.flatMap(i => ['--image', i.path]), '--', text], undefined, later)
    if (why) return bad(why)
    log.info('todo sent to Claude', { path: folder, chars: text.length, images: images.length })
    return warn(t('todo.say.sent'), true)
  }

  function retry(item: Item, later?: (r: Result) => void): Result {
    if (!item.filing || filingState(item, Date.now(), filingTimeoutMs(w.settings())) !== 'failed') return { isOk: false, tone: 'info', message: '' }
    const { id } = item
    const seen = item.filing.started
    if (retrying.get(id) === seen) return warn(t('todo.say.askedAgain'), true)
    // Over once the filer has exited: it either took the item over, which
    // changes `started`, or failed to.
    const ended = (): void => void (retrying.get(id) === seen && retrying.delete(id))
    const why = runFiler(['--retry', id], ended, later)
    if (why) return bad(why)
    retrying.set(id, seen)
    log.info('filing retried', { id })
    return warn(t('todo.say.askedAgain'), true)
  }

  async function handOffOne(item: Item, at: Here, how: HandoffHow): Promise<HandedOff> {
    const values = w.settings()
    const spec = handoffSpec(handoffPlace(item, at), { ...how, mode: values['todo.handoff.mode'], effort: values['todo.handoff.effort'], merge: values['todo.handoff.merge'] })
    if (!spec) return { error: t('todo.handOff.repoGone', { repo: item.repo }) }
    const plan = launch({ ...spec, sandbox: sandboxed('todo', values) })
    const r = await startInBackground({ spawn: w.spawn as unknown as BgSpawn, claude: w.claude(), log }, plan, spec.cwd, { id: item.id, kind: 'agent' })
    // Not claude's fault: the sandbox's refusal, said as it is.
    if (plan.refused) return { error: plan.refused }
    if (!r.ran) return { error: t('todo.handOff.noClaude', { err: r.err }) }
    if (r.err) return { error: t('todo.handOff.bgFailed', { out: clean(r.out).trim().slice(0, 120) }) }
    try {
      change(item.id, { handoff: { name: plan.name, where: 'bg', pane: '', at: Date.now(), ...(r.jobId ? { jobId: r.jobId } : {}) } })
      return { name: plan.name }
    } catch (storeError) {
      log.warn('store write failed', { err: errorMessage(storeError) })
      return { name: plan.name, storeError }
    }
  }

  // An agent the store couldn't record would read as never handed off, so
  // the store's error is the result rather than the summary.
  function handoffResult(started: readonly Pick<Item, 'title'>[], failed: readonly string[], unrecorded?: unknown): Result {
    if (failed.length) return bad(t(started.length ? 'todo.handOff.someFailed' : 'todo.handOff.allFailed', { n: started.length, failed: failed.join('; ') }))
    if (unrecorded) return bad(errorMessage(unrecorded))
    if (started.length === 1) return ok(t('todo.handOff.oneInBackground', { title: started[0].title }))
    return ok(t('todo.handOff.manyInBackground', { n: started.length }))
  }

  // Only while the pid is still a filer: one that failed has exited, and its
  // pid may belong to something else by now.
  function stopFiler(item: Pick<Item, 'filing'>): void {
    const pid = item.filing?.pid
    if (!pid || !w.isFiler(pid)) return
    try {
      w.kill(-pid)
    } catch (group) {
      try {
        w.kill(pid)
      } catch (error) {
        log.warn('filer not stopped', { pid, err: errorMessage(error), groupErr: errorMessage(group) })
      }
    }
  }

  return { file, retry, handOffOne, handoffResult, stopFiler }
}
