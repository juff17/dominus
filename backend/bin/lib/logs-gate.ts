import { text } from 'node:stream/consumers'
import { isLogsRole, isLogsTool } from '../../agents/shared-settings.ts'
import { isRecord, str } from '../../core/json.ts'
import { errorMessage, logger } from '../../core/log.ts'

const log = logger('logs_gate')

try {
  const [role, command = ''] = process.argv.slice(2)
  const input: unknown = JSON.parse(await text(process.stdin))
  const tool = isRecord(input) ? str(input.tool_name) : ''
  if (!isLogsRole(role) || !isRecord(input) || !isLogsTool(role, command, tool, input.tool_input)) {
    log.info('tool refused', { role, tool })
    process.stderr.write('This session only reads logs and code. It can use its Dominus tools, Read, Grep and Glob, and a watcher its own waiting command.\n')
    process.exit(2)
  }
} catch (err) {
  log.error('tool not checked', { err: errorMessage(err) })
  process.stderr.write('Dominus could not check this tool, so it was refused.\n')
  process.exit(2)
}
