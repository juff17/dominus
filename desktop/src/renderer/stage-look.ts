const STAGE: Record<string, readonly [glyph: string, color: string, wash: string]> = {
  passed: ['✓', 'var(--ok)', 'rgba(166, 227, 95, 0.12)'],
  success: ['✓', 'var(--ok)', 'rgba(166, 227, 95, 0.12)'],
  failed: ['✗', 'var(--danger)', 'rgba(242, 100, 126, 0.14)'],
  running: ['◐', 'var(--info)', 'rgba(134, 175, 226, 0.14)'],
  manual: ['⏸', 'var(--warn)', 'rgba(255, 160, 77, 0.16)'],
  waiting: ['○', 'var(--sub)', '#1d2120'],
  scheduled: ['↻', 'var(--warn)', 'rgba(255, 160, 77, 0.16)'],
  pending: ['○', 'var(--sub)', '#1d2120'],
  canceled: ['⊘', 'var(--muted)', '#1d2120'],
  skipped: ['⊘', 'var(--muted)', '#1d2120'],
}
export const stageOf = (state: string): readonly [string, string, string] => STAGE[state] ?? ['·', 'var(--sub)', '#1d2120']
