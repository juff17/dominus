import { statSync } from 'node:fs'
import { num, readJsonFile, rec, records, str } from '../../core/json.ts'
import { logger, onceLogger } from '../../core/log.ts'
import { parsePrUrl } from '../../core/pr-url.ts'
import { isAfter } from '../../core/steady.ts'
import { type MonitorEvent, type Transcript, type TranscriptMonitor, eventTag } from '../transcript.ts'
import { type State, prBase, settings } from './shared.ts'

const log = onceLogger(logger('watch'))
const COMMAND = /dominus-watch-pr\s+['"]?(https?:\/\/[^\s'"]+)/

export function keepQuiet(state: State, line: string, at: number): void {
  state.quiet = [...records(state.quiet), { at, line }].slice(-settings()['hub.maxEvents'])
}

function stateOf(command: string, session: string): string {
  const pr = parsePrUrl(COMMAND.exec(command)?.[1] ?? '')
  return pr ? `${prBase({ host: pr.host, project: pr.repo }, pr.number)}.${session}.json` : ''
}

type Kept = { session: string; stamp: string; events: MonitorEvent[] }
export type QuietReader = { withQuiet: (t: Transcript, session: string, now?: number) => Transcript; keep: (live: ReadonlySet<string>) => void }

export function quietReader(): QuietReader {
  const kept = new Map<string, Kept>()

  function eventsIn(path: string, session: string): MonitorEvent[] {
    const st = statSync(path, { throwIfNoEntry: false })
    const stamp = st ? `${st.ino}:${st.mtimeMs}:${st.size}` : ''
    const had = kept.get(path)
    if (had?.stamp === stamp) return had.events
    const lines = st ? records(rec(readJsonFile(path, log, 'quiet events unreadable')).quiet) : []
    const events = lines.map(e => ({ at: num(e.at), line: str(e.line), tag: eventTag(str(e.line)) }))
    kept.set(path, { session, stamp, events })
    return events
  }

  function withQuiet(t: Transcript, session: string, now = Date.now()): Transcript {
    const byState = Map.groupBy(Object.values(t.monitors), m => stateOf(m.command, session))
    byState.delete('')
    const fuller: Record<string, TranscriptMonitor> = {}
    for (const [path, runs] of byState) {
      const newest = runs.toSorted((a, b) => Number(isAfter(b.at, a.at, now)) - Number(isAfter(a.at, b.at, now)))
      for (const [run, events] of Map.groupBy(eventsIn(path, session), e => newest.find(m => !isAfter(m.at, e.at, now)))) {
        if (run) fuller[run.task] = { ...run, events: [...run.events, ...events].sort((a, b) => a.at - b.at) }
      }
    }
    return Object.keys(fuller).length ? { ...t, monitors: { ...t.monitors, ...fuller } } : t
  }

  return {
    withQuiet,
    keep: live => {
      for (const [path, k] of kept) if (!live.has(k.session)) kept.delete(path)
    },
  }
}
