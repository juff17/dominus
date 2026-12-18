import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { CONF, currentLink, installRoot } from '../core/paths.ts'
import sharedFile from './claude-settings.json' with { type: 'json' }
import { withReadOnly, withoutWrites } from './read-only.ts'
import { sandboxRules } from './sandbox.ts'

type Permissions = { defaultMode?: string; allow?: string[]; ask?: string[]; deny?: string[] }
export type ClaudeSettings = Record<string, unknown> & { env?: Record<string, string>; permissions?: Permissions }

function marketplaceDir(): string {
  const link = currentLink(installRoot())
  return existsSync(link) ? link : dirname(CONF)
}

export function sharedSettings(marketplace = marketplaceDir()): ClaudeSettings {
  const s = structuredClone(sharedFile)
  return { ...s, extraKnownMarketplaces: { ...s.extraKnownMarketplaces, dominus: { source: { source: 'directory', path: marketplace } } } }
}

const WRITES = /^(Edit|Write|MultiEdit|NotebookEdit)(\(|$)/

const union = (...lists: (string[] | undefined)[]): string[] => [...new Set(lists.flatMap(l => l ?? []))]

export function withSandbox(shared: ClaudeSettings, rules: ClaudeSettings): ClaudeSettings {
  const a = shared.permissions ?? {}
  const b = rules.permissions ?? {}
  const permissions: Permissions = {
    ...a,
    ...b,
    allow: union((a.allow ?? []).filter(r => !WRITES.test(r)), b.allow),
    ask: union(a.ask, b.ask),
    deny: union(a.deny, b.deny),
  }
  return { ...shared, ...rules, env: { ...shared.env, ...rules.env }, permissions }
}

export function agentSettings(sandbox: boolean, localSockets: boolean, readOnly?: readonly string[], cwd?: string, env?: Record<string, string>): string {
  const shared = sharedSettings()
  const s = readOnly ? withReadOnly(withSandbox(shared, sandboxRules(localSockets, cwd)), readOnly) : sandbox ? withSandbox(shared, sandboxRules(localSockets, cwd)) : shared
  return JSON.stringify(env ? { ...s, env: { ...s.env, ...env } } : s)
}

export function writerSettings(env?: Record<string, string>): string {
  const s = withoutWrites(sharedSettings())
  return JSON.stringify(env ? { ...s, env: { ...s.env, ...env } } : s)
}
