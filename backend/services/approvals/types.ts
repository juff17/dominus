import type { RunResult } from '../../core/proc.ts'
import type { FetchLike } from '../../clients/jira/jira.ts'

export const By = { User: 'user', Auto: 'auto', Agent: 'agent' } as const
export type By = (typeof By)[keyof typeof By]

type StoredCore = { id: string; kind: string; status: string; at: number; title: string; key: string; session: string; pr: PrInfo }
export type Stored = StoredCore & Record<string, unknown>
type Built = Omit<StoredCore, 'id' | 'status' | 'at' | 'session'> & Record<string, unknown>

export type PrInfo = { key: string; url: string; host?: string; project?: string; number: string | number; forge: string; repo: string; ref: string; title?: string; isPipeline?: boolean }

export type Who = { session: string; ids?: readonly string[]; pane: string; tmux: string }

export class ProposeError extends Error {
  status: number
  type: string
  field: string
  constructor(status: number, type: string, message: string, field = '') {
    super(message)
    this.status = status
    this.type = type
    this.field = field
  }
}

export class OutdatedError extends Error {}

export class OnlyUserError extends Error {}

export type Exec = (args: string[], opts?: { cwd?: string; timeoutMs?: number; env?: Record<string, string | undefined> }) => Promise<RunResult>

export type Fetch = FetchLike

export type Clock = { left: () => number; inTime: (what: string) => void }

export type ProposeCx = {
  exec: Exec
  fetch: Fetch
  history: () => HistoryEntry[]
  env: Record<string, string | undefined>
}

export type RunCx = { exec: Exec; fetch: Fetch; clock: Clock; env: Record<string, string | undefined> }

export type HistoryEntry = { at?: number; pr?: string; kind?: string; job?: unknown; name?: unknown; ok?: boolean; auto?: boolean; claude_session?: string; place?: string; isUnsure?: boolean }

export type Ran = { message: string; extra?: Record<string, unknown>; isLater?: boolean }

export type HandBack = { message: string; extra?: Record<string, unknown> }

export type Kind = {
  kinds: readonly string[]
  isEditable: boolean
  isDismissOnly?: boolean
  build: (req: Record<string, unknown>, who: Who, cx: ProposeCx) => Promise<Built>
  mustAsk?: (p: Stored, cx: ProposeCx) => boolean
  handBack?: (p: Stored, drop: readonly string[]) => HandBack | null
  run: (p: Stored, cx: RunCx) => Promise<Ran>
  isDue?: (p: Stored, cx: RunCx) => Promise<boolean>
}
