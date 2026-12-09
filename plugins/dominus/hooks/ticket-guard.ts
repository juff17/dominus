import { readFileSync, writeSync } from 'node:fs'
import { main } from '../lib/ts/ticket-guard.ts'

const reason = main(() => readFileSync(0, 'utf8'))
if (reason) {
  const out = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
  writeSync(1, `${JSON.stringify(out)}\n`)
}
