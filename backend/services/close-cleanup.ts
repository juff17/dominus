import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent } from '../agents/classify.ts'
import { type Logger, errorMessage } from '../core/log.ts'
import { realOf } from '../core/paths.ts'
import { App, find } from '../settings/automations.ts'
import type { Settings } from '../settings/catalog.ts'
import { type Git, whatWouldBeLost } from './merge-cleanup.ts'
import { branchAt, isSessionTree } from './proposals/worktree.ts'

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
  agents: () => readonly Agent[]
  propose: (req: Record<string, unknown>, session: string) => Promise<unknown>
  log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>
}

const TREE = /^(.*)\/\.claude\/worktrees\/([^/]+)/

export function sessionTree(cwd: string): { repo: string; path: string } | null {
  const m = TREE.exec(cwd)
  if (!m) return null
  const repo = realOf(m[1])
  return { repo, path: join(repo, '.claude', 'worktrees', m[2]) }
}

const inside = (cwd: string, path: string): boolean => {
  const at = sessionTree(cwd)
  return at !== null && at.path === path
}

export async function cleanSessionTree(a: Agent, w: CloseWorld): Promise<TreeOutcome> {
  const rules = w.settings().automations
  const removes = { saved: !!find(rules, App.Sessions, 'ends', 'saved'), unsaved: !!find(rules, App.Sessions, 'ends', 'unsaved') }
  if (!removes.saved && !removes.unsaved) return { kind: TreeOutcomeKind.Off }
  const tree = a.cwd ? sessionTree(a.cwd) : null
  if (!tree || !isSessionTree(tree.repo, tree.path) || !statSync(tree.path, { throwIfNoEntry: false })?.isDirectory()) return { kind: TreeOutcomeKind.None }
  const { repo, path } = tree
  if (w.agents().some(o => o.id !== a.id && !o.stopped && inside(o.cwd, path))) {
    w.log.info('session worktree kept', { id: a.id, path, why: 'another session uses it' })
    return { kind: TreeOutcomeKind.Shared }
  }
  const list = w.git(['-C', repo, 'worktree', 'list', '--porcelain'])
  const branch = list.ok ? branchAt(list.out, path) : null
  if (!branch) {
    w.log.info('session worktree kept', { id: a.id, path, why: list.ok ? 'not a worktree on a branch' : 'worktrees unreadable' })
    return { kind: TreeOutcomeKind.None }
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
  const removed = w.git(['-C', repo, 'worktree', 'remove', path])
  if (!removed.ok) {
    w.log.error('session worktree not removed', { id: a.id, path, err: removed.err.trim() })
    return { kind: 'failed', path, err: removed.err.trim() }
  }
  const deleted = w.git(['-C', repo, 'branch', '-D', branch])
  if (!deleted.ok) w.log.warn('session branch not deleted', { id: a.id, branch, err: deleted.err.trim() })
  w.log.info('session worktree removed', { id: a.id, path, branch, ok: deleted.ok })
  return { kind: 'removed', path, branch }
}
