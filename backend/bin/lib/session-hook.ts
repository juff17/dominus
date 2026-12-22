import { text } from 'node:stream/consumers'
import { hooked, isHooked } from '../../agents/coders/hooked.ts'
import { recordSession, recordWorld } from '../../agents/coders/record.ts'
import { rec } from '../../core/json.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { SESSIONS } from '../../core/paths.ts'

const log = logger('session_hook')

if (import.meta.main) {
  const id = process.argv[2]
  try {
    const event = rec(JSON.parse(await text(process.stdin)))
    if (isHooked(id)) recordSession(hooked(id), event, process.ppid, process.env.TMUX_PANE ?? '', recordWorld(SESSIONS, log))
    else log.error('unknown coding agent', { id: id ?? '' })
  } catch (err) {
    log.error('session not recorded', { id: id ?? '', err: errorMessage(err) })
  }
  process.stdout.write('{}\n')
}
