import { basename, isAbsolute, join } from 'node:path'
import { SAFE_GIT } from '../../core/git.ts'
import { t } from '../../core/text.ts'
import { headed } from './headline.ts'
import { type Exec, type Kind, ProposeError, type Stored } from './types.ts'

const invalid = (message: string, field: string): ProposeError => new ProposeError(422, 'invalid', message, field)

type TreeInfo = { path: string; repo: string; branch: string; lost: string[] }

const BRANCH = /^[\w.][\w./-]{0,199}$/

function text(req: Record<string, unknown>, key: string): string {
  const v = req[key]
  if (typeof v !== 'string' || !v.trim()) throw invalid(`A worktree deletion needs ${key}`, key)
  return v.trim()
}

export const isSessionTree = (repo: string, path: string): boolean => isAbsolute(repo) && isAbsolute(path) && path === join(repo, '.claude', 'worktrees', basename(path)) && basename(path) !== ''

export function branchAt(porcelain: string, path: string): string | null {
  for (const entry of porcelain.split('\n\n')) {
    if (entry.match(/^worktree (.+)$/m)?.[1] !== path) continue
    return entry.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null
  }
  return null
}

const treeOf = (p: Stored): TreeInfo => {
  const tree = p.tree as Partial<TreeInfo> | undefined
  if (!tree || typeof tree.path !== 'string' || typeof tree.repo !== 'string' || typeof tree.branch !== 'string') throw new Error('This proposal names no worktree')
  return { path: tree.path, repo: tree.repo, branch: tree.branch, lost: Array.isArray(tree.lost) ? tree.lost : [] }
}

async function git(exec: Exec, args: string[]): Promise<string> {
  const r = await exec(['git', ...SAFE_GIT, ...args], { timeoutMs: 60_000 })
  if (!r.ok) throw new Error((r.err || r.out).trim() || `git ${args.join(' ')} failed`)
  return r.out
}

export const worktree: Kind = {
  kinds: ['worktree'],
  isEditable: false,
  build: async req => {
    const path = text(req, 'path')
    const repo = text(req, 'repo')
    const branch = text(req, 'branch')
    if (!isSessionTree(repo, path)) throw invalid('path must be a worktree under the repo’s .claude/worktrees', 'path')
    if (!BRANCH.test(branch)) throw invalid('branch is not a branch name', 'branch')
    const lost = Array.isArray(req.lost) ? req.lost.filter((x): x is string => typeof x === 'string').slice(0, 5) : []
    const name = basename(path)
    return {
      kind: 'worktree',
      ...headed({ subject: name, action: t('approvals.worktree.action'), detail: lost.join(t('monitors.merged.and')) }),
      key: `worktree:${path}`,
      pr: { key: `worktree:${path}`, url: '', number: '', forge: '', repo: basename(repo), ref: branch },
      tree: { path, repo, branch, lost },
      briefing: t('approvals.worktree.briefing', { path, branch, lost: lost.join(t('monitors.merged.and')) }),
    }
  },
  run: async (p, cx) => {
    const tree = treeOf(p)
    if (!isSessionTree(tree.repo, tree.path)) throw new Error('That worktree is not under the repo’s .claude/worktrees')
    const at = branchAt(await git(cx.exec, ['-C', tree.repo, 'worktree', 'list', '--porcelain']), tree.path)
    if (at === null) throw new Error(t('approvals.worktree.gone', { path: tree.path }))
    if (at !== tree.branch) throw new Error(t('approvals.worktree.moved', { path: tree.path, branch: at }))
    await git(cx.exec, ['-C', tree.repo, 'worktree', 'remove', '--force', tree.path])
    await git(cx.exec, ['-C', tree.repo, 'branch', '-D', tree.branch])
    return { message: t('approvals.worktree.deleted', { path: tree.path, branch: tree.branch }) }
  },
}
