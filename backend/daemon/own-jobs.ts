import { TICK_MS } from '../agents/tick.ts'
import type { Job } from '../core/jobs.ts'

const PUBLISH_MS = 1000
const IDLE_CHECK_MS = 5000
const BUILD_CHECK_MS = 30_000

export const Wake = { Changed: 'changed' } as const

type OwnWork = { readAgents: () => Promise<void>; publish: () => void; checkIdle: () => void; checkBuild: (() => void) | null }

export const ownJobs = ({ readAgents, publish, checkIdle, checkBuild }: OwnWork): Job[] => [
  { name: 'read agents', everyMs: TICK_MS, isRested: true, wakeOn: [Wake.Changed], run: readAgents },
  { name: 'publish', everyMs: PUBLISH_MS, run: publish },
  { name: 'check if idle', everyMs: IDLE_CHECK_MS, run: checkIdle },
  ...(checkBuild ? [{ name: 'check for new code', everyMs: BUILD_CHECK_MS, run: checkBuild }] : []),
]
