// Who may call which route. Every route names one scope (http.ts route()),
// and every request carries a token, `Authorization: Bearer <token>`, whose
// scopes must hold it:
//
//   read      everything that only reads
//   act       starting, stopping and changing things, except below
//   approve   approving, turning down or dismissing a proposal, answering a
//             prompt, running a gate: what goes out under your name
//   admin     settings and prompt files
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
// more than its caller's, and lives as long as this dominusd.

import { createHash, randomBytes } from 'node:crypto'
import { file } from '../core/contract.ts'
import { writeAtomic } from '../core/json.ts'

export const SCOPES = ['read', 'act', 'approve', 'admin', 'local', 'terminal'] as const
export type Scope = (typeof SCOPES)[number]
// What a minted token may hold.
export const MINTABLE: readonly Scope[] = ['read', 'act']
// /v1/health answers anyone, so a client can tell dominusd is up.
export type RouteScope = Scope | 'public'

export type Tokens = {
  // The scopes an Authorization header's token holds, or null for none.
  scopesOf: (header: string | undefined) => ReadonlySet<Scope> | null
  mint: (scopes: readonly Scope[], name: string) => string
}

const hash = (token: string): string => createHash('sha256').update(token).digest('hex')
const fresh = (): string => randomBytes(32).toString('base64url')

// Tokens are kept by their hash, so a lookup never compares the secret
// itself. `save` writes yours; tests hand it a stand-in.
export function tokens(save: (token: string) => void = token => writeAtomic(file('apiToken'), `${token}\n`, 0o600)): Tokens {
  const held = new Map<string, { scopes: ReadonlySet<Scope>; name: string }>()
  const own = fresh()
  held.set(hash(own), { scopes: new Set(SCOPES), name: 'you' })
  save(own)
  return {
    scopesOf: header => {
      const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '')
      return (m && held.get(hash(m[1]))?.scopes) || null
    },
    mint: (scopes, name) => {
      const token = fresh()
      held.set(hash(token), { scopes: new Set(scopes), name })
      return token
    },
  }
}

export const isScope = (s: string): s is Scope => (SCOPES as readonly string[]).includes(s)
