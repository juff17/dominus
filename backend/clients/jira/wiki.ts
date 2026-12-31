import { trimEnds } from '../../core/trim.ts'
import { lastPart } from '../../core/pictures.ts'
import { lines } from '../../core/plain.ts'

const S = '[\\t\\n\\v\\f\\r \\x1c-\\x1f\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]'
const W = '\\p{L}\\p{N}_'
const D = '\\p{Nd}'
const re = (source: string, flags = ''): RegExp => new RegExp(source, `u${flags}`)
const FENCE = re(`^${S}*(\`\`\`|~~~)${S}*(?:([${W}+-]+)${S}*)?$`)
const HEADING = re(`^(#{1,6})${S}+(?!${S})(.*)$`)
const BULLET = re(`^(${S}*)[-*+]${S}+(?!${S})(.*)$`)
const NUMBERED = re(`^(${S}*)${D}+[.)]${S}+(?!${S})(.*)$`)
const IMAGE = re(`!\\[([^[\\]]*)\\]\\(([^)${S.slice(1, -1)}]+)\\)`, 'g')
const LINK = re(`(?<!!)\\[([^[\\]]+)\\]\\((https?://[^)${S.slice(1, -1)}]+)\\)`, 'g')
const CODE = re('`([^`]+)`', 'g')
const WIKI_SPECIAL = re('([{}\\[\\]|])', 'g')
const MD_ESCAPE = re('\\\\([\\\\`*_{}\\[\\]()#+\\-.!|>~^])', 'g')
const WIKI_ESCAPED = new Set('{}[]|*_!#-+')
const TABLE_ROW = re(`^${S}*\\|(.*)\\|${S}*$`)
const TABLE_RULE = re(`^${S}*\\|?(${S}*:?-+:?${S}*\\|)+${S}*(:?-+:?${S}*)?\\|?${S}*$`)
const MOST_STYLED = 20_000
const LONGEST_RULE = 2000
const isRule = (line: string): boolean => line.length <= LONGEST_RULE && TABLE_RULE.test(line)
const CELL_SPLIT = re('(?<!\\\\)\\|')
const KEPT = re('\\x01([0-9]+)\\x01', 'g')
const BOLD_ITALIC = re(`\\*\\*\\*(?!${S})(.+?)(?<!${S})\\*\\*\\*`, 'g')
const BOLD = re('\\*\\*(.+?)\\*\\*|__(.+?)__', 'g')
const ITALIC = re(`(?<![${W}*\\x00])\\*(?!${S})(.+?)(?<!${S})\\*(?![${W}*])`, 'g')
const SPACE = re(`^${S}$`)
const LEADING_SPACE = re(`^${S}+`)
const OUR_MARKS = re('[\\x00\\x01]', 'g')
const wikiEscape = (text: string): string => text.replace(WIKI_SPECIAL, '\\$1')

function strip(text: string): string {
  let end = text.length
  while (end > 0 && SPACE.test(text[end - 1])) end--
  return text.slice(0, end).replace(LEADING_SPACE, '')
}

function expandedLength(s: string): number {
  let col = 0
  for (const ch of s) {
    if (ch === '\t') col += 2 - (col % 2)
    else if (ch === '\n' || ch === '\r') col = 0
    else col += 1
  }
  return col
}

function plain(text: string): string {
  let t = wikiEscape(text)
  t = t.replace(BOLD_ITALIC, '\x00_$1_\x00')
  t = t.replace(BOLD, (_m, a: string | undefined, b: string | undefined) => `\x00${a || b}\x00`)
  t = t.replace(ITALIC, '_$1_')
  return t.replaceAll('\x00', '*')
}

type Shown = (ref: string, caption: string) => string

function inline(text: string, shown: Shown): string {
  if (text.length > MOST_STYLED) return wikiEscape(text)
  const kept: string[] = []
  const unkeep = (s: string): string => s.replace(KEPT, (_m, n: string) => kept[Number(n)])
  const keep = (made: string): string => {
    kept.push(unkeep(made))
    return `\x01${kept.length - 1}\x01`
  }
  let t = text.replace(CODE, (_m, code: string) => keep(`{{${code}}}`))
  t = t.replace(MD_ESCAPE, (_m, ch: string) => keep(WIKI_ESCAPED.has(ch) ? `\\${ch}` : ch))
  t = t.replace(IMAGE, (_m, caption: string, ref: string) => keep(shown(ref, unkeep(caption))))
  t = t.replace(LINK, (_m, label: string, href: string) => keep(`[${wikiEscape(label)}|${href}]`))
  return unkeep(plain(t))
}

const cells = (row: string): string[] => (TABLE_ROW.exec(row)?.[1] ?? '').split(CELL_SPLIT).map(strip)
const firstRow = (lines: readonly string[], i: number): boolean => TABLE_ROW.test(lines[i]) && !(i && TABLE_ROW.test(lines[i - 1]))
const cell = (text: string): string => text || ' '

export function wiki(markdown: string, attachedIn: ReadonlyMap<string, string> | Record<string, string>): string {
  const attached = attachedIn instanceof Map ? attachedIn : new Map(Object.entries(attachedIn))
  const used: string[] = []
  const shown: Shown = (ref, caption) => {
    const name = attached.get(ref) || attached.get(lastPart(ref))
    if (!name) return wikiEscape(`![${caption}](${ref})`)
    used.push(name)
    return `!${name}|thumbnail!${caption ? ` _${wikiEscape(caption)}_` : ''}`
  }
  const rows = lines(markdown.replace(OUR_MARKS, ''))
  const out: string[] = []
  let fence: string | null = null
  for (const [at, line] of rows.entries()) {
    const m = FENCE.exec(line)
    if (fence !== null) {
      if (m && m[1] === fence) {
        out.push('{code}')
        fence = null
      } else out.push(line)
      continue
    }
    if (m) {
      fence = m[1]
      out.push(m[2] ? `{code:${m[2]}}` : '{code}')
      continue
    }
    if (isRule(line) && at && firstRow(rows, at - 1)) continue
    if (TABLE_ROW.test(line)) {
      const row = cells(line).map(c => cell(inline(c, shown)))
      const header = firstRow(rows, at) && at + 1 < rows.length && isRule(rows[at + 1])
      out.push(header ? `||${row.join('||')}||` : `|${row.join('|')}|`)
      continue
    }
    const h = HEADING.exec(line)
    const b = h ? null : BULLET.exec(line)
    const n = h || b ? null : NUMBERED.exec(line)
    if (h) out.push(`h${h[1].length}. ${inline(h[2], shown)}`)
    else if (b) out.push(`${'*'.repeat(Math.floor(expandedLength(b[1]) / 2) + 1)} ${inline(b[2], shown)}`)
    else if (n) out.push(`${'#'.repeat(Math.floor(expandedLength(n[1]) / 2) + 1)} ${inline(n[2], shown)}`)
    else out.push(inline(line, shown))
  }
  if (fence !== null) out.push('{code}')
  const rest = [...new Set(attached.values())].filter(name => !used.includes(name))
  if (rest.length) out.push('', ...rest.map(name => `!${name}|thumbnail!`))
  return trimEnds(out.join('\n'), '\n')
}
