import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Past } from '../agents/history.ts'
import { CoderId } from '../agents/coders/coder.ts'
import type { Host } from '../agents/coders/host.ts'
import { type BgSpawn, type TaskSpec, type LaunchPlan, type TicketSession, coderRefusal, launch, ticketSessionOf } from '../agents/launch.ts'
import { Starter, sandboxed } from '../agents/sandbox-policy.ts'
import { headOf } from '../agents/stopped.ts'
import { findTranscript } from '../agents/tail.ts'
import { reopenWorktree, worktreeOf } from '../agents/worktree.ts'
import type { Logger } from '../core/log.ts'
import { brief, clean } from '../core/plain.ts'
import type { Runner } from '../core/proc.ts'
import { t } from '../core/text.ts'
import { load as settings } from '../settings/settings.ts'
import { BgWhatKind, startInBackground } from './launch.ts'
import { type Result, bad, info, ok } from './result.ts'

export const Where = { Same: 'same', New: 'new' } as const
export type Where = (typeof Where)[keyof typeof Where]
export const WHERE: readonly Where[] = [Where.Same, Where.New]

export type ReopenWorld = {
  run: Runner
  spawn: BgSpawn
  claude: string
  host?: Host
  claudeDir: string
  log: Pick<Logger, 'info' | 'warn' | 'error'>
  now?: () => number
  home?: string
  fetchFirst?: () => boolean
  sandboxHost?: (localSockets: boolean) => string | null
  onReopen?: (p: Past) => void
  values?: () => Readonly<Record<string, unknown>>
}

const ReopenRefusalCode = { FolderGone: 'folder-gone', NoWorktree: 'no-worktree', RepoGone: 'repo-gone' } as const
type ReopenRefusalCode = (typeof ReopenRefusalCode)[keyof typeof ReopenRefusalCode]
export type ReopenRefusal = { code: ReopenRefusalCode; message: string }

export function reopenRefusal(p: Pick<Past, 'cwd' | 'hasFolder' | 'title' | 'branch'>, where: Where): ReopenRefusal | null {
  if (where === Where.Same) return p.hasFolder ? null : { code: ReopenRefusalCode.FolderGone, message: t('desktop.history.folderGone', { path: p.cwd }) }
  const repo = worktreeOf(p.cwd, p.branch)?.repo
  if (!repo) return { code: ReopenRefusalCode.NoWorktree, message: t('desktop.history.noWorktree', { title: p.title }) }
  if (!existsSync(repo)) return { code: ReopenRefusalCode.RepoGone, message: t('desktop.history.repoGone', { path: repo }) }
  return null
}

export function reopenSpec(p: Pick<Past, 'id' | 'title' | 'role' | 'coder'>, cwd: string, v: Readonly<Record<string, unknown>> = settings(), ticket: TicketSession | null = null): TaskSpec {
  return {
    kind: 'task',
    cwd,
    coder: p.coder ?? CoderId.Claude,
    resume: p.id,
    name: p.title,
    model: String(v['newAgent.task.model'] ?? ''),
    mode: String(v['newAgent.task.mode'] ?? ''),
    effort: String(v['newAgent.task.effort'] ?? ''),
    sandbox: sandboxed(Starter.Task, v),
    ...ticket,
    label: p.role,
  }
}

const ticketOf = (w: ReopenWorld, p: Pick<Past, 'id' | 'cwd' | 'coder'>): TicketSession | null =>
  ticketSessionOf(headOf(findTranscript(join(w.claudeDir, 'projects'), { sessionId: p.id, cwd: p.cwd, coder: p.coder }), p.coder).head?.said ?? '')

function carryTranscript(w: ReopenWorld, p: Pick<Past, 'id' | 'cwd'>, to: string): string | null {
  const projects = join(w.claudeDir, 'projects')
  const from = findTranscript(projects, { sessionId: p.id, cwd: p.cwd })
  if (!from) return t('desktop.history.transcriptGone')
  const dir = join(projects, to.replace(/[^a-zA-Z0-9]/g, '-'))
  try {
    mkdirSync(dir, { recursive: true })
    copyFileSync(from, join(dir, `${p.id}.jsonl`))
    return null
  } catch (err) {
    w.log.error('transcript not copied', { id: p.id, path: dir, err })
    return err instanceof Error ? err.message : String(err)
  }
}

export async function reopen(w: ReopenWorld, p: Past, where: Where): Promise<Result<{ jobId: string }>> {
  const refused = reopenRefusal(p, where)
  if (refused) {
    w.log.info('agent not reopened', { id: p.id, where, reason: refused.code })
    return { ...info(refused.message, refused.code), data: { jobId: '' } }
  }
  const values = w.values?.() ?? settings()
  const cannotRun = coderRefusal(reopenSpec(p, p.cwd, values))
  if (cannotRun) {
    w.log.info('agent not reopened', { id: p.id, where, reason: 'coder', coder: p.coder })
    return { ...bad(cannotRun), data: { jobId: '' } }
  }
  let cwd = p.cwd
  if (where === Where.New) {
    const made = await reopenWorktree({ run: w.run, log: w.log, fetch: w.fetchFirst?.() }, p.cwd, p.branch)
    if ('err' in made) return { ...bad(t('desktop.history.worktreeFailed', { err: brief(made.err) })), data: { jobId: '' } }
    if (made.isMoved && !p.coder) {
      const why = carryTranscript(w, p, made.path)
      if (why) return { ...bad(t('desktop.history.reopenFailed', { title: p.title, err: brief(why) })), data: { jobId: '' } }
    }
    cwd = made.path
  }
  w.onReopen?.(p)
  const spec = reopenSpec(p, cwd, values, ticketOf(w, p))
  return startReopened(w, p, where, launch(spec), cwd)
}

async function startReopened(w: ReopenWorld, p: Past, where: Where, plan: LaunchPlan, cwd: string): Promise<Result<{ jobId: string }>> {
  const r = await startInBackground({ spawn: w.spawn, claude: w.claude, host: w.host, log: w.log, now: w.now, home: w.home, sandboxHost: w.sandboxHost }, plan, cwd, { id: p.id, kind: BgWhatKind.Agent, title: p.title, again: () => startReopened(w, p, where, plan, cwd), fields: { reopen: where } })
  const data = { jobId: r.jobId }
  if (r.refused) return { ...bad(r.refused), data }
  if (!r.ran || r.err) return { ...bad(t('desktop.history.reopenFailed', { title: p.title, err: brief(r.err || clean(r.out).trim()) })), data }
  return { ...ok(t(where === Where.New ? 'desktop.history.reopenedNew' : 'desktop.history.reopened', { title: p.title, path: cwd })), data }
}
