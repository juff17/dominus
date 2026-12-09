import type { RunResult } from '../core/proc.ts'

const running = new Map<string, Promise<RunResult>>()

export function respawnOnce(jobId: string, respawn: () => Promise<RunResult>): Promise<RunResult> {
  const under = running.get(jobId)
  if (under) return under
  const p = respawn().finally(() => running.delete(jobId))
  running.set(jobId, p)
  return p
}
