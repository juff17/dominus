// The Claude Code settings every agent Dominus starts with claude --bg runs
// with, whatever the user's own ~/.claude/settings.json holds: --settings
// beats the user's files. claude-settings.json is the maintainer's own
// settings less what only works on their machine (secrets, env, paths into
// their home, the jstack marketplace and its status line). It sits in
// backend/, which a sandboxed agent can't write (sandbox.ts LIVE), and goes
// as JSON on the command line like the sandbox's rules.
//
// --model, --permission-mode and --effort, when picked in Dominus, still
// beat the file's model, defaultMode and effortLevel: claude's flags win
// over every settings source. A plugin the file enables that the user
// hasn't installed is skipped, not an error.

import { dirname } from 'node:path'
import { CONF } from '../core/paths.ts'
import sharedFile from './claude-settings.json' with { type: 'json' }
import { withReadOnly } from './read-only.ts'
import { sandboxRules } from './sandbox.ts'

type Permissions = { defaultMode?: string; allow?: string[]; ask?: string[]; deny?: string[] }
export type ClaudeSettings = Record<string, unknown> & { env?: Record<string, string>; permissions?: Permissions }

// The file's dominus marketplace has no path: it's the user's own checkout,
// the one this code runs from.
export function sharedSettings(checkout = dirname(CONF)): ClaudeSettings {
  const s = structuredClone(sharedFile)
  return { ...s, extraKnownMarketplaces: { ...s.extraKnownMarketplaces, dominus: { source: { source: 'directory', path: checkout } } } }
}

// An allow rule for a tool that writes files lets it write outside the
// folder the agent starts in without asking, where the sandbox's write
// denies (which only fence Bash) don't reach. A sandboxed agent doesn't get
// those from the shared file.
const WRITES = /^(Edit|Write|MultiEdit|NotebookEdit)(\(|$)/

const union = (...lists: (string[] | undefined)[]): string[] => [...new Set(lists.flatMap(l => l ?? []))]

// The shared settings with the sandbox's on top. Every key the sandbox sets
// is its own, unchanged; permission lists are joined, so its allow, ask and
// deny rules all hold, and a deny or ask the shared file adds only tightens
// them. The merge never loosens the sandbox.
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

// What an agent's --settings holds: the shared settings, merged with the
// sandbox's rules when it's sandboxed, and a read-only agent's on top
// (read-only.ts), which always runs sandboxed: `readOnly` is what it may not
// write. One value, as claude reads only one --settings.
export function agentSettings(sandbox: boolean, localSockets: boolean, readOnly?: readonly string[]): string {
  const shared = sharedSettings()
  if (readOnly) return JSON.stringify(withReadOnly(withSandbox(shared, sandboxRules(localSockets)), readOnly))
  return JSON.stringify(sandbox ? withSandbox(shared, sandboxRules(localSockets)) : shared)
}
