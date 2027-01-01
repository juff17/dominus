import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { errCode } from '../core/log.ts'
import type { RunResult } from '../core/proc.ts'
import { t } from '../core/text.ts'
import { startIn } from './folders.ts'

const running = new Map<string, Promise<RunResult>>()

export function respawnOnce(jobId: string, respawn: () => Promise<RunResult>): Promise<RunResult> {
  const under = running.get(jobId)
  if (under) return under
  const p = respawn().finally(() => running.delete(jobId))
  running.set(jobId, p)
  return p
}

export async function respawnIn<R extends { ok: boolean; err: string }>(cwd: string, jobId: string, respawn: () => Promise<R>): Promise<R | { ok: false; out: ''; err: string; exit: null }> {
  const r = await startIn(cwd, respawn, ({ ok }) => ({ isOk: ok, jobId }))
  return r ?? { ok: false, out: '', err: t('agents.worktreeLeaving', { path: cwd }), exit: null }
}

export const restartedDir = (run: string): string => join(run, 'restarted')

export function claimRestart(dir: string, jobId: string): boolean {
  mkdirSync(dir, { recursive: true })
  try {
    writeFileSync(join(dir, jobId), '', { flag: 'wx' })
    return true
  } catch (err) {
    if (errCode(err) === 'EEXIST') return false
    throw err
  }
}
