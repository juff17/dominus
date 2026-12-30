import type { JsonRecord } from '../../core/json.ts'

export const CoderId = { Claude: 'claude', Antigravity: 'antigravity' } as const
export type CoderId = (typeof CoderId)[keyof typeof CoderId]
export type HookedId = Exclude<CoderId, typeof CoderId.Claude>

export const SessionStatus = { Busy: 'busy', Idle: 'idle', Waiting: 'waiting' } as const
export type SessionStatus = (typeof SessionStatus)[keyof typeof SessionStatus]

export const SESSION_WATCH = 'watcher'
export const watchesWithSession = (monitorKey: string): boolean => monitorKey.endsWith(`:${SESSION_WATCH}`)

export type HookedSession = { sessionId: string; cwd: string; status: SessionStatus }

export type SharedTool = { name: string; input: JsonRecord }
export type ToolEvent = SharedTool & { cwd: string; sessionId: string }

export type HookedCoder = {
  id: HookedId
  program: string
  isHeadless: (argv: readonly string[]) => boolean
  transcriptOf: (sessionId: string) => string
  entriesOf: (line: string) => unknown[]
  sessionOf: (event: JsonRecord) => HookedSession | null
  toolOf: (event: JsonRecord) => ToolEvent | null
  refusal: (reason: string) => JsonRecord
}

export const isSessionId = (v: string): boolean => /^\w[\w-]*$/.test(v)
