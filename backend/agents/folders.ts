import { join } from 'node:path'
import { realOf } from '../core/paths.ts'
import { LEAVING, TREES, treeAt } from '../core/repos.ts'
import type { Agent } from './classify.ts'
import { isIdOf } from './owner.ts'

const LISTED_MS = 60_000

type Start = { cwd: string; jobId: string; at: number; until: number }
export type OwnStart = { jobId: string | null | undefined; before: number }

const starts = new Set<Start>()
const leaving = new Set<string>()

const realCwd = (cwd: string): string => {
  const m = TREES.exec(cwd)
  return m ? join(realOf(m[1]), '.claude', 'worktrees', m[2]) : cwd
}

export const sessionTree = (cwd: string): { repo: string; path: string } | null => treeAt(realCwd(cwd))

const isInside = (cwd: string, path: string): boolean => `${realCwd(cwd)}/`.startsWith(`${path}/`)

export const agentsIn = (path: string, agents: readonly Agent[], but = ''): Agent[] => agents.filter(o => !isIdOf(o, but) && isInside(o.cwd, path))

export async function startIn<T>(cwd: string, start: () => Promise<T>, endOf: (started: T) => { isOk: boolean; jobId: string }): Promise<T | null> {
  if (LEAVING.test(cwd) || [...leaving].some(path => isInside(cwd, path))) return null
  const own: Start = { cwd, jobId: '', at: Date.now(), until: Number.POSITIVE_INFINITY }
  starts.add(own)
  let end = { isOk: false, jobId: '' }
  try {
    const started = await start()
    end = endOf(started)
    return started
  } finally {
    if (end.isOk) Object.assign(own, { jobId: end.jobId, until: Date.now() + LISTED_MS })
    else starts.delete(own)
  }
}

export function leaveFolder(path: string, own?: OwnStart): (() => void) | null {
  const now = Date.now()
  for (const s of starts) if (s.until < now) starts.delete(s)
  const isOwn = (s: Start): boolean => own !== undefined && s.jobId !== '' && s.jobId === own.jobId && s.at < own.before
  if (leaving.has(path) || [...starts].some(s => isInside(s.cwd, path) && !isOwn(s))) return null
  leaving.add(path)
  return () => void leaving.delete(path)
}
