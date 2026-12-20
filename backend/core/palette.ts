import theme from '../../theme/verdigris.json' with { type: 'json' }

type Name = keyof typeof theme.palette
const hex = (name: string): string => theme.palette[name as Name]

export const P = theme.palette
export const PODS: readonly string[] = theme.pods
export const ACCENT = hex(theme.roles.accent)

export const fg = (color: string): string => `\x1b[38;2;${[1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)).join(';')}m`
export const BOLD = '\x1b[1m'

export type Look = { glyph: string; color: string }
const look = (s: { glyph: string; color: string }): Look => ({ glyph: s.glyph, color: hex(s.color) })
export const STATE = {
  needs: look(theme.states.needs),
  working: look(theme.states.working),
  done: look(theme.states.done),
  idle: look(theme.states.idle),
}
export const WATCHING = look(theme.states.watching)
