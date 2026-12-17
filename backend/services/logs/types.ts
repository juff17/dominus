import type { LogLine } from '../../core/logline.ts'

export type Tone = 'ok' | 'warn' | 'bad' | 'off'

export type Choice = { id: string; path: string; name: string; sub: string; meta: string; tone: Tone; isOpenable: boolean; isReadable: boolean }
export type Choices = { path: string; level: string; choices: Choice[]; problem: string | null; note: string }

export type Rollout = { state: 'running' | 'stalled'; version: string; updated: number; ready: number; want: number; startedAt: number | null; progressAt: number }

export type Unit = {
  pod: string
  short: string
  containers: number
  ready: boolean
  isStarted: boolean
  group: string
  groupName: string
  tone: Tone
  say: string
  restarts: number
  ageS: number
  hash: string
}

export type Status = {
  place: string
  kind: string
  say: string
  tone: Tone
  total: number
  ready: number
  version: string
  rollout: Rollout | null
  following: { n: number; of: number } | null
  notReady: { pod: string; short: string; say: string }[]
  restarted: { pod: string; short: string; at: number } | null
  code: string | null
  checkedAt: number
}

export type UnitGroup = { id: string; name: string; tone: Tone; count: number; pods: { pod: string; short: string; say: string; age: string }[] }
export type ClusterEvent = { at: number; about: string; text: string; tone: Tone }

export type Origin = { key: string; place: string; pod: string; short: string; container: string }

export type Sink = {
  line: (from: Origin, stamp: string, text: string) => void
  event: (from: Omit<Origin, 'key'>, text: string, at: number, isBad: boolean) => void
  status: (s: Status) => void
  problem: (why: string | null) => void
}

export type { LogLine }
