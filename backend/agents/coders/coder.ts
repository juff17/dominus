import type { JsonRecord } from '../../core/json.ts'

export const CoderId = { Claude: 'claude', Antigravity: 'antigravity' } as const
export type CoderId = (typeof CoderId)[keyof typeof CoderId]
export type HookedId = Exclude<CoderId, typeof CoderId.Claude>

export const SessionStatus = { Busy: 'busy', Idle: 'idle', Waiting: 'waiting' } as const
export type SessionStatus = (typeof SessionStatus)[keyof typeof SessionStatus]

export type HookedSession = { sessionId: string; cwd: string; status: SessionStatus }

export type HookedCoder = {
  id: HookedId
  program: string
  isHeadless: (argv: readonly string[]) => boolean
  transcriptOf: (sessionId: string) => string
  entriesOf: (line: string) => unknown[]
  sessionOf: (event: JsonRecord) => HookedSession | null
}

export const isSessionId = (v: string): boolean => /^\w[\w-]*$/.test(v)
