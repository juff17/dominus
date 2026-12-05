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
//   admin     settings, prompt files and tokens
//   local     what acts on this desktop: going to an agent, the layout, a
//             terminal's command line
//   terminal  a live terminal (none yet)
//
// Your token has every scope. dominusd makes a new one each time it starts
// and writes it to api.token beside the socket, readable by you alone; a
// client reads it there for each call, so one that outlives a restart goes
// on. Agents don't get it: the sandbox denies reading it, and the hub
// plugin's approval-guard.py denies commands that name it or the socket.
// A token minted through POST /v1/tokens holds read and act at most, never
// more than its caller's. It's kept, by its hash, in api-tokens.json in the
// state folder, readable by you alone, so it lasts across restarts until it's
// revoked (DELETE /v1/tokens/{name}) or its name is minted again.

import { createHash, randomBytes } from 'node:crypto'
import { file } from '../core/contract.ts'
import { isRecord, readJsonFile, writeAtomic } from '../core/json.ts'
import { logger, onceLogger } from '../core/log.ts'

export const SCOPES = ['read', 'act', 'spawn', 'approve', 'admin', 'local', 'terminal'] as const
export type Scope = (typeof SCOPES)[number]
// What a minted token may hold.
export const MINTABLE: readonly Scope[] = ['read', 'act']
// /v1/health answers anyone, so a client can tell dominusd is up.
export type RouteScope = Scope | 'public'

export type Tokens = {
  // The scopes an Authorization header's token holds, or null for none.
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

// Tokens are kept by their hash, so a lookup never compares the secret
// itself. `save` writes yours, made anew each start; `store` keeps the
// minted ones. Tests hand both stand-ins.
export function tokens(save: (token: string) => void = token => writeAtomic(file('apiToken'), `${token}\n`, 0o600), store: MintedStore = fileStore()): Tokens {
  const own = fresh()
  const yours = hash(own)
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
  return {
    scopesOf: header => {
      const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '')
      if (!m) return null
      const h = hash(m[1])
      if (h === yours) return ALL
      const t = minted.find(x => x.hash === h)
      return t ? new Set(t.scopes) : null
    },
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
