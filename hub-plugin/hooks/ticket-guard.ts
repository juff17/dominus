// PreToolUse hook (the tracker's transition, edit and comment tools, and
// executeWrite or executeDestructive running one): holds a session the hub
// started for a ticket to its skill's tracker rules. The rules are
// lib/ts/ticket-guard.ts's.
//
// hooks.json runs it through backend/bin/dominus-hook. stdout is the
// decision for Claude Code, so nothing else is written there.

import { readFileSync, writeSync } from 'node:fs'
import { main } from '../lib/ts/ticket-guard.ts'

const reason = main(() => readFileSync(0, 'utf8'))
if (reason) {
  const out = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
  writeSync(1, `${JSON.stringify(out)}\n`)
}
