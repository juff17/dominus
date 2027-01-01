import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { type Image, attachFiles, renumber } from '../../../core/images.ts'
import { errorMessage, logger } from '../../../core/log.ts'
import { clean } from '../../../core/plain.ts'
import { t } from '../../../core/text.ts'
import { launch, worktreeRepo } from '../../../agents/launch.ts'
import { type SkillWorld, workSkill } from '../../../agents/work-skill.ts'
import { newWorktree } from '../../../agents/worktree.ts'
import { MADE_WORKTREE } from '../../../core/prompts/shared.ts'
import { type Runner, run as runProc } from '../../../core/proc.ts'
import { isDir } from '../../../core/repos.ts'
import type { Settings } from '../../../settings/catalog.ts'
import { defaultFolder } from '../../../settings/settings.ts'
import { BgWhatKind, type Start } from '../../../agents/start.ts'
import { type Result, Tone, bad, ok, warn } from '../../../core/result.ts'
import { FilingState, type Here, IMAGES_DIR, type Item, add, change, filingState, filingTimeoutMs, handoffPlace, handoffSpec, load, remove, repoOf } from './store.ts'
import { HandoffWhere, ItemBy } from './words.ts'

const log = logger('todo')
const bounded: Runner = (args, opts) => runProc(args, { timeout: 30_000, ...opts })

export type TodoWorld = {
  spawn: (cmd: string, args: readonly string[], opts: SpawnOptions) => ChildProcess
  kill: (pid: number) => void
  isFiler: (pid: number) => boolean
  settings: () => Settings
  start: Start
  node: string
  todoCli: string
  run?: Runner
  skills?: SkillWorld
}

export type HandoffHow = { worktree: boolean; model: string }

type HandedOff = { error: string } | { error?: undefined; name: string; storeError?: unknown }

export type TodoServices = {
  file(folder: string, text: string, images?: readonly Image[]): Promise<Result>
  retry(item: Item, later?: (r: Result) => void): Result
  handOffOne(item: Item, at: Here, how: HandoffHow): Promise<HandedOff>
  handoffResult(started: readonly Pick<Item, 'title'>[], failed: readonly string[], unrecorded?: unknown): Result
  stopFiler(item: Pick<Item, 'filing'>): void
}

export function todoServices(w: TodoWorld): TodoServices {
  const retrying = new Map<string, number>()

  function runFiler(args: string[], ended: (exit?: number | string | null) => void, later?: (r: Result) => void): string {
    const cmd = [w.node, w.todoCli, 'file', ...args]
    let why = ''
    let returned = false
    const failed = (error: unknown): void => {
      log.warn('filer not started', { cmd, err: errorMessage(error) })
      why = t('todo.say.filerFailed', { err: errorMessage(error) })
      if (returned) later?.(bad(why))
      ended()
    }
    try {
      const child = w.spawn(cmd[0], cmd.slice(1), { detached: true, stdio: 'ignore' })
      child.on('error', failed)
      child.on('exit', (code, signal) => ended(code ?? signal))
      child.unref()
    } catch (error) {
      failed(error)
    }
    returned = true
    return why
  }

  function leftUnfiled(id: string, error: string): void {
    try {
      const filing = load().find(i => i.id === id)?.filing
      if (!filing || filing.pid || filing.error) return
      change(id, { filing: { started: filing.started, error } })
      log.warn('filer quit before it started', { id, err: error })
    } catch (err) {
      log.error('filing not marked failed', { id, err: errorMessage(err) })
    }
  }

  async function file(folder: string, given: string, shown: readonly Image[] = []): Promise<Result> {
    const { text, images } = renumber(given, shown)
    const kept: Image[] = []
    for (const [i, copy] of attachFiles(images.map(x => x.path), IMAGES_DIR).entries()) {
      if ('error' in copy) return bad(copy.error)
      kept.push({ n: i + 1, path: copy.image })
    }
    const cwd = isDir(folder) ? folder : defaultFolder(w.settings())
    const item = add({ title: text, by: ItemBy.Claude, cwd, ...(await repoOf(cwd)), filing: { started: Date.now() }, ...(kept.length ? { images: kept } : {}) })
    if (!item) return bad(t('desktop.api.todoNotSaved'))
    const { id } = item
    const ended = (exit?: number | string | null): void => {
      if (exit !== 0) leftUnfiled(id, t('todo.say.filerQuit', { exit: String(exit ?? '') }))
    }
    const why = runFiler(['--retry', id], ended, r => leftUnfiled(id, r.message))
    if (why) {
      remove(id)
      return bad(why)
    }
    log.info('todo sent to Claude', { id, path: cwd, chars: text.length, images: kept.length })
    return warn(t('todo.say.sent'), true)
  }

  function retry(item: Item, later?: (r: Result) => void): Result {
    if (!item.filing || filingState(item, Date.now(), filingTimeoutMs(w.settings())) !== FilingState.Failed) return { isOk: false, tone: Tone.Info, message: '' }
    const { id } = item
    const seen = item.filing.started
    if (retrying.get(id) === seen) return warn(t('todo.say.askedAgain'), true)
    const ended = (): void => void (retrying.get(id) === seen && retrying.delete(id))
    const why = runFiler(['--retry', id], ended, later)
    if (why) return bad(why)
    retrying.set(id, seen)
    log.info('filing retried', { id })
    return warn(t('todo.say.askedAgain'), true)
  }

  async function handOffOne(item: Item, at: Here, how: HandoffHow): Promise<HandedOff> {
    const values = w.settings()
    const coder = values['general.coder']
    const asked = handoffSpec(handoffPlace(item, at), { ...how, coder, mode: values['todo.handoff.mode'], effort: values['todo.handoff.effort'], merge: values['todo.handoff.merge'] })
    if (!asked) return { error: t('todo.handOff.repoGone', { repo: item.repo }) }
    const { skill, refused } = workSkill(values, { coder }, w.skills)
    if (refused) return { error: refused }
    let spec = { ...asked, ...(skill ? { skill } : {}) }
    let plan = launch(spec)
    const repo = worktreeRepo(spec, plan)
    if (repo) {
      const made = await newWorktree({ run: w.run ?? bounded, log, fetch: values['worktree.fetch'] }, repo, plan.name, dir => `worktree-${dir}`)
      if ('err' in made) return { error: t('agents.worktreeFailed', { path: repo, err: made.err }) }
      spec = { ...spec, cwd: made.path, worktree: false, hub: [...(spec.hub ?? []), MADE_WORKTREE] }
      plan = launch(spec)
    }
    const r = await w.start(plan, spec.cwd, {
      id: item.id,
      kind: BgWhatKind.Agent,
      title: item.title,
      again: async () => {
        const now = load().find(i => i.id === item.id)
        if (!now || now.done) return bad(t('todo.handOff.settled', { title: item.title }))
        const one = await handOffOne(now, at, how)
        return one.error === undefined ? handoffResult([item], [], one.storeError) : bad(one.error)
      },
    })
    if (r.refused) return { error: r.refused }
    if (!r.ran) return { error: t('todo.handOff.noClaude', { err: r.err }) }
    if (r.err) return { error: t('todo.handOff.bgFailed', { out: clean(r.out).trim().slice(0, 120) }) }
    try {
      change(item.id, { handoff: { name: plan.name, where: HandoffWhere.Bg, pane: '', at: Date.now(), ...(r.jobId ? { jobId: r.jobId } : {}) } })
      return { name: plan.name }
    } catch (storeError) {
      log.warn('store write failed', { err: errorMessage(storeError) })
      return { name: plan.name, storeError }
    }
  }

  function handoffResult(started: readonly Pick<Item, 'title'>[], failed: readonly string[], unrecorded?: unknown): Result {
    if (failed.length) return bad(t(started.length ? 'todo.handOff.someFailed' : 'todo.handOff.allFailed', { n: started.length, failed: failed.join('; ') }))
    if (unrecorded) return bad(errorMessage(unrecorded))
    if (started.length === 1) return ok(t('todo.handOff.oneInBackground', { title: started[0].title }))
    return ok(t('todo.handOff.manyInBackground', { n: started.length }))
  }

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
