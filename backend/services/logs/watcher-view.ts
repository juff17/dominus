import type { Agent } from '../../agents/classify.ts'
import { parsePlace, sayPath } from './place.ts'
import type { Report } from './reports.ts'
import type { Watcher } from './watchers.ts'

export type Mood = 'needs' | 'know' | 'busy' | 'calm' | 'off' | 'failed'
export type Seen = { agent: Agent | undefined; open: readonly Report[]; problems: readonly { place: string; problem: string }[]; isWaited: boolean; isHeld: boolean; isStarting: boolean }

const SAY: Record<Mood, string> = { needs: 'Needs you', know: 'Worth a look', busy: 'Looking into something', calm: 'All quiet', off: 'Stopped', failed: 'Failed' }

export function moodOf(x: Watcher, s: Seen): Mood {
  if (x.state === 'failed') return 'failed'
  if (x.state === 'stopped') return 'off'
  if (s.open.some(r => r.kind === 'needs_you')) return 'needs'
  if (s.agent?.state === 'needs' || s.problems.length) return 'needs'
  if (x.doing || s.agent?.state === 'working' || !x.jobId || !s.isWaited || !x.reads.length) return 'busy'
  if (s.open.some(r => r.kind === 'worth_knowing' && !r.isSeen)) return 'know'
  return 'calm'
}

export function sayOf(x: Watcher, s: Seen, mood: Mood): string {
  if (x.state !== 'running') return x.why || SAY[mood]
  const [problem] = s.problems
  if (mood === 'needs' && !s.open.some(r => r.kind === 'needs_you')) return s.agent?.state === 'needs' ? 'Its session is waiting for you' : problem ? `Can’t read ${sayPath(parsePlace(problem.place).path)}` : SAY.needs
  if (mood !== 'busy') return SAY[mood]
  if (x.doing) return x.doing
  if (s.isStarting) return 'Starting'
  if (s.isHeld) return 'Waiting for you to trust its folder, on the Board'
  if (!x.reads.length && s.agent?.state !== 'working') return 'Nothing to read yet'
  return s.agent?.state === 'working' ? SAY.busy : 'Not watching yet'
}
