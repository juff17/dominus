import { text } from 'node:stream/consumers'
import { isLogsRole, isLogsTool } from '../../agents/shared-settings.ts'
import { isRecord, str } from '../../core/json.ts'
import { errorMessage, logger } from '../../core/log.ts'

const log = logger('logs_gate')

const REFUSED = 'This session only reads logs and code. It can use its Dominus tools, Read, Grep and Glob, and a watcher its own waiting command.\n'
const NOT_CHECKED = 'Dominus could not check this tool, so it was refused.\n'

export function refusalOf(role: string | undefined, command: string, said: string): string | null {
  try {
    const input: unknown = JSON.parse(said)
    const tool = isRecord(input) ? str(input.tool_name) : ''
    if (isLogsRole(role) && isRecord(input) && isLogsTool(role, command, tool, input.tool_input)) return null
    log.info('tool refused', { role, tool })
    return REFUSED
  } catch (err) {
    log.error('tool not checked', { err: errorMessage(err) })
    return NOT_CHECKED
  }
}

if (import.meta.main) {
  const [role, command = ''] = process.argv.slice(2)
  const why = refusalOf(role, command, await text(process.stdin))
  if (why) {
    process.stderr.write(why)
    process.exit(2)
  }
}
