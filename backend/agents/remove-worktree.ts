import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { GIT_STALE_MS, type Git } from '../core/git.ts'
import { rec, str } from '../core/json.ts'
import { withLock } from '../core/lock.ts'
import { type Logger, errCode, errorMessage } from '../core/log.ts'
import { dir } from '../core/contract.ts'
import { run } from '../core/proc.ts'
import { branchAt, holdsTrees, isDir, isSessionTree } from '../core/repos.ts'
import { jsonNames, stateFolder } from '../core/state-file.ts'
import { t } from '../core/text.ts'
import { type OwnStart, leaveFolder } from './folders.ts'

const DELETE_LIMITS = { timeout: 10 * 60_000, maxBuffer: 64 * 1024 * 1024 }
const LIST = ['worktree', 'list', '--porcelain']
const MOVED = /^\.removing-[0-9a-f]{6}-(.+)$/
const EMPTIED = /^\.removed-[0-9a-f]{6}-/

export const removalsDir = (): string => join(dir('state'), 'removals')

export type RemovalWorld = { git: Git; removals: string; log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'> }

export type LeavingTree = {
  repo: string
  path: string
  branch: string
  lostAt: (path: string) => Promise<string[] | null>
  isUsed: () => boolean
  own?: OwnStart
}

type Refusal = { kind: 'used' } | { kind: 'lost'; lost: string[] } | { kind: 'failed'; err: string }
export type Removal = Refusal | { kind: 'removed'; rest: string; branchErr: string }

const treesOf = (repo: string): string => join(repo, '.claude', 'worktrees')
const keyOf = (repo: string): string => createHash('sha256').update(repo).digest('hex').slice(0, 16)
const said = (r: { err: string; out: string }): string => (r.err || r.out).trim()
const failed = (err: string): Refusal => ({ kind: 'failed', err })

export const withGitLock = <W extends Pick<RemovalWorld, 'git' | 'log'>, T>(lock: string, w: W, work: (w: W) => Promise<T>): Promise<T> =>
  withLock(lock, { staleMs: GIT_STALE_MS, log: w.log }, keep => {
    const git: Git = (cwd, args) => {
      keep()
      return w.git(cwd, args)
    }
    return work({ ...w, git })
  })

const inTurn = <T>(repo: string, w: RemovalWorld, work: (w: RemovalWorld) => Promise<T>): Promise<T> => withGitLock(join(w.removals, `${keyOf(repo)}.lock`), w, work)

async function putBack(repo: string, moved: string, path: string, w: RemovalWorld): Promise<string> {
  try {
    mkdirSync(dirname(path), { recursive: true })
    renameSync(moved, path)
  } catch (err) {
    return existsSync(moved) ? t('agents.worktreeKeptAt', { path: moved, err: errorMessage(err) }) : errorMessage(err)
  }
  const repaired = await w.git(repo, ['worktree', 'repair', path])
  return repaired.ok ? '' : said(repaired)
}

async function checkMoved(tree: LeavingTree, moved: string, w: RemovalWorld): Promise<Refusal | { kind: 'free'; head: string }> {
  const [list, head] = await Promise.all([w.git(tree.repo, LIST), w.git(moved, ['rev-parse', 'HEAD'])])
  if (!list.ok || !head.ok) return failed(said(list.ok ? head : list))
  const lost = await tree.lostAt(moved)
  if (!lost) return failed(t('monitors.merged.unchecked'))
  if (lost.length) return { kind: 'lost', lost }
  if (branchAt(list.out, moved) !== tree.branch || holdsTrees(list.out, tree.path) || tree.isUsed()) return { kind: 'used' }
  return { kind: 'free', head: head.out.trim() }
}

async function dropBranch({ repo, branch }: LeavingTree, head: string, w: RemovalWorld): Promise<string> {
  const now = await w.git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
  if (!now.ok || now.out.trim() !== head) return now.ok ? 'it has newer commits' : said(now) || 'it is gone'
  const deleted = await w.git(repo, ['branch', '-D', branch])
  return deleted.ok ? '' : said(deleted)
}

async function removeInTurn(tree: LeavingTree, w: RemovalWorld): Promise<Removal> {
  const { repo, path } = tree
  const name = `${randomBytes(3).toString('hex')}-${encodeURIComponent(relative(treesOf(repo), path))}`
  const moved = join(treesOf(repo), `.removing-${name}`)
  const rest = join(treesOf(repo), `.removed-${name}`)
  const back = async (why: Refusal): Promise<Refusal> => {
    const err = await putBack(repo, moved, path, w)
    return err ? failed(err) : why
  }
  stateFolder(w.removals).write(`${keyOf(repo)}.json`, { repo })
  if (tree.isUsed()) return { kind: 'used' }
  const move = await w.git(repo, ['worktree', 'move', path, moved])
  if (!move.ok) return existsSync(moved) ? back(failed(said(move))) : failed(said(move))
  const checked = await checkMoved(tree, moved, w)
  if (checked.kind !== 'free') return back(checked)
  renameSync(moved, rest)
  const forgotten = await w.git(repo, ['worktree', 'remove', moved])
  if (!forgotten.ok) {
    renameSync(rest, moved)
    return back(failed(said(forgotten)))
  }
  return { kind: 'removed', rest, branchErr: await dropBranch(tree, checked.head, w) }
}

export async function removeWorktree(tree: LeavingTree, w: RemovalWorld): Promise<Removal> {
  if (!isSessionTree(tree.repo, tree.path)) return failed(`${tree.path} is not a worktree of ${tree.repo}`)
  const done = leaveFolder(tree.path, tree.own)
  if (!done) return { kind: 'used' }
  try {
    return await inTurn(tree.repo, w, kept => removeInTurn(tree, kept))
  } catch (err) {
    return failed(errorMessage(err))
  } finally {
    done()
  }
}

export async function deleteRest(rest: string, log: RemovalWorld['log']): Promise<string> {
  if (!EMPTIED.test(basename(rest))) return `${rest} is not a removed worktree`
  const started = performance.now()
  const r = await run(['rm', '-rf', '--', rest], DELETE_LIMITS)
  const ms = Math.round(performance.now() - started)
  if (r.ok) log.info('removed worktree deleted', { path: rest, ms })
  else log.error('removed worktree not deleted', { path: rest, ms, err: said(r).slice(0, 500) })
  return r.ok ? '' : said(r)
}

const leftIn = (repo: string, kind: RegExp): string[] => (isDir(treesOf(repo)) ? readdirSync(treesOf(repo)).filter(n => kind.test(n)) : [])

async function restoreMoved(repo: string, w: RemovalWorld): Promise<void> {
  for (const name of leftIn(repo, MOVED)) {
    const moved = join(treesOf(repo), name)
    try {
      const path = join(treesOf(repo), decodeURIComponent(MOVED.exec(name)?.[1] ?? ''))
      // ast-grep-ignore: await-in-loop
      const err = isSessionTree(repo, path) ? await putBack(repo, moved, path, w) : 'its name holds no worktree'
      if (err) w.log.warn('worktree not put back', { path: moved, err })
      else w.log.info('worktree put back', { path })
    } catch (err) {
      w.log.warn('worktree not put back', { path: moved, err })
    }
  }
}

async function forgetMissing(repo: string, w: RemovalWorld): Promise<void> {
  const list = await w.git(repo, LIST)
  if (!list.ok) return w.log.warn('worktrees unreadable', { path: repo, err: said(list) })
  const missing = list.out
    .split('\n')
    .filter(l => l.startsWith('worktree '))
    .map(l => l.slice('worktree '.length))
    .filter(path => MOVED.test(basename(path)) && !existsSync(path))
  for (const path of missing) {
    // ast-grep-ignore: await-in-loop
    const r = await w.git(repo, ['worktree', 'remove', path])
    if (r.ok) w.log.info('missing worktree forgotten', { path })
    else w.log.warn('missing worktree not forgotten', { path, err: said(r) })
  }
}

async function finishIn(repo: string, w: RemovalWorld, finished: () => void): Promise<void> {
  if (!isDir(treesOf(repo))) return finished()
  await inTurn(repo, w, async kept => {
    await restoreMoved(repo, kept)
    await forgetMissing(repo, kept)
  })
  // ast-grep-ignore: await-in-loop
  for (const name of leftIn(repo, EMPTIED)) await deleteRest(join(treesOf(repo), name), w.log)
  await inTurn(repo, w, async () => {
    if (!leftIn(repo, MOVED).length && !leftIn(repo, EMPTIED).length) finished()
  })
}

export async function finishRemovals(w: RemovalWorld): Promise<void> {
  const notes = stateFolder(w.removals)
  const names = jsonNames(notes, err => {
    if (errCode(err) !== 'ENOENT') w.log.warn('removals unreadable', { path: w.removals, err })
  })
  for (const name of names) {
    try {
      const read = notes.read(name)
      if (!read.found) throw read.err
      const repo = str(rec(read.value).repo)
      const finished = (): void => void notes.remove(name)
      // ast-grep-ignore: await-in-loop
      if (`${keyOf(repo)}.json` === name) await finishIn(repo, w, finished)
      else finished()
    } catch (err) {
      w.log.warn('removals not finished', { id: name, err })
    }
  }
}
