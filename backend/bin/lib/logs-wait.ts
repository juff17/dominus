import { setTimeout as sleep } from 'node:timers/promises'
import { type ApiEvent, events } from '../../core/api.ts'
import { file } from '../../core/contract.ts'
import { logger } from '../../core/log.ts'
import { StartedBy, ensureApi } from '../../core/start.ts'
import { authHeader } from '../../core/token.ts'
import { callerPid } from '../../mcp/caller.ts'
import { cut, fenced, lineText, unfenced, when } from '../../services/logs/say.ts'
import type { Report } from '../../services/logs/reports.ts'
import { type WakeEvent, WakeEventKind } from '../../services/logs/wake.ts'

const log = logger('logs_wait')
const LINE_MOST = 600
const REFUSED_MOST = 6

type OpenReport = Pick<Report, 'id' | 'at' | 'kind' | 'title'>

export function wakeText(list: readonly WakeEvent[], open: readonly OpenReport[] = [], now = Date.now()): string {
  const say = (e: WakeEvent): string => {
    const at = e.place ? `${e.place} ` : ''
    if (e.kind === WakeEventKind.Line && e.line) return `[match] ${at}${lineText(e.line, LINE_MOST, now)}${e.count > 1 ? ` (${e.count} like it since you were last told)` : ''}`
    if (e.kind === WakeEventKind.Repeat) return `[repeat] ${at}${e.count} more like: ${cut(unfenced(e.text), 200)}`
    if (e.kind === WakeEventKind.Pods) return `[pods] ${when(e.at, now)} ${at}${unfenced(e.text)}`
    if (e.kind === WakeEventKind.Digest) return `[digest] ${at}${unfenced(e.text)}`
    return `[${e.kind}] ${unfenced(e.text)}`
  }
  const reports = open.length ? `\nYour open reports: ${open.map(r => `${r.id} (${r.kind}, ${when(r.at, now)}) ${unfenced(r.title)}`).join('; ')}. If this has the same cause as one, update_report it, and only with something new. If not, it is its own report.` : ''
  return `${fenced(list.map(say).join('\n'))}${reports}\nCheck what matters, report or don't, then start the waiting command again.`
}

const ENDED = 'This watch was stopped in Dominus. Do not start the waiting command again. End your turn.'

const REPLACED = 'Another waiting command for this watch is running, so this one ended. Leave the other one running and end your turn.'

export function waitFor(id: string, print: (text: string) => void, o: { socketPath?: string; headers?: () => Record<string, string> } = {}): Promise<number> {
  const headers = o.headers ?? (() => ({ ...authHeader(file('mcpToken')), 'dominus-caller': String(callerPid()) }))
  let refused = 0
  return new Promise(resolve => {
    const done = (text: string) => {
      stop()
      print(text)
      resolve(0)
    }
    const hear = (e: ApiEvent) => {
      if (e.type === 'wake') {
        const { events: list, open } = e.data as { events: WakeEvent[]; open?: OpenReport[] }
        log.info('log watcher woken', { id, n: list.length })
        done(wakeText(list, open))
        return
      }
      if (e.type === 'ended') {
        const { why } = e.data as { why: string }
        log.info('log watcher wait ended', { id, reason: why })
        done(why === 'replaced' ? REPLACED : ENDED)
        return
      }
      if (e.type !== 'connection') return
      const { isUp, status = 0 } = e.data as { isUp: boolean; status?: number }
      if (isUp) refused = 0
      else if (status === 410 || status === 404) {
        log.info('log watcher wait refused', { id, status })
        done(ENDED)
      } else if (status === 403 && ++refused >= REFUSED_MOST) {
        log.error('log watcher not known', { id, status })
        done('Dominus doesn’t know this session as the watcher, so nothing is being watched. End your turn.')
      }
    }
    const stop = events(hear, o.socketPath ?? file('api'), { path: `/v1/watchers/${encodeURIComponent(id)}/feed`, headers, ensure: at => ensureApi(StartedBy.Agent, { socketPath: at }) })
  })
}

if (import.meta.main) {
  const id = process.argv[2] ?? ''
  if (!/^w[a-z0-9]{4,12}$/.test(id)) {
    process.stderr.write('usage: dominus-watch-logs hub <watcher id>\n')
    process.exit(2)
  }
  process.on('SIGTERM', () => process.exit(143))
  const code = await waitFor(id, text => void process.stdout.write(`${text}\n`))
  await sleep(50)
  process.exit(code)
}
