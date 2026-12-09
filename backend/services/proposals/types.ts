// What a proposal kind is to dominusd (services/proposals/): how one is made
// from an agent's request (POST /v1/proposals) and how it runs once approved.
// The store, the lock, the deadline, the policy and settling are the same for
// every kind (engine.ts): a kind only gathers and sends.

import type { RunResult } from '../../core/proc.ts'
import type { FetchLike } from '../tickets/jira.ts'

// A proposal file as it's stored: snake_case, every field the kind wrote.
// id, kind, status, at, title, key, session, claude_session, pane, tmux and pr
// are every kind's; the rest is the kind's own (thread, body, commits, job…).
export type StoredCore = { id: string; kind: string; status: string; at: number; title: string; key: string; session: string; pr: PrInfo }
export type Stored = StoredCore & Record<string, unknown>
// What a kind's build gives: the stored fields but those the store fills.
export type Built = Omit<StoredCore, 'id' | 'status' | 'at' | 'session'> & Record<string, unknown>

// A PR, an MR or a Jira ticket as proposals name it. `key` is what the
// replacement rule and the watchers match on: host/project#number for a PR,
// jira:<KEY> for a ticket, host/project/pipelines/<id> for a pipeline or
// Actions run outside a PR (`isPipeline`, its `number` the pipeline's id).
export type PrInfo = { key: string; url: string; host?: string; project?: string; number: string | number; forge: string; repo: string; ref: string; isPipeline?: boolean }

// Who proposed it, from dominusd's own record of the caller (never from the
// request): its Claude Code session, its pane on the tab server ('' for a
// background agent), and `tmux` ('' for the tab server).
export type Who = { session: string; pane: string; tmux: string }

// A refusal while proposing, as the API answers it: 422 invalid (with the
// field), 422 forge-failed, 422 not-a-worktree, 422 kind-off, 409 running.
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

// A program run in a process group of its own, which its timeout stops
// whole (agents/proposals.ts runGroup), with stdin closed. Tests hand a fake.
export type Exec = (args: string[], opts?: { cwd?: string; timeoutMs?: number; env?: Record<string, string | undefined> }) => Promise<RunResult>

// fetch, for Jira (tickets/jira.ts). Tests hand a fake.
export type Fetch = FetchLike

// The approval's deadline. dominusd gives each approval 180 s; a step that
// sends something doesn't start with under 90 s left (`inTime` throws), so
// nothing goes out after the tray said it stopped.
export type Clock = { left: () => number; inTime: (what: string) => void }

export type ProposeCx = {
  exec: Exec
  fetch: Fetch
  // Settings > Approvals and the rest, as settings/settings.ts load() reads them.
  settings: Record<string, unknown>
  // The settled approvals' log (engine.ts history()), which limits auto retries.
  history: () => HistoryEntry[]
  env: Record<string, string | undefined>
}

export type RunCx = { exec: Exec; fetch: Fetch; clock: Clock; env: Record<string, string | undefined> }

// One line of approvals/log.jsonl (engine.ts logSettled()).
export type HistoryEntry = { at?: number; pr?: string; kind?: string; job?: unknown; name?: unknown; ok?: boolean; auto?: boolean; claude_session?: string }

// What approving a proposal of the kind does, after the store has locked it,
// checked it waits, applied an edited body and marked it running.
export type Ran = { message: string; extra?: Record<string, unknown> }

// A hand-back instead of a run: the session does it (a move; a push with
// commits dropped).
export type HandBack = { message: string; extra?: Record<string, unknown> }

export type Kind = {
  // The kinds this definition makes (one, or retry/manual/deploy together).
  kinds: readonly string[]
  // Whether the user may edit `body` before it's sent.
  isEditable: boolean
  // Read and dismissed, never approved: a notice.
  isDismissOnly?: boolean
  // Checks the request's fields (camelCase, as POST /v1/proposals has them,
  // `kind` included), reads from the forge or git what will run, and gives
  // back the stored fields: kind, title, key, pr and the kind's own. Throws
  // ProposeError. `session` is the caller's, for the babysitter's notes.
  build: (req: Record<string, unknown>, who: Who, cx: ProposeCx) => Promise<Built>
  // Settings may only make it ask, never skip asking: true forces ask (a
  // deploy-like job, a push that removes commits, a reply with a briefing, a
  // retry already retried on its own once).
  mustAsk?: (p: Stored, cx: ProposeCx) => boolean
  // A policy of the kind's own for this proposal, over Settings › Approvals'
  // (mustAsk still wins), or null for Approvals'.
  policy?: (p: Stored, settings: Record<string, unknown>) => 'auto' | 'ask' | null
  // Settles it without running it, or null to run it. `drop` is the commits
  // the user left out of a push.
  handBack?: (p: Stored, drop: readonly string[]) => HandBack | null
  // Sends it. Throws an Error whose message says what went wrong, in words
  // for the tray; nothing may be sent after `clock.inTime` throws.
  run: (p: Stored, cx: RunCx) => Promise<Ran>
}
