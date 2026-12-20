const STAGE: Record<string, readonly [glyph: string, color: string, wash: string]> = {
  passed: ['✓', 'var(--ok)', 'var(--ok-fill)'],
  success: ['✓', 'var(--ok)', 'var(--ok-fill)'],
  failed: ['✗', 'var(--danger)', 'var(--danger-fill)'],
  running: ['◐', 'var(--info)', 'var(--info-fill)'],
  manual: ['⏸', 'var(--warn)', 'var(--warn-fill)'],
  waiting: ['○', 'var(--sub)', 'var(--hairline)'],
  scheduled: ['↻', 'var(--warn)', 'var(--warn-fill)'],
  pending: ['○', 'var(--sub)', 'var(--hairline)'],
  canceled: ['⊘', 'var(--muted)', 'var(--hairline)'],
  skipped: ['⊘', 'var(--muted)', 'var(--hairline)'],
}
export const stageOf = (state: string): readonly [string, string, string] => STAGE[state] ?? ['·', 'var(--sub)', 'var(--hairline)']
