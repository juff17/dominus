import { readFileSync, writeSync } from 'node:fs'

const deny = (reason: string): void => {
  const out = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
  writeSync(1, `${JSON.stringify(out)}\n`)
}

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
