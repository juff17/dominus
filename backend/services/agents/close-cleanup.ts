import { statSync } from 'node:fs'
import type { Agent } from '../../agents/classify.ts'
import { agentsIn, sessionTree } from '../../agents/folders.ts'
import { type RemovalWorld, deleteRest, removeWorktree } from '../../agents/remove-worktree.ts'
import { errorMessage } from '../../core/log.ts'
import { brief } from '../../core/plain.ts'
import { branchAt, holdsTrees, isSessionTree } from '../../core/repos.ts'
import { t } from '../../core/text.ts'
import { find, live } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import { appOfRemote } from '../../clients/forge/hosts.ts'
import { type Result, Tone } from '../../core/result.ts'
import { whatWouldBeLost } from '../monitors/public.ts'

const TreeOutcomeKind = { Off: 'off', None: 'none', Shared: 'shared' } as const
type TreeOutcomeKind = (typeof TreeOutcomeKind)[keyof typeof TreeOutcomeKind]
export type TreeOutcome =
  | { kind: TreeOutcomeKind }
  | { kind: 'removed'; path: string; branch: string; rest: string }
  | { kind: 'asked'; path: string; lost: string[] }
  | { kind: 'failed'; path: string; err: string }

export type CloseWorld = RemovalWorld & {
  settings: () => Settings
  agents: () => readonly Agent[] | null
  propose: (req: Record<string, unknown>, session: string) => Promise<unknown>
}

const NO_REMOTE = 2

const isOpenAgain = (a: Agent, agents: readonly Agent[]): boolean => agents.some(o => o.id === a.id && Boolean(o.pid) && o.pid !== a.pid)

export async function cleanSessionTree(a: Agent, w: CloseWorld, closing = Date.now()): Promise<TreeOutcome> {
  const settings = w.settings()
  const rules = settings.automations
  if (!rules.some(r => r.isOn && r.event === 'ends')) return { kind: TreeOutcomeKind.Off }
  const tree = a.cwd ? sessionTree(a.cwd) : null
  if (!tree || !isSessionTree(tree.repo, tree.path) || !statSync(tree.path, { throwIfNoEntry: false })?.isDirectory()) return { kind: TreeOutcomeKind.None }
  const { repo, path } = tree
  const agents = w.agents()
  if (!agents || agentsIn(path, agents, a.id).length) {
    w.log.info('session worktree kept', { id: a.id, path, why: agents ? 'another session uses it' : 'the sessions are not listed yet' })
    return { kind: TreeOutcomeKind.Shared }
  }
  const list = await w.git(repo, ['worktree', 'list', '--porcelain'])
  const branch = list.ok ? branchAt(list.out, path) : null
  if (!branch) {
    w.log.info('session worktree kept', { id: a.id, path, why: list.ok ? 'not a worktree on a branch' : 'worktrees unreadable' })
    return { kind: TreeOutcomeKind.None }
  }
  if (holdsTrees(list.out, path)) {
    w.log.info('session worktree kept', { id: a.id, path, why: 'another worktree is inside it' })
    return { kind: TreeOutcomeKind.Shared }
  }
  const origin = await w.git(repo, ['remote', 'get-url', '--', 'origin'])
  if (!origin.ok && origin.exit !== NO_REMOTE) {
    w.log.error('session worktree not checked', { id: a.id, path, err: origin.err.trim() })
    return { kind: 'failed', path, err: origin.err.trim() }
  }
  const app = appOfRemote(origin.out, settings)
  if (!app) {
    w.log.info('session worktree kept', { id: a.id, path, why: 'its origin is on no host that is on in Settings' })
    return { kind: TreeOutcomeKind.None }
  }
  if (!live(rules, app, 'ends').length) return { kind: TreeOutcomeKind.Off }
  const removes = { saved: !!find(rules, app, 'ends', 'saved'), unsaved: !!find(rules, app, 'ends', 'unsaved') }
  const lostAt = (at: string) => whatWouldBeLost(w.git, at)
  let lost = await lostAt(path)
  if (lost === null) {
    w.log.error('session worktree not checked', { id: a.id, path })
    return { kind: 'failed', path, err: 'git status failed' }
  }
  if (!lost.length && removes.saved) {
    const isUsed = () => {
      const now = w.agents()
      return !now || agentsIn(path, now, a.id).length > 0 || isOpenAgain(a, now)
    }
    const removal = await removeWorktree({ repo, path, branch, lostAt, isUsed, own: { jobId: a.jobId, before: closing } }, w)
    if (removal.kind === 'removed') {
      if (removal.branchErr) w.log.warn('session branch not deleted', { id: a.id, branch, err: removal.branchErr })
      w.log.info('session worktree removed', { id: a.id, path, branch, ok: !removal.branchErr })
      return { kind: 'removed', path, branch, rest: removal.rest }
    }
    if (removal.kind === 'used') {
      w.log.info('session worktree kept', { id: a.id, path, why: 'an agent started in it, or it changed' })
      return { kind: TreeOutcomeKind.Shared }
    }
    if (removal.kind === 'failed') {
      w.log.error('session worktree not removed', { id: a.id, path, err: removal.err })
      return { kind: 'failed', path, err: removal.err }
    }
    lost = removal.lost
  }
  if (!lost.length || !removes.unsaved) {
    w.log.info('session worktree kept', { id: a.id, path, why: 'no rule deletes it', app, lost })
    return { kind: TreeOutcomeKind.Off }
  }
  try {
    await w.propose({ kind: 'worktree', path, repo, branch, app, lost }, a.id)
    w.log.info('session worktree asked', { id: a.id, path, branch, lost })
    return { kind: 'asked', path, lost }
  } catch (err) {
    w.log.error('session worktree not asked', { id: a.id, path, err: errorMessage(err) })
    return { kind: 'failed', path, err: errorMessage(err) }
  }
}

const failedWords = (path: string, err: string): string => t('hub.notes.treeFailed', { path, err: brief(err) })

export type CleanupWorld = CloseWorld & { note: (title: string, message: string, session: string) => void }

export async function closeWithTree(a: Agent, close: () => Promise<Result>, isAsked: boolean, w: CleanupWorld): Promise<Result> {
  const closing = Date.now()
  const r = await close()
  if (!r.isOk) return r
  const tree = await cleanSessionTree(a, w, closing)
  const say = (said: string): Result => ({ ...r, message: [r.message, said].filter(Boolean).join(' ') })
  const noted = (path: string, err: string): string => {
    const said = failedWords(path, err)
    try {
      w.note(a.title, said, a.id)
    } catch (err) {
      w.log.error('session worktree note not written', { id: a.id, path, err: errorMessage(err) })
    }
    return said
  }
  if (tree.kind === 'removed') {
    void deleteRest(tree.rest, w.log).then(err => err && noted(tree.path, err))
    return say(t('hub.notes.treeRemoved', { path: tree.path }))
  }
  if (tree.kind === 'asked') return say(t('hub.notes.treeAsked', { path: tree.path }))
  if (tree.kind !== 'failed') return r
  return { ...say(isAsked ? failedWords(tree.path, tree.err) : noted(tree.path, tree.err)), tone: Tone.Warn }
}
