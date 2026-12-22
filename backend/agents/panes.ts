import { logger, warnOnce } from '../core/log.ts'
import { STATE, WATCHING } from '../core/palette.ts'
import { AgentState } from './classify.ts'
import { parentPid, readStat } from '../core/procfs.ts'
import type { Session } from './sessions.ts'

const log = logger('watch')

export const PANE_FORMAT =
  '#{pane_id}\t#{session_name}\t#{window_id}\t#{window_index}\t#{window_active}\t#{session_attached}\t#{@agent} #{@agent_fg}\t#{pane_pid}\t#{start_time}'
const isWorkspace = (name: string): boolean => /^ghostty-\d+$/.test(name)

export type Pane = {
  pane: string
  session: string
  win: number
  window: string
  tab: number
  pid: number
  looked: boolean
}

export type PaneList = { panes: Map<string, Pane>; marks: Map<string, string>; server: string }

export function parsePanes(text: string | null): PaneList {
  const panes = new Map<string, Pane>()
  const marks = new Map<string, string>()
  let server = ''
  for (const line of (text ?? '').split('\n')) {
    const [pane, session, window, index, active, attached, mark, pid, started] = line.split('\t')
    if (!pane) continue
    server ||= started?.trim() ?? ''
    if (mark?.trim()) marks.set(window, mark)
    const seen = panes.get(pane)
    const win = Number(session.match(/^ghostty-(\d+)$/)?.[1] ?? seen?.win ?? 0)
    const looked = active === '1' && Number(attached) > 0
    if (!seen || (isWorkspace(session) && !isWorkspace(seen.session)))
      panes.set(pane, {
        pane,
        session,
        win,
        window,
        tab: Number(index),
        pid: Number(pid),
        looked: looked || Boolean(seen?.looked),
      })
    else if (looked) seen.looked = true
  }
  return { panes, marks, server }
}

const RANK: Record<AgentState, number> = { needs: 0, working: 1, done: 2, idle: 3 }

export type MarkedAgent = { state: AgentState; monitor?: boolean; pane?: Pick<Pane, 'window'> | null }

export function tabMarkArgs(agents: readonly MarkedAgent[], marked: Map<string, string> = new Map()): string[][] {
  const want = new Map<string, { rank: number; value: string }>()
  for (const a of agents) {
    if (!a.pane) continue
    const look = a.monitor && a.state !== AgentState.Needs ? WATCHING : STATE[a.state]
    const prev = want.get(a.pane.window)
    if (!prev || RANK[a.state] < prev.rank) want.set(a.pane.window, { rank: RANK[a.state], value: `${look.glyph} ${look.color}` })
  }
  const commands: string[][] = []
  for (const [win, { value }] of want) {
    if (marked.get(win) === value) continue
    const [glyph, color] = value.split(' ')
    commands.push(['set', '-w', '-t', win, '@agent', glyph, ';', 'set', '-w', '-t', win, '@agent_fg', color])
  }
  for (const win of marked.keys()) {
    if (!want.has(win)) commands.push(['set', '-wu', '-t', win, '@agent', ';', 'set', '-wu', '-t', win, '@agent_fg'])
  }
  return commands
}

export function paneOf(s: Pick<Session, 'tmux' | 'pid'>, panes: Map<string, Pane>, parent = (pid: number) => parentPid(readStat(pid))): Pane | null {
  const m = String(s.tmux ?? '').match(/^(?:[^:]+:@\d+\.)?(%\d+)$/)
  const p = m && panes.get(m[1])
  if (!m || !p) return null
  let pid = s.pid
  for (let i = 0; i < 16 && pid > 1; i++) {
    if (pid === p.pid) return p
    try {
      pid = parent(pid)
    } catch (err) {
      warnOnce(log, 'parent process unreadable', err, { pid })
      return null
    }
  }
  return null
}
