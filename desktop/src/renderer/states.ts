import type { State } from './api.ts'
import { countOf } from './fold.ts'
import type { Mark } from './marks.ts'

export const Tone = { Accent: 'accent', Danger: 'danger', Warn: 'warn', Caution: 'caution', Ok: 'ok', Info: 'info', Watch: 'watch', Note: 'note', Link: 'link', Merged: 'merged', Quiet: 'quiet' } as const
export type Tone = (typeof Tone)[keyof typeof Tone]

export type Look = { glyph: Mark; tone: Tone; name: string }

export const colorOf = (tone: Tone): string => (tone === Tone.Quiet ? 'var(--sub)' : `var(--${tone})`)

export const lookOf = (glyph: Mark, tone: Tone, name: string): Look => ({ glyph, tone, name })

type Extra = 'watching' | 'failed' | 'stopped' | 'ended' | 'stale'
export const STATE: Record<State | Extra, Look> = {
  needs: lookOf('▲', Tone.Warn, 'Needs you'),
  working: lookOf('✻', Tone.Info, 'Working'),
  done: lookOf('✓', Tone.Ok, 'Done'),
  idle: lookOf('○', Tone.Quiet, 'Idle'),
  watching: lookOf('◉', Tone.Watch, 'Watching'),
  failed: lookOf('✗', Tone.Danger, 'Failed'),
  stopped: lookOf('■', Tone.Quiet, 'Stopped'),
  ended: lookOf('■', Tone.Quiet, 'Ended'),
  stale: lookOf('◌', Tone.Quiet, 'Stale'),
}
export const MONITORS: Look = { ...STATE.watching, name: 'Monitors' }

export const counted = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
export const needsYou = (n: number): string => `${countOf(n)} ${n === 1 ? 'needs' : 'need'} you`
