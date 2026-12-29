import type { Mark } from './icons.tsx'
import { STATE } from './states.ts'

type StageLook = readonly [glyph: Mark, color: string]
const STAGE: Record<string, StageLook> = {
  passed: [STATE.done.glyph, STATE.done.color],
  success: [STATE.done.glyph, STATE.done.color],
  failed: [STATE.failed.glyph, STATE.failed.color],
  running: [STATE.working.glyph, STATE.working.color],
  manual: ['⏸', 'var(--warn)'],
  waiting: [STATE.idle.glyph, STATE.idle.color],
  scheduled: ['↻', 'var(--warn)'],
  pending: [STATE.idle.glyph, STATE.idle.color],
  canceled: ['⊘', 'var(--muted)'],
  skipped: ['⊘', 'var(--muted)'],
}
export const stageOf = (state: string): StageLook => STAGE[state] ?? ['○', 'var(--sub)']
