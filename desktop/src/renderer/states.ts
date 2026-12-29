import type { State } from './api.ts'
import type { Mark } from './icons.tsx'

export const Tone = { Accent: 'accent', Danger: 'danger', Warn: 'warn', Caution: 'caution', Ok: 'ok', Info: 'info', Watch: 'watch', Note: 'note', Merged: 'merged', Quiet: 'quiet' } as const
export type Tone = (typeof Tone)[keyof typeof Tone]

export type Look = { glyph: Mark; tone: Tone; color: string; wash: string; name: string }

export const colorOf = (tone: Tone): string => (tone === Tone.Quiet ? 'var(--sub)' : `var(--${tone})`)
const washOf = (tone: Tone): string => (tone === Tone.Quiet ? 'var(--raised)' : `var(--${tone}-fill)`)

export const lookOf = (glyph: Mark, tone: Tone, name: string): Look => ({ glyph, tone, color: colorOf(tone), wash: washOf(tone), name })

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

export const counted = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
export const needsYou = (n: number): string => `${n} ${n === 1 ? 'needs' : 'need'} you`
