import { own } from '../../../backend/core/own.ts'
import { fenceOf, isFenceEnd } from './markdown.ts'

const CODE_SPAN = /`[^`\n]+`/g
const KEPT = /\uE002(\d+)\uE003/g
const OUR_MARKS = /[\uE002\uE003]/g
const OPEN_COMMENT = /^ {0,3}<!--/m
const TAGS = 'a|abbr|b|blockquote|br|center|code|dd|del|details|div|dl|dt|em|font|h[1-6]|hr|i|img|ins|kbd|li|ol|p|picture|pre|q|s|samp|source|span|strike|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|tr|tt|u|ul|var|video'
const BLOCKS = 'blockquote|br|center|dd|details|div|dl|dt|hr|li|ol|p|picture|tbody|td|tfoot|th|thead|tr|ul|video'
const tag = (names: string) => new RegExp(`</?(?:${names})(?=[\\s/>])[^<>]*>`, 'gi')
const ANY_TAG = tag(TAGS)
const BLOCK_TAG = tag(BLOCKS)
const BREAK_TAG = tag('center|dd|details|div|dl|dt|hr|ol|p|picture|ul|video')
const BOLD_TAG = tag('b|strong')
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rarr: '→', larr: '←', check: '✓', times: '×' }

const attr = (open: string, name: string): string => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(open)?.slice(1).find(v => v !== undefined) ?? ''

const linked = (label: string, href: string): string => `[${label}](${href.replace(/[()\s]/g, encodeURIComponent)})`
const IS_WEB = /^https?:\/\//i

const oneLine = (html: string): string => html.replace(BLOCK_TAG, ' ').replace(/\s+/g, ' ').trim()

function decode(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== '#') return own(ENTITIES, e.toLowerCase()) ?? m
    const n = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n).replace(OUR_MARKS, '') : m
  })
}

function table(html: string): string {
  const rows = [...html.matchAll(/<tr(?=[\s>])[^<>]*>([\s\S]*?)(?=<tr(?=[\s>])|<\/tr>|<\/t(?:head|body|foot)>|$)/gi)].map(r => ({
    isHead: /<th(?=[\s>])/i.test(r[1]),
    cells: [...r[1].matchAll(/<t([hd])(?=[\s>])[^<>]*>([\s\S]*?)(?=<t[hd](?=[\s>])|$)/gi)].map(c => oneLine(c[2].replace(/<\/t[hd]>/gi, '')).replace(/\|/g, '\\|')),
  }))
  if (!rows.length) return '\n\n'
  const width = Math.max(...rows.map(r => r.cells.length))
  const line = (cells: string[]) => `| ${[...cells, ...Array(width - cells.length).fill('')].join(' | ')} |`
  const out = rows.map(r => line(r.cells))
  if (rows[0].isHead) out.splice(1, 0, line(Array(width).fill('---')))
  return `\n\n${out.join('\n')}\n\n`
}

function withoutComments(text: string): string {
  let out = ''
  let at = 0
  for (let start = text.indexOf('<!--'); start >= 0; start = text.indexOf('<!--', at)) {
    const end = text.indexOf('-->', start + 4)
    if (end < 0) break
    out += text.slice(at, start)
    at = end + 3
  }
  out += text.slice(at)
  const open = out.search(OPEN_COMMENT)
  return open < 0 ? out : out.slice(0, open)
}

function pairs(text: string, names: string, write: (inner: string, open: string, name: string) => string): string {
  const last = [...text.matchAll(new RegExp(`</(?:${names})>`, 'gi'))].at(-1)
  if (!last) return text
  const end = last.index + last[0].length
  const closed = text.slice(0, end).replace(new RegExp(`<(${names})(?=[\\s>])([^<>]*)>([\\s\\S]*?)</\\1>`, 'gi'), (_m, name: string, open: string, inner: string) => write(inner, open, name))
  return closed + text.slice(end)
}

function prose(text: string, kept: string[]): string {
  const keep = (s: string) => `\uE002${kept.push(s) - 1}\uE003`
  let s = withoutComments(text.replace(CODE_SPAN, keep))
  s = pairs(s, 'pre', inner => `\n\n${keep(`\`\`\`\n${decode(inner.replace(/<\/?code(?=[\s>])[^<>]*>/gi, '')).replace(/^\n|\n$/g, '')}\n\`\`\``)}\n\n`)
  s = pairs(s, 'code', inner => keep(`\`${decode(oneLine(inner))}\``))
  s = s.replace(/<video(?=[\s/>])([^<>]*)>/gi, (_m, open: string) => {
    const src = decode(attr(open, 'src'))
    return IS_WEB.test(src) ? linked('Video', src) : 'Video'
  })
  s = pairs(s, 'table', inner => table(inner))
  s = pairs(s, 'h[1-6]', (inner, _open, name) => `\n\n${'#'.repeat(Number(name[1]))} ${oneLine(inner)}\n\n`)
  s = pairs(s, 'summary', inner => `\n\n**${oneLine(inner.replace(BOLD_TAG, ''))}**\n\n`)
  s = pairs(s, 'a', (inner, open) => {
    const href = decode(attr(open, 'href'))
    const label = oneLine(inner)
    return IS_WEB.test(href) && label ? linked(label, href) : label
  })
  s = s.replace(/<img(?=[\s/>])([^<>]*)>/gi, (_m, open: string) => attr(open, 'alt') || 'Image')
  s = pairs(s, 'b|strong', inner => (inner.trim() ? `**${inner.trim()}**` : ''))
  s = pairs(s, 'i|em', inner => (inner.trim() ? `*${inner.trim()}*` : ''))
  s = pairs(s, 'blockquote', inner => `\n\n${inner.trim().split('\n').map(l => `> ${l.trim()}`).join('\n')}\n\n`)
  s = s.replace(/<\/li>\s*/gi, '').replace(/<li(?=[\s>])[^<>]*>/gi, '\n- ')
  s = s
    .split('\n')
    .map(l => l.replace(/<br\s*\/?>/gi, /^\s*\|/.test(l) ? ' ' : '\n'))
    .join('\n')
  return decode(s.replace(BREAK_TAG, '\n\n').replace(ANY_TAG, ''))
    .replace(/^[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
}

export function forgeMarkdown(text: string): string {
  const lines = text.replace(OUR_MARKS, '').replace(/\r\n?/g, '\n').split('\n')
  const kept: string[] = []
  const out: string[] = []
  let chunk: string[] = []
  const flush = () => {
    const text = prose(chunk.join('\n'), kept)
    if (text.trim()) out.push(text.replace(/^\n+/, '').replace(/\n+$/, ''))
    chunk = []
  }
  for (let i = 0; i < lines.length; i++) {
    const fence = fenceOf(lines[i])
    if (!fence) {
      chunk.push(lines[i])
      continue
    }
    flush()
    const code = [lines[i]]
    for (i++; i < lines.length; i++) {
      code.push(lines[i])
      if (isFenceEnd(lines[i], fence)) break
    }
    out.push(code.join('\n'))
  }
  flush()
  const restore = (t: string): string => t.replace(KEPT, (_m, n: string) => restore(kept[Number(n)]))
  return restore(out.join('\n\n')).trim()
}
