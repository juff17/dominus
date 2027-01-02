import { type Agent, AgentState } from '../../agents/classify.ts'
import { parsePlace, sayPath } from '../../core/log-place.ts'
import type { Report } from './reports.ts'
import { type Watcher, WatcherState } from './saved-watcher.ts'
import { ReportKind } from './words.ts'

export const Mood = { Needs: 'needs', Know: 'know', Busy: 'busy', Calm: 'calm', Off: 'off', Failed: 'failed' } as const
export type Mood = (typeof Mood)[keyof typeof Mood]
export type Seen = { agent: Agent | undefined; open: readonly Report[]; problems: readonly { place: string; problem: string }[]; isWaited: boolean; isHeld: boolean; isStarting: boolean }

const SAY: Record<Mood, string> = { needs: 'Needs you', know: 'Worth a look', busy: 'Looking into something', calm: 'All quiet', off: 'Stopped', failed: 'Failed' }

export function moodOf(x: Watcher, s: Seen): Mood {
  if (x.state === WatcherState.Failed) return Mood.Failed
  if (x.state === WatcherState.Stopped) return Mood.Off
  if (s.open.some(r => r.kind === ReportKind.NeedsYou)) return Mood.Needs
  if (s.isHeld || s.agent?.state === AgentState.Needs || s.problems.length) return Mood.Needs
  if (x.doing || s.agent?.state === AgentState.Working || !x.jobId || !s.isWaited || !x.reads.length) return Mood.Busy
  if (s.open.some(r => r.kind === ReportKind.WorthKnowing && !r.isSeen)) return Mood.Know
  return Mood.Calm
}

export function sayOf(x: Watcher, s: Seen, mood: Mood): string {
  if (x.state !== WatcherState.Running) return x.why || SAY[mood]
  const [problem] = s.problems
  if (s.isHeld) return 'Waiting for you to trust its folder, on the Board'
  if (mood === Mood.Needs && !s.open.some(r => r.kind === ReportKind.NeedsYou)) return s.agent?.state === AgentState.Needs ? 'Its session is waiting for you' : problem ? `Can’t read ${sayPath(parsePlace(problem.place).path)}` : SAY.needs
  if (mood !== Mood.Busy) return SAY[mood]
  if (x.doing) return x.doing
  if (s.isStarting) return 'Starting'
  if (!x.reads.length && s.agent?.state !== AgentState.Working) return 'Nothing to read yet'
  return s.agent?.state === AgentState.Working ? SAY.busy : 'Not watching yet'
}
