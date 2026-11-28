// The fills and colours every part of the popup draws with, and the pieces
// its tabs share: group headings, rules and lit search hits.

import { t } from '../../core/text.ts'
import { BOLD, P, type Span, bg, fg, render, spanWidth } from '../../tui/term.ts'

export const BASE = bg(P.base)
export const SEL = bg(P.surface0)
export const BOX = bg(P.mantle)
export const DIM = fg(P.overlay1)
export const SUB = fg(P.sub)
export const blank = (w: number, fill = BASE): string => render([], w, fill)

// The line under a filtered list saying how many it hides.
export const hiddenLine = (n: number, w: number): string => render([['   '], [t('monitors.filter.hidden', { n }), DIM]], w, BASE)

const RULE = fg(P.surface1)

// The title over a group of rows, and the rule under a column header: a rule
// to the list's edge so neither reads as another row. Running and Pipelines
// share it so their groups look the same.
export function heading(head: readonly Span[], w: number): string {
  const lead: Span[] = [['  '], ...head, [' ']]
  return render([...lead, ['─'.repeat(Math.max(0, w - 1 - spanWidth(lead))), RULE]], w, BASE)
}

export const rule = (w: number): string => render([['  '], ['─'.repeat(Math.max(0, w - 3)), RULE]], w, BASE)

const LIT = BOLD + fg(P.yellow)

// `hits` are code point indexes (rows.ts hitsIn).
export function lit(text: string, hits: readonly number[], style: string): Span[] {
  if (!hits.length) return [[text, style]]
  const on = new Set(hits)
  const out: Span[] = []
  let run = ''
  let runLit = false
  let i = 0
  for (const ch of text) {
    const l = on.has(i++)
    if (run && l !== runLit) {
      out.push([run, runLit ? LIT : style])
      run = ''
    }
    run += ch
    runLit = l
  }
  if (run) out.push([run, runLit ? LIT : style])
  return out
}
