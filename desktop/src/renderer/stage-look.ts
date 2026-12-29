import type { Mark } from './marks.ts'
import { type Look, STATE, Tone, colorOf } from './states.ts'

type StageLook = readonly [glyph: Mark, color: string]
const of = ({ glyph, tone }: Look): StageLook => [glyph, colorOf(tone)]
const STAGE: Record<string, StageLook> = {
  passed: of(STATE.done),
  success: of(STATE.done),
  failed: of(STATE.failed),
  running: of(STATE.working),
  manual: ['⏸', colorOf(Tone.Warn)],
  waiting: of(STATE.idle),
  scheduled: ['↻', colorOf(Tone.Warn)],
  pending: of(STATE.idle),
  canceled: ['⊘', 'var(--muted)'],
  skipped: ['⊘', 'var(--muted)'],
}
export const stageOf = (state: string): StageLook => STAGE[state] ?? of(STATE.idle)
