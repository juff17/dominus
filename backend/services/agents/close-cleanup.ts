import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent } from '../../agents/classify.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { realOf } from '../../core/paths.ts'
import { brief } from '../../core/plain.ts'
import { TREES, treeAt } from '../../core/repos.ts'
import { t } from '../../core/text.ts'
import { App, find } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import { type Result, Tone } from '../../core/result.ts'
import { branchAt, holdsTrees, isSessionTree } from '../approvals/public.ts'
import { type Git, whatWouldBeLost } from '../monitors/public.ts'

const TreeOutcomeKind = { Off: 'off', None: 'none', Shared: 'shared' } as const
type TreeOutcomeKind = (typeof TreeOutcomeKind)[keyof typeof TreeOutcomeKind]
export type TreeOutcome =
  | { kind: TreeOutcomeKind }
  | { kind: 'removed'; path: string; branch: string }
  | { kind: 'asked'; path: string; lost: string[] }
  | { kind: 'failed'; path: string; err: string }

export type CloseWorld = {
  settings: () => Settings
  git: Git
  agents: () => readonly Agent[] | null
  propose: (req: Record<string, unknown>, session: string) => Promise<unknown>
  log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>
}

const realCwd = (cwd: string): string => {
  const m = TREES.exec(cwd)
  return m ? join(realOf(m[1]), '.claude', 'worktrees', m[2]) : cwd
}

export const sessionTree = (cwd: string): { repo: string; path: string } | null => treeAt(realCwd(cwd))

const inside = (cwd: string, path: string): boolean => `${realCwd(cwd)}/`.startsWith(`${path}/`)

export const agentsIn = (path: string, agents: readonly Agent[], but = ''): Agent[] => agents.filter(o => o.id !== but && inside(o.cwd, path))

export async function cleanSessionTree(a: Agent, w: CloseWorld): Promise<TreeOutcome> {
  const rules = w.settings().automations
  const removes = { saved: !!find(rules, App.Sessions, 'ends', 'saved'), unsaved: !!find(rules, App.Sessions, 'ends', 'unsaved') }
  if (!removes.saved && !removes.unsaved) return { kind: TreeOutcomeKind.Off }
  const tree = a.cwd ? sessionTree(a.cwd) : null
  if (!tree || !isSessionTree(tree.repo, tree.path) || !statSync(tree.path, { throwIfNoEntry: false })?.isDirectory()) return { kind: TreeOutcomeKind.None }
  const { repo, path } = tree
  const agents = w.agents()
  if (!agents || agentsIn(path, agents, a.id).length) {
    w.log.info('session worktree kept', { id: a.id, path, why: agents ? 'another session uses it' : 'the sessions are not listed yet' })
    return { kind: TreeOutcomeKind.Shared }
  }
  const list = w.git(repo, ['worktree', 'list', '--porcelain'])
  const branch = list.ok ? branchAt(list.out, path) : null
  if (!branch) {
    w.log.info('session worktree kept', { id: a.id, path, why: list.ok ? 'not a worktree on a branch' : 'worktrees unreadable' })
    return { kind: TreeOutcomeKind.None }
  }
  if (holdsTrees(list.out, path)) {
    w.log.info('session worktree kept', { id: a.id, path, why: 'another worktree is inside it' })
    return { kind: TreeOutcomeKind.Shared }
  }
  const lost = whatWouldBeLost(w.git, path, undefined)
  if (lost === null) {
    w.log.error('session worktree not checked', { id: a.id, path })
    return { kind: 'failed', path, err: 'git status failed' }
  }
  if (!removes[lost.length ? 'unsaved' : 'saved']) {
    w.log.info('session worktree kept', { id: a.id, path, why: 'no rule deletes it', lost })
    return { kind: TreeOutcomeKind.Off }
  }
  if (lost.length) {
    try {
      await w.propose({ kind: 'worktree', path, repo, branch, lost }, a.id)
      w.log.info('session worktree asked', { id: a.id, path, branch, lost })
      return { kind: 'asked', path, lost }
    } catch (err) {
      w.log.error('session worktree not asked', { id: a.id, path, err: errorMessage(err) })
      return { kind: 'failed', path, err: errorMessage(err) }
    }
  }
  const removed = w.git(repo, ['worktree', 'remove', path])
  if (!removed.ok) {
    w.log.error('session worktree not removed', { id: a.id, path, err: removed.err.trim() })
    return { kind: 'failed', path, err: removed.err.trim() }
  }
  const deleted = w.git(repo, ['branch', '-D', branch])
  if (!deleted.ok) w.log.warn('session branch not deleted', { id: a.id, branch, err: deleted.err.trim() })
  w.log.info('session worktree removed', { id: a.id, path, branch, ok: deleted.ok })
  return { kind: 'removed', path, branch }
}

export type CleanupWorld = CloseWorld & { note: (title: string, message: string, session: string) => void }

export async function closeWithTree(a: Agent, close: () => Promise<Result>, isAsked: boolean, w: CleanupWorld): Promise<Result> {
  const r = await close()
  if (!r.isOk) return r
  const tree = await cleanSessionTree(a, w)
  const say = (said: string): Result => ({ ...r, message: [r.message, said].filter(Boolean).join(' ') })
  if (tree.kind === 'removed') return say(t('hub.notes.treeRemoved', { path: tree.path }))
  if (tree.kind === 'asked') return say(t('hub.notes.treeAsked', { path: tree.path }))
  if (tree.kind !== 'failed') return r
  const said = t('hub.notes.treeFailed', { path: tree.path, err: brief(tree.err) })
  if (!isAsked) {
    try {
      w.note(a.title, said, a.id)
    } catch (err) {
      w.log.error('session worktree note not written', { id: a.id, path: tree.path, err: errorMessage(err) })
    }
  }
  return { ...say(said), tone: Tone.Warn }
}
