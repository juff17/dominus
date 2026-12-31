import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import type { Agent } from '../../agents/classify.ts'
import { LIST_FILTERS, SAFE_GIT, withoutRepoFilters } from '../../core/git.ts'
import { t } from '../../core/text.ts'
import { headed } from './headline.ts'
import { type Exec, type Kind, OnlyUserError, ProposeError, type Stored } from './types.ts'

const invalid = (message: string, field: string): ProposeError => new ProposeError(422, 'invalid', message, field)

type User = Pick<Agent, 'id' | 'pid' | 'title'>
export type TreeUsers = (path: string) => readonly User[] | null
type TreeInfo = { path: string; repo: string; branch: string; lost: string[]; sign: string; closing?: number }

const CLOSING_MS = 30_000

const BRANCH = /^[\w.][\w./-]{0,199}$/

function text(req: Record<string, unknown>, key: string): string {
  const v = req[key]
  if (typeof v !== 'string' || !v.trim()) throw invalid(`A worktree deletion needs ${key}`, key)
  return v.trim()
}

export function isSessionTree(repo: string, path: string): boolean {
  const root = `${join(repo, '.claude', 'worktrees')}/`
  return isAbsolute(repo) && path.startsWith(root) && path !== root && path === resolve(path)
}

export const holdsTrees = (porcelain: string, path: string): boolean => porcelain.split('\n').some(l => l.startsWith(`worktree ${path}/`))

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
  return { path: tree.path, repo: tree.repo, branch: tree.branch, lost: Array.isArray(tree.lost) ? tree.lost : [], sign: typeof tree.sign === 'string' ? tree.sign : '', ...(typeof tree.closing === 'number' ? { closing: tree.closing } : {}) }
}

async function git(exec: Exec, args: string[]): Promise<string> {
  const r = await exec(['git', ...SAFE_GIT, ...args], { timeoutMs: 60_000 })
  if (!r.ok) throw new Error((r.err || r.out).trim() || `git ${args.join(' ')} failed`)
  return r.out
}

async function heldIn(exec: Exec, path: string): Promise<Pick<TreeInfo, 'lost' | 'sign'>> {
  const listed = await exec(['git', ...SAFE_GIT, '-C', path, ...LIST_FILTERS], { timeoutMs: 60_000 })
  if (!listed.ok && listed.exit !== 1) throw new Error((listed.err || listed.out).trim() || 'git config failed')
  const at = [...withoutRepoFilters(listed.out), '-C', path]
  const head = await git(exec, [...at, 'rev-parse', 'HEAD'])
  const status = await git(exec, [...at, 'status', '--porcelain', '-z', '--untracked-files=all'])
  const unpushed = Number(await git(exec, [...at, 'rev-list', '--count', 'HEAD', '--not', '--remotes']))
  const files = status.split('\0').filter(Boolean)
  const stamps = files.map(f => {
    const st = lstatSync(join(path, f.slice(3)), { throwIfNoEntry: false })
    return st ? `${st.size}:${st.mtimeMs}` : ''
  })
  return {
    lost: [...(files.length ? [t('monitors.merged.uncommitted', { n: files.length })] : []), ...(unpushed ? [t('monitors.merged.unpushed', { n: unpushed })] : [])],
    sign: createHash('sha256').update(JSON.stringify([head.trim(), unpushed, files, stamps])).digest('hex'),
  }
}

const lostIn = (lost: readonly string[]): string => lost.join(t('monitors.merged.and')) || t('approvals.worktree.nothing')

const shown = (tree: TreeInfo) => ({
  ...headed({ subject: basename(tree.path), action: t('approvals.worktree.action'), detail: tree.lost.join(t('monitors.merged.and')) }),
  tree,
  briefing: t('approvals.worktree.briefing', { path: tree.path, branch: tree.branch, lost: lostIn(tree.lost) }),
})

function refuseInUse(p: Stored, tree: TreeInfo, usersOf: TreeUsers): void {
  const users = usersOf(tree.path)
  if (!users) throw new Error(t('approvals.worktree.unlisted', { path: tree.path }))
  const isClosing = (a: User): boolean => a.id === p.session && a.pid === tree.closing && Date.now() - p.at < CLOSING_MS
  const user = users.find(a => !isClosing(a))
  if (user) throw new Error(t('approvals.worktree.inUse', { path: tree.path, agent: user.title }))
}

export const worktreeKind = (usersOf: TreeUsers): Kind => ({
  kinds: ['worktree'],
  isEditable: false,
  build: async (req, who, cx) => {
    const path = text(req, 'path')
    const repo = text(req, 'repo')
    const branch = text(req, 'branch')
    if (!isSessionTree(repo, path)) throw invalid('path must be a worktree under the repo’s .claude/worktrees', 'path')
    if (!BRANCH.test(branch)) throw invalid('branch is not a branch name', 'branch')
    const { sign, lost } = await heldIn(cx.exec, path)
    const closing = usersOf(path)?.find(a => a.id === who.session)?.pid
    return {
      kind: 'worktree',
      ...shown({ path, repo, branch, lost, sign, ...(closing === undefined ? {} : { closing }) }),
      key: `worktree:${path}`,
      pr: { key: `worktree:${path}`, url: '', number: '', forge: '', repo: basename(repo), ref: branch },
    }
  },
  run: async (p, cx) => {
    const tree = treeOf(p)
    if (!isSessionTree(tree.repo, tree.path)) throw new Error('That worktree is not under the repo’s .claude/worktrees')
    const listed = await git(cx.exec, ['-C', tree.repo, 'worktree', 'list', '--porcelain'])
    const at = branchAt(listed, tree.path)
    if (at === null) throw new Error(t('approvals.worktree.gone', { path: tree.path }))
    if (at !== tree.branch) throw new Error(t('approvals.worktree.moved', { path: tree.path, branch: at }))
    if (holdsTrees(listed, tree.path)) throw new Error(t('approvals.worktree.holdsTrees', { path: tree.path }))
    const held = await heldIn(cx.exec, tree.path)
    refuseInUse(p, tree, usersOf)
    if (held.sign !== tree.sign) {
      Object.assign(p, shown({ ...tree, ...held }))
      throw new OnlyUserError(t('approvals.worktree.changed', { path: tree.path, lost: lostIn(held.lost) }))
    }
    await git(cx.exec, ['-C', tree.repo, 'worktree', 'remove', '--force', tree.path])
    await git(cx.exec, ['-C', tree.repo, 'branch', '-D', tree.branch])
    return { message: t('approvals.worktree.deleted', { path: tree.path, branch: tree.branch }) }
  },
})
