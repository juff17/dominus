// `claude respawn <job>`, once at a time per job: the watch restarts a
// stopped agent on its own (tick.ts), and any client can ask too (the hub's
// r, the desktop's Restart). A second ask while one runs waits for that one's
// answer rather than starting the job twice.

import type { RunResult } from '../core/proc.ts'

const running = new Map<string, Promise<RunResult>>()

export function respawnOnce(jobId: string, respawn: () => Promise<RunResult>): Promise<RunResult> {
  const under = running.get(jobId)
  if (under) return under
  const p = respawn().finally(() => running.delete(jobId))
  running.set(jobId, p)
  return p
}
