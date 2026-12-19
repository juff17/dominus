const STAGE: Record<string, readonly [glyph: string, color: string, wash: string]> = {
  passed: ['✓', 'var(--green)', 'rgba(166, 227, 95, 0.12)'],
  success: ['✓', 'var(--green)', 'rgba(166, 227, 95, 0.12)'],
  failed: ['✗', 'var(--red)', 'rgba(242, 100, 126, 0.14)'],
  running: ['◐', 'var(--blue)', 'rgba(134, 175, 226, 0.14)'],
  manual: ['⏸', 'var(--peach)', 'rgba(255, 160, 77, 0.16)'],
  waiting: ['○', 'var(--subtext0)', '#1d2120'],
  scheduled: ['↻', 'var(--peach)', 'rgba(255, 160, 77, 0.16)'],
  pending: ['○', 'var(--subtext0)', '#1d2120'],
  canceled: ['⊘', 'var(--overlay1)', '#1d2120'],
  skipped: ['⊘', 'var(--overlay1)', '#1d2120'],
}
export const stageOf = (state: string): readonly [string, string, string] => STAGE[state] ?? ['·', 'var(--subtext0)', '#1d2120']
