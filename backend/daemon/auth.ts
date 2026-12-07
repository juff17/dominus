// Who may call which route. Every route names one scope (http.ts route()),
// and every request carries a token, `Authorization: Bearer <token>`, whose
// scopes must hold it:
//
//   read      everything that only reads
//   act       stopping and changing things, except below
//   spawn     starting an agent, a monitor or a todo filer, or restarting
//             one: each runs Claude, a monitor unsandboxed with your forge
//             login
//   approve   approving, turning down or dismissing a proposal, answering a
//             prompt, running a gate: what goes out under your name
//   propose   what an agent asks of you: making a proposal or a tray note,
//             and withdrawing its own
//   admin     settings, prompt files and tokens
//   local     what acts on this desktop: going to an agent, the layout, a
//             terminal's command line
//   terminal  a live terminal (none yet)
//
// Your token has every scope. dominusd makes a new one each time it starts
// and writes it to api.token beside the socket, readable by you alone; a
// client reads it there for each call, so one that outlives a restart goes
// on. Agents don't get it: the sandbox denies reading it, and the hub
// plugin's approval-guard hook denies commands that name it or the socket.
//
// The Dominus MCP server's token, mcp.token beside api.token, is made anew
// each start too. It holds read, act and propose, and it's bound to a
// caller: every request with it names, in Dominus-Caller, the pid of the
// Claude Code process the server serves (daemon/caller.ts). It reaches only
// the routes in BOUND_ROUTES, the ones the server's tools call, so it can't
// read another agent's transcript or the tray's rows, nor close a tab, even
// where its scopes would allow it. The sandbox denies reading it as it does
// api.token; MCP servers run outside the sandbox, so the server can.
// A token minted through POST /v1/tokens holds read and act at most, never
// more than its caller's. It's kept, by its hash, in api-tokens.json in the
// state folder, readable by you alone, so it lasts across restarts until it's
// revoked (DELETE /v1/tokens/{name}) or its name is minted again.

import { createHash, randomBytes } from 'node:crypto'
import { file } from '../core/contract.ts'
import { isRecord, readJsonFile, writeAtomic } from '../core/json.ts'
import { logger, onceLogger } from '../core/log.ts'

export const SCOPES = ['read', 'act', 'propose', 'spawn', 'approve', 'admin', 'local', 'terminal'] as const
export type Scope = (typeof SCOPES)[number]
// What a minted token may hold.
export const MINTABLE: readonly Scope[] = ['read', 'act']
// What the MCP server's token holds.
export const BOUND_SCOPES: readonly Scope[] = ['read', 'act', 'propose']
// /v1/health answers anyone, so a client can tell dominusd is up.
export type RouteScope = Scope | 'public'

// The only routes a caller-bound token may call, as `METHOD /path` the way
// http.ts route() names them: what backend/mcp/tools.ts calls, and nothing
// else. Its proposals, notes and snapshot are filtered to its own agent
// (daemon/caller.ts); the agents, monitors, PRs, pipelines, tickets, todos
// and settings it may read whole.
export const BOUND_ROUTES: ReadonlySet<string> = new Set([
  'GET /v1/health',
  'GET /v1/snapshot',
  'GET /v1/agents',
  'GET /v1/monitors',
  'GET /v1/prs',
  'POST /v1/prs/refresh',
  'GET /v1/pipelines',
  'GET /v1/tickets',
  'GET /v1/todos',
  'POST /v1/todos',
  'PATCH /v1/todos/{todoId}',
  'GET /v1/settings',
  'GET /v1/proposals',
  'GET /v1/proposals/{proposalId}',
  'POST /v1/proposals',
  'POST /v1/proposals/{proposalId}/withdraw',
  'POST /v1/proposals/{proposalId}/self-approve',
  'POST /v1/notes',
  'DELETE /v1/notes/{noteId}',
])

// What a token is given: its scopes, and whether every request with it must
// name a caller.
export type Grant = { scopes: ReadonlySet<Scope>; isCallerBound: boolean }

export type Tokens = {
  // What an Authorization header's token is given, or null for none.
  grantOf: (header: string | undefined) => Grant | null
  // Its scopes alone, or null for none.
  scopesOf: (header: string | undefined) => ReadonlySet<Scope> | null
  // A new token for `name`, in place of any it had.
  mint: (scopes: readonly Scope[], name: string) => string
  // The minted ones, never their secrets.
  list: () => { name: string; scopes: Scope[]; createdAt: number }[]
  // False when no minted token has that name.
  revoke: (name: string) => boolean
}

// A minted token as it's kept: its hash, never the token.
export type Minted = { hash: string; scopes: Scope[]; name: string; at: number }
export type MintedStore = { load: () => Minted[]; save: (list: readonly Minted[]) => void }

const hash = (token: string): string => createHash('sha256').update(token).digest('hex')
const fresh = (): string => randomBytes(32).toString('base64url')

const log = logger('dominusd')
const ALL: ReadonlySet<Scope> = new Set(SCOPES)

// What's read back is held to MINTABLE, so an entry written into the file
// by hand gets read and act at most, never approve, admin or spawn.
export function readMinted(v: unknown): Minted[] {
  if (!isRecord(v) || !Array.isArray(v.tokens)) return []
  return v.tokens.flatMap((t): Minted[] => {
    if (!isRecord(t) || typeof t.hash !== 'string' || !/^[0-9a-f]{64}$/.test(t.hash) || typeof t.name !== 'string' || !Array.isArray(t.scopes)) return []
    const scopes = t.scopes.filter((s): s is Scope => typeof s === 'string' && isScope(s) && MINTABLE.includes(s))
    return scopes.length ? [{ hash: t.hash, name: t.name.slice(0, 80), scopes, at: typeof t.at === 'number' ? t.at : 0 }] : []
  })
}

// api-tokens.json in the state folder, readable by you alone, so a client
// given a token (the MCP server, a paired device) keeps it across restarts.
export function fileStore(path = file('apiTokens')): MintedStore {
  return {
    load: () => {
      const v = readJsonFile(path, onceLogger(log), 'minted tokens unreadable')
      return v === undefined ? [] : readMinted(v)
    },
    save: list => writeAtomic(path, `${JSON.stringify({ tokens: list }, null, 2)}\n`, 0o600),
  }
}

const saveTo =
  (path: string) =>
  (token: string): void =>
    writeAtomic(path, `${token}\n`, 0o600)

// Tokens are kept by their hash, so a lookup never compares the secret
// itself. `save` writes yours and `saveMcp` the MCP server's, both made anew
// each start; `store` keeps the minted ones. Tests hand stand-ins.
export function tokens(save: (token: string) => void = saveTo(file('apiToken')), store: MintedStore = fileStore(), saveMcp: (token: string) => void = saveTo(file('mcpToken'))): Tokens {
  const own = fresh()
  const yours = hash(own)
  const mcp = fresh()
  const mcpHash = hash(mcp)
  const bound: Grant = { scopes: new Set(BOUND_SCOPES), isCallerBound: true }
  let minted = store.load()
  // Kept only once it's saved, so a token handed out always outlasts a
  // restart; a failure is the caller's 500.
  const keep = (next: Minted[]) => {
    try {
      store.save(next)
    } catch (err) {
      log.error('minted tokens not saved', { err })
      throw err
    }
    minted = next
  }
  save(own)
  saveMcp(mcp)
  const grantOf = (header: string | undefined): Grant | null => {
    const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '')
    if (!m) return null
    const h = hash(m[1])
    if (h === yours) return { scopes: ALL, isCallerBound: false }
    if (h === mcpHash) return bound
    const t = minted.find(x => x.hash === h)
    return t ? { scopes: new Set(t.scopes), isCallerBound: false } : null
  }
  return {
    grantOf,
    scopesOf: header => grantOf(header)?.scopes ?? null,
    mint: (scopes, name) => {
      const token = fresh()
      keep([...minted.filter(x => x.name !== name), { hash: hash(token), scopes: [...scopes], name, at: Date.now() }])
      return token
    },
    list: () => minted.map(t => ({ name: t.name, scopes: t.scopes, createdAt: t.at })),
    revoke: name => {
      if (!minted.some(x => x.name === name)) return false
      keep(minted.filter(x => x.name !== name))
      return true
    },
  }
}

export const isScope = (s: string): s is Scope => (SCOPES as readonly string[]).includes(s)
