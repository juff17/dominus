// The help view's sections: services/keymap.ts's, with the colours each
// is drawn in.

import type { KeybindRow, KeyValues } from '../../settings/keybinds.ts'
import { type KeySection, keySections, rebound } from '../../services/keymap.ts'
import { P } from '../../tui/palette.ts'

export type { HelpKey } from '../../services/keymap.ts'
export type HelpSection = KeySection & { color: string }

// rare keys are drawn in peach.
const COLORS: Record<string, string> = {
  any: P.blue,
  tabs: P.green,
  viewer: P.rose,
  diff: P.yellow,
  dv: P.sky,
  todo: P.mauve,
  hub: P.peach,
  new: P.pink,
  approvals: P.peach,
  monitors: P.rose,
  tickets: P.blue,
  set: P.rose,
}

export const SECTIONS: HelpSection[] = keySections().map(s => ({ ...s, color: COLORS[s.id] }))

// Applied as the view starts.
export function rebind(values: KeyValues, rows: readonly Pick<KeybindRow, 'key' | 'default'>[]): void {
  const now = rebound(SECTIONS, values, rows)
  SECTIONS.forEach((s, i) => {
    s.keys = now[i].keys
  })
}

// Keyed by the tmux window Alt+H was pressed in.
const PLACES: Record<string, string> = { hub: 'hub', diagrams: 'dv' }
export const startAt = (place: string | undefined): number => Math.max(0, SECTIONS.findIndex(s => s.id === (PLACES[place ?? ''] ?? 'any')))

export function filter(query: string, sections: HelpSection[] = SECTIONS): HelpSection[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return sections
  return sections
    .map(s => ({
      ...s,
      keys: s.keys.filter(k => {
        const text = `${k.key} ${k.what} ${s.name}`.toLowerCase()
        return words.every(w => text.includes(w))
      }),
    }))
    .filter(s => s.keys.length)
}
