// Every key, by section: what the help view (Alt+H) and dominusd's keymap
// show. Each section's words and keys are in core/text.json under
// help.sections, by id; here are the ids and their order. Change a key
// there and in the Keys table in docs/ghostty.md together.

import { text } from '../core/text.ts'
import type { KeybindRow, KeyValues } from '../settings/keybinds.ts'

// rare: easy to forget.
export type HelpKey = { key: string; what: string; rare: boolean }
export type KeySection = { id: string; name: string; where: string; keys: HelpKey[] }

type SectionWords = { name?: string; where?: string; keys?: [key: string, what: string, rare?: boolean][] }

export const SECTION_IDS = ['any', 'tabs', 'dv', 'todo', 'hub', 'new', 'approvals', 'monitors', 'tickets', 'set'] as const

const WORDS = text<Record<string, SectionWords | undefined>>('help.sections')

export function keySections(): KeySection[] {
  return SECTION_IDS.map(id => {
    const w: SectionWords = WORDS[id] ?? {}
    return { id, name: w.name ?? id, where: w.where ?? '', keys: (w.keys ?? []).map(([key, what, rare = false]) => ({ key, what, rare })) }
  })
}

// The keys as Settings has bound them: text.json keeps the defaults, which
// the tests and docs see. A key unbound in Settings is left out.
export function rebound<S extends Pick<KeySection, 'keys'>>(sections: readonly S[], values: KeyValues, rows: readonly Pick<KeybindRow, 'key' | 'default'>[]): S[] {
  const moved = new Map(rows.filter(r => values[r.key] !== r.default).map((r): [from: string, to: string | undefined] => [r.default, values[r.key]]))
  if (!moved.size) return [...sections]
  // Every moved key in one pass, so a key just put in isn't replaced again
  // (Diagrams to alt+x, then Settings to alt+d: "esc or alt+s" is alt+d).
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const any = new RegExp(`(^|\\s)(${[...moved.keys()].map(esc).join('|')})(?=\\s|$)`, 'g')
  return sections.map(s => ({
    ...s,
    keys: s.keys.flatMap(k => {
      if (moved.has(k.key)) {
        const to = moved.get(k.key)
        return to ? [{ ...k, key: to }] : []
      }
      const key = k.key.replace(any, (_m, pre: string, from: string) => `${pre}${moved.get(from) || ''}`)
      return [{ ...k, key: key.trim() }]
    }),
  }))
}
