// Verdigris (theme/verdigris.json), for what the backend draws itself: the
// glyph and colour on a Claude tab in Ghostty's tab bar, and the install
// walkthrough's terminal colours.

import theme from '../../theme/verdigris.json' with { type: 'json' }

type Name = keyof typeof theme.palette
const hex = (name: string): string => theme.palette[name as Name]

export const P = theme.palette
// The theme colour: focus, selection, keys.
export const ACCENT = hex(theme.roles.accent)

// A terminal colour from its hex, #rrggbb.
export const fg = (color: string): string => `\x1b[38;2;${[1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)).join(';')}m`
export const BOLD = '\x1b[1m'

// A state's glyph and colour, the same on a tab and in the desktop app.
export type Look = { glyph: string; color: string }
const look = (s: { glyph: string; color: string }): Look => ({ glyph: s.glyph, color: hex(s.color) })
export const STATE = {
  needs: look(theme.states.needs),
  working: look(theme.states.working),
  done: look(theme.states.done),
  idle: look(theme.states.idle),
}
// An agent whose monitor watches, and nothing needs you.
export const WATCHING = look(theme.states.watching)
