import { logger } from '../../core/log.ts'
import type { Kind, RunCx, Stored } from './types.ts'

const log = logger('approvals')

type DueWork = { kind: (name: string) => Kind | undefined; runCx: () => RunCx; run: (p: Stored) => Promise<unknown> }

export function dueRunner({ kind, runCx, run }: DueWork): (scheduled: readonly Stored[]) => Promise<number> {
  const inFlight = new Set<string>()

  async function isDue(p: Stored): Promise<boolean> {
    let isNow = false
    try {
      isNow = (await kind(p.kind)?.isDue?.(p, runCx())) === true
    } catch (err) {
      log.warn('schedule not checked', { id: p.id, kind: p.kind, err })
    }
    return isNow
  }

  async function runIfDue(p: Stored, startedPrs: Set<string>): Promise<boolean> {
    inFlight.add(p.id)
    try {
      if (!(await isDue(p)) || startedPrs.has(p.pr?.key)) return false
      startedPrs.add(p.pr?.key)
      await run(p)
      return true
    } finally {
      inFlight.delete(p.id)
    }
  }

  return async scheduled => {
    const startedPrs = new Set<string>()
    const looks = scheduled.filter(p => !inFlight.has(p.id)).map(p => runIfDue(p, startedPrs))
    return (await Promise.all(looks)).filter(Boolean).length
  }
}
