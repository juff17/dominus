import theme from '../../theme/app.json' with { type: 'json' }

type Role = keyof typeof theme.roles
type Name = keyof typeof theme.palette
const hex = (role: Role): string => theme.palette[theme.roles[role] as Name]

export const P = theme.palette
export const ACCENT = hex('accent')

export const fg = (color: string): string => `\x1b[38;2;${[1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)).join(';')}m`
export const BOLD = '\x1b[1m'

export type Look = { glyph: string; color: string }
const look = (s: { glyph: string; color: string }): Look => ({ glyph: s.glyph, color: hex(s.color as Role) })
export const STATE = {
  needs: look(theme.workspaceStates.needs),
  working: look(theme.workspaceStates.working),
  done: look(theme.workspaceStates.done),
  idle: look(theme.workspaceStates.idle),
}
export const WATCHING = look(theme.workspaceStates.watching)
