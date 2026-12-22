import { readFileSync } from 'node:fs'
import { text } from 'node:stream/consumers'
import { hooked, isHooked } from '../../agents/coders/hooked.ts'
import { recordSession, recordWorld } from '../../agents/coders/record.ts'
import { rec } from '../../core/json.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { SESSIONS } from '../../core/paths.ts'

const log = logger('session_hook')

function rulesOutput(event: Record<string, unknown>): Record<string, unknown> {
  if (event.hookEventName !== 'SessionStart') return {}
  const file = process.env.DOMINUS_RULES_FILE
  if (!file) return {}
  try {
    const additionalContext = readFileSync(file, 'utf8')
    return additionalContext ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } } : {}
  } catch (err) {
    log.warn('rules file unreadable', { path: file, err: errorMessage(err) })
    return {}
  }
}

if (import.meta.main) {
  const id = process.argv[2]
  let out: Record<string, unknown> = {}
  try {
    const event = rec(JSON.parse(await text(process.stdin)))
    if (isHooked(id)) {
      recordSession(hooked(id), event, process.ppid, process.env.TMUX_PANE ?? '', recordWorld(SESSIONS, log))
      out = rulesOutput(event)
    } else log.error('unknown coding agent', { id: id ?? '' })
  } catch (err) {
    log.error('session not recorded', { id: id ?? '', err: errorMessage(err) })
  }
  process.stdout.write(`${JSON.stringify(out)}\n`)
}
