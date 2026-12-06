// PreToolUse hook (Bash and the file tools): denies a command that reaches
// dominusd's API socket or tokens, the Settings file or the hub's Jira
// token. The rules are lib/ts/approval-guard.ts's.
//
// hooks.json runs it through ghostty/bin/dominus-hook, the Node that runs
// TypeScript. stdout is the decision for Claude Code, so nothing else is
// written there. Any error of its own denies: a hook that fails lets the
// command run.

import { readFileSync, writeSync } from 'node:fs'

const deny = (reason: string): void => {
  const out = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
  writeSync(1, `${JSON.stringify(out)}\n`)
}

// Loaded here rather than imported, so a copy of the plugin missing its lib/
// still decides, and refuses everything saying why, rather than fail and let
// every command through.
let guard: typeof import('../lib/ts/approval-guard.ts') | undefined
try {
  guard = await import('../lib/ts/approval-guard.ts')
} catch (e) {
  const why = e instanceof Error ? e.message : String(e)
  deny(`The dominus plugin's files are incomplete (${why}): ask the user to reinstall it. Until then every command is refused.`)
}

if (guard) {
  try {
    const reason = guard.decide(readFileSync(0, 'utf8'))
    if (reason) deny(reason)
  } catch (e) {
    guard.LOG.error('guard failed', { err: e })
    deny(guard.CANT_READ_REASON)
  }
}
