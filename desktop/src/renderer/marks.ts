const MARKS = ['▲', '✻', '✓', '○', '◌', '◉', '✗', '⊘', '■', '●', '⏸', '▶', '↑', '↓', '↻', '↩', '⇢', '✎', '✕', '⚠'] as const
export type Mark = (typeof MARKS)[number]

const known: ReadonlySet<string> = new Set(MARKS)
export const isMark = (s: string): s is Mark => known.has(s)

const AT_MARK = new RegExp(`([${MARKS.join('')}])\\uFE0E? ?`, 'u')
export const splitMarks = (text: string): string[] => text.split(AT_MARK).filter(s => s !== '')
