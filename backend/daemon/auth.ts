import { createHash, randomBytes } from 'node:crypto'
import { file } from '../core/contract.ts'
import { isRecord, writeAtomic } from '../core/json.ts'
import { logger, onceLogger } from '../core/log.ts'
import { readStateFile, writeStateFile } from '../core/state-file.ts'

export const Scope = { Read: 'read', Act: 'act', Propose: 'propose', Spawn: 'spawn', Approve: 'approve', Admin: 'admin', Local: 'local', Terminal: 'terminal' } as const
export type Scope = (typeof Scope)[keyof typeof Scope]
const SCOPES: readonly Scope[] = Object.values(Scope)
export const MINTABLE: readonly Scope[] = [Scope.Read, Scope.Act]
export const BOUND_SCOPES: readonly Scope[] = [Scope.Read, Scope.Act, Scope.Propose]
export const RouteScope = { ...Scope, Public: 'public' } as const
export type RouteScope = (typeof RouteScope)[keyof typeof RouteScope]

export const UNWATCHED_ROUTE = 'POST /v1/mcp/sessions'

export const BOUND_ROUTES: ReadonlySet<string> = new Set([
  UNWATCHED_ROUTE,
  'GET /v1/health',
  'GET /v1/snapshot',
  'GET /v1/agents',
  'GET /v1/monitors',
  'GET /v1/prs',
  'POST /v1/prs/refresh',
  'GET /v1/pipelines',
  'GET /v1/tickets',
  'GET /v1/tickets/fields',
  'GET /v1/tickets/drafts/{draftId}',
  'POST /v1/tickets/drafts/{draftId}/versions',
  'POST /v1/tickets/session-drafts',
  'GET /v1/todos',
  'POST /v1/todos',
  'PATCH /v1/todos/{todoId}',
  'GET /v1/settings',
  'GET /v1/automations',
  'GET /v1/proposals',
  'GET /v1/proposals/{proposalId}',
  'POST /v1/proposals',
  'GET /v1/approval-history',
  'GET /v1/posted-comments',
  'POST /v1/proposals/{proposalId}/withdraw',
  'POST /v1/proposals/{proposalId}/self-approve',
  'PUT /v1/flags',
  'GET /v1/environments',
  'POST /v1/environments/use',
  'POST /v1/notes',
  'DELETE /v1/notes/{noteId}',
  'GET /v1/logs/search',
  'GET /v1/logs/status',
  'GET /v1/logs/context',
  'PATCH /v1/logs/comments/{commentId}',
  'PATCH /v1/watchers/{watcherId}',
  'GET /v1/watchers/{watcherId}/feed',
  'GET /v1/reports',
  'POST /v1/reports',
  'POST /v1/reports/{reportId}/updates',
])

type Grant = { scopes: ReadonlySet<Scope>; isCallerBound: boolean }

export type Tokens = {
  grantOf: (header: string | undefined) => Grant | null
  scopesOf: (header: string | undefined) => ReadonlySet<Scope> | null
  mint: (scopes: readonly Scope[], name: string) => string
  list: () => { name: string; scopes: Scope[]; createdAt: number }[]
  revoke: (name: string) => boolean
}

export type Minted = { hash: string; scopes: Scope[]; name: string; at: number }
export type MintedStore = { load: () => Minted[]; save: (list: readonly Minted[]) => void }

const hash = (token: string): string => createHash('sha256').update(token).digest('hex')
const fresh = (): string => randomBytes(32).toString('base64url')

const log = logger('dominusd')
const ALL: ReadonlySet<Scope> = new Set(SCOPES)

export function readMinted(v: unknown): Minted[] {
  if (!isRecord(v) || !Array.isArray(v.tokens)) return []
  return v.tokens.flatMap((t): Minted[] => {
    if (!isRecord(t) || typeof t.hash !== 'string' || !/^[0-9a-f]{64}$/.test(t.hash) || typeof t.name !== 'string' || !Array.isArray(t.scopes)) return []
    const scopes = t.scopes.filter((s): s is Scope => typeof s === 'string' && isScope(s) && MINTABLE.includes(s))
    return scopes.length ? [{ hash: t.hash, name: t.name.slice(0, 80), scopes, at: typeof t.at === 'number' ? t.at : 0 }] : []
  })
}

export function fileStore(path = file('apiTokens')): MintedStore {
  return {
    load: () => readStateFile({ file: path, parse: readMinted, log: onceLogger(log), unreadable: 'minted tokens unreadable' }),
    save: list => writeStateFile(path, { tokens: list }, true),
  }
}

const saveTo =
  (path: string) =>
  (token: string): void =>
    writeAtomic(path, `${token}\n`, 0o600)

export function tokens(save: (token: string) => void = saveTo(file('apiToken')), store: MintedStore = fileStore(), saveMcp: (token: string) => void = saveTo(file('mcpToken'))): Tokens {
  const own = fresh()
  const yours = hash(own)
  const mcp = fresh()
  const mcpHash = hash(mcp)
  const bound: Grant = { scopes: new Set(BOUND_SCOPES), isCallerBound: true }
  let minted = store.load()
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
