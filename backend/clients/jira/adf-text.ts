import { list, text as str } from '../../core/coerce.ts'
import { rec } from '../../core/json.ts'

const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'tableRow', 'rule'])

export function adfText(node: unknown): string {
  if (typeof node === 'string') return node.trim()
  const out: string[] = []
  const walk = (n: unknown): void => {
    const r = rec(n)
    const type = str(r.type)
    if (type === 'text') out.push(str(r.text))
    else if (type === 'hardBreak') out.push('\n')
    else if (type === 'mention' || type === 'emoji') out.push(str(rec(r.attrs).text))
    else if (type === 'inlineCard' || type === 'blockCard') out.push(str(rec(r.attrs).url))
    for (const c of list(r.content)) walk(c)
    if (BLOCKS.has(type)) out.push('\n')
  }
  walk(node)
  return out.join('').replace(/\n{3,}/g, '\n\n').trim()
}
