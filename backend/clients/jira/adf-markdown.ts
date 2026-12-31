import { list, text as str } from '../../core/coerce.ts'
import { rec } from '../../core/json.ts'

type Node = Record<string, unknown>

const MARKUP = /[\\`*_[\]]/g
const LINE_START = /^(\s*)(#{1,6}(?=\s)|[-+>|](?=\s|$)|\||~~~)/
const NUMBERED = /^(\s*\d+)([.)])(?=\s)/
const TYPED_BOX = /^\\\[( |x|X)\\\](?=\s)/

const escaped = (text: string): string => text.replace(MARKUP, c => `\\${c}`)

const lineEscaped = (line: string): string => line.replace(LINE_START, (_m, pad: string, mark: string) => `${pad}\\${mark}`).replace(NUMBERED, '$1\\$2')

const around = (text: string, mark: string): string => {
  const inner = text.trim()
  if (!inner) return text
  const at = text.indexOf(inner)
  return `${text.slice(0, at)}${mark}${inner}${mark}${text.slice(at + inner.length)}`
}

const isWeb = (url: string): boolean => /^https?:\/\/[^)\s]+$/i.test(url)

const linked = (label: string, url: string): string => (isWeb(url) ? `[${label}](${url})` : label)

function marked(n: Node): string {
  const raw = str(n.text)
  const marks = list(n.marks).map(rec)
  const has = (type: string) => marks.some(m => str(m.type) === type)
  let out = has('code') && raw.trim() && !raw.includes('`') ? `\`${raw}\`` : escaped(raw)
  if (has('em')) out = around(out, '*')
  if (has('strong')) out = around(out, '**')
  const href = str(rec(marks.find(m => str(m.type) === 'link')?.attrs).href)
  return href ? linked(out, href) : out
}

function inlineOf(n: Node): string {
  const attrs = rec(n.attrs)
  switch (str(n.type)) {
    case 'text':
      return marked(n)
    case 'hardBreak':
      return '\n'
    case 'mention':
    case 'status':
      return escaped(str(attrs.text))
    case 'emoji':
      return escaped(str(attrs.text) || str(attrs.shortName))
    case 'date': {
      const at = new Date(Number(str(attrs.timestamp) || Number.NaN))
      return Number.isNaN(at.getTime()) ? '' : at.toISOString().slice(0, 10)
    }
    case 'inlineCard':
      return linked(escaped(str(attrs.url)), str(attrs.url))
    default:
      return inlines(n.content)
  }
}

const inlines = (content: unknown): string =>
  list(content)
    .map(c => inlineOf(rec(c)))
    .join('')

const lines = (content: unknown): string => inlines(content).split('\n').map(lineEscaped).join('\n')

const indented = (text: string, by: string): string =>
  text
    .split('\n')
    .map(l => (l ? by + l : l))
    .join('\n')

const LISTS = new Set(['bulletList', 'orderedList', 'taskList', 'decisionList'])

function itemOf(n: Node): string {
  const parts = list(n.content).map(rec)
  if (!parts.some(p => ['paragraph', 'codeBlock', 'blockquote', 'heading'].includes(str(p.type)) || LISTS.has(str(p.type)))) return inlines(n.content).replace(/\n/g, ' ')
  return parts
    .map(p => (LISTS.has(str(p.type)) ? listOf(p) : str(p.type) === 'paragraph' ? inlines(p.content).replace(/\n/g, ' ') : blockOf(p)))
    .filter(Boolean)
    .join('\n')
}

function listOf(n: Node): string {
  const isOrdered = str(n.type) === 'orderedList'
  const first = Number(str(rec(n.attrs).order) || 1) || 1
  return list(n.content)
    .map(rec)
    .map((item, i) => {
      if (LISTS.has(str(item.type))) return indented(listOf(item), '  ')
      const isTask = str(item.type) === 'taskItem'
      const box = isTask ? `[${str(rec(item.attrs).state) === 'DONE' ? 'x' : ' '}] ` : ''
      const [head = '', ...rest] = itemOf(item).split('\n')
      const top = `${isOrdered ? `${first + i}.` : '-'} ${box}${head.replace(TYPED_BOX, '[$1]')}`
      return rest.length ? `${top}\n${indented(rest.join('\n'), '  ')}` : top
    })
    .join('\n')
}

function tableOf(n: Node): string {
  const rows = list(n.content).map(r => list(rec(r).content).map(rec))
  const row = (cells: string[]) => `| ${cells.join(' | ')} |`
  const textOf = (cell: Node) =>
    list(cell.content)
      .map(c => blockOf(rec(c)))
      .join(' ')
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean)
      .join(' ')
      .replace(/(?<!\\)\|/g, '\\|')
  const out = rows.map(cells => row(cells.map(textOf)))
  const isHead = !!rows[0]?.length && rows[0].every(c => str(c.type) === 'tableHeader')
  if (isHead) out.splice(1, 0, row((rows[0] ?? []).map(() => '---')))
  return out.join('\n')
}

function blockOf(n: Node): string {
  const attrs = rec(n.attrs)
  const type = str(n.type)
  if (LISTS.has(type)) return listOf(n)
  switch (type) {
    case 'paragraph':
      return lines(n.content)
    case 'heading':
      return `${'#'.repeat(Math.min(6, Math.max(1, Number(str(attrs.level)) || 1)))} ${inlines(n.content).replace(/\n/g, ' ')}`
    case 'codeBlock': {
      const body = list(n.content)
        .map(c => str(rec(c).text))
        .join('')
      const fence = body.split('\n').some(l => l.trimStart().startsWith('```')) ? '~~~' : '```'
      return `${fence}${str(attrs.language).replace(/[^\w+-]/g, '')}\n${body}\n${fence}`
    }
    case 'blockquote':
    case 'panel':
      return indented(blocksOf(n.content), '> ').replace(/^$/gm, '>')
    case 'expand':
    case 'nestedExpand':
      return [str(attrs.title) && `**${escaped(str(attrs.title))}**`, blocksOf(n.content)].filter(Boolean).join('\n\n')
    case 'table':
      return tableOf(n)
    case 'rule':
      return ''
    case 'blockCard':
    case 'embedCard':
      return linked(escaped(str(attrs.url)), str(attrs.url))
    case 'media':
      return `*${escaped(str(attrs.alt) || 'Attachment')}, shown in Jira*`
    case 'text':
      return inlineOf(n)
    default:
      return blocksOf(n.content)
  }
}

const blocksOf = (content: unknown): string =>
  list(content)
    .map(c => blockOf(rec(c)))
    .filter(Boolean)
    .join('\n\n')

export const adfMarkdown = (doc: unknown): string => (typeof doc === 'string' ? doc.trim() : blocksOf(rec(doc).content).trim())
