export type Inline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'b'; c: Inline[] }
  | { t: 'i'; c: Inline[] }
  | { t: 'a'; href: string; c: Inline[] }
  | { t: 'img'; ref: string; alt: string }

export type Item = { depth: number; ordered: boolean; c: Inline[] }

export type Block =
  | { t: 'h'; level: number; c: Inline[] }
  | { t: 'p'; lines: Inline[][] }
  | { t: 'list'; items: Item[] }
  | { t: 'code'; lang: string; v: string }
  | { t: 'table'; head: Inline[][] | null; rows: Inline[][][] }
  | { t: 'quote'; v: string }

const FENCE = /^\s*(```|~~~)\s*(?:([\w+-]+)\s*)?$/
const HEADING = /^(#{1,6})\s+(?!\s)(.*)$/
const BULLET = /^(\s*)[-*+]\s+(?!\s)(.*)$/
const NUMBERED = /^(\s*)\d+[.)]\s+(?!\s)(.*)$/
const WRAPPED = /^\s{2,}\S/
const QUOTE = /^\s{0,3}>\s?(.*)$/
const TABLE_ROW = /^\s*\|(.*)\|\s*$/
const TABLE_RULE = /^\s*\|?(\s*:?-+:?\s*\|)+\s*(:?-+:?\s*)?\|?\s*$/
const LONGEST_RULE = 2000
const isRule = (line: string): boolean => line.length <= LONGEST_RULE && TABLE_RULE.test(line)
const ATOMS = /`([^`]+)`|\\([\\`*_{}[\]()#+\-.!|>~^])|!\[([^[\]]*)\]\(([^)\s]+)\)|(?<!!)\[([^[\]]+)\]\((https?:\/\/[^)\s]+)\)|\[Image #(\d+)\]/g
const EMPHASIS = /\*\*\*(?!\s)(.+?)(?<!\s)\*\*\*|\*\*(.+?)\*\*|__(.+?)__|(?<![\p{L}\p{N}_*])\*(?!\s)(.+?)(?<!\s)\*(?![\p{L}\p{N}_*])|(?<![\p{L}\p{N}_])_(?!\s)(.+?)(?<!\s)_(?![\p{L}\p{N}_])/gu

function emphasis(text: string): Inline[] {
  const out: Inline[] = []
  let at = 0
  for (const m of text.matchAll(EMPHASIS)) {
    if (m.index > at) out.push({ t: 'text', v: text.slice(at, m.index) })
    if (m[1] !== undefined) out.push({ t: 'b', c: [{ t: 'i', c: emphasis(m[1]) }] })
    else if (m[2] !== undefined || m[3] !== undefined) out.push({ t: 'b', c: emphasis(m[2] ?? m[3] ?? '') })
    else out.push({ t: 'i', c: emphasis(m[4] ?? m[5] ?? '') })
    at = m.index + m[0].length
  }
  if (at < text.length) out.push({ t: 'text', v: text.slice(at) })
  return out
}

const KEPT = /\uE000(\d+)\uE001/g
const OUR_MARKS = /[\uE000\uE001]/g

function restore(list: Inline[], kept: readonly string[]): Inline[] {
  return list.map(x => (x.t === 'text' ? { t: 'text', v: x.v.replace(KEPT, (_m, n: string) => kept[Number(n)]) } : x.t === 'b' || x.t === 'i' || x.t === 'a' ? { ...x, c: restore(x.c, kept) } : x))
}

const MOST_STYLED = 20_000

export function inline(said: string): Inline[] {
  const text = said.replace(OUR_MARKS, '')
  if (text.length > MOST_STYLED) return [{ t: 'text', v: text }]
  const out: Inline[] = []
  const kept: string[] = []
  let at = 0
  let plain = ''
  const flush = () => {
    if (plain) out.push(...restore(emphasis(plain), kept))
    plain = ''
  }
  for (const m of text.matchAll(ATOMS)) {
    plain += text.slice(at, m.index)
    at = m.index + m[0].length
    if (m[2] !== undefined) {
      kept.push(m[2])
      plain += `\uE000${kept.length - 1}\uE001`
      continue
    }
    flush()
    if (m[1] !== undefined) out.push({ t: 'code', v: m[1] })
    else if (m[4] !== undefined) out.push({ t: 'img', ref: m[4], alt: m[3] ?? '' })
    else if (m[6] !== undefined) out.push({ t: 'a', href: m[6], c: emphasis(m[5] ?? '') })
    else out.push({ t: 'img', ref: `#${m[7]}`, alt: `Image #${m[7]}` })
  }
  plain += text.slice(at)
  flush()
  return out
}

const cells = (row: string): Inline[][] =>
  (TABLE_ROW.exec(row)?.[1] ?? '')
    .split(/(?<!\\)\|/)
    .map(c => inline(c.trim()))

const depthOf = (indent: string): number => Math.floor(indent.replace(/\t/g, '  ').length / 2)

export function blocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const out: Block[] = []
  let para: Inline[][] | null = null
  let list: Item[] | null = null
  let item = ''
  let isWrapped = false
  const endItem = () => {
    const last = list?.at(-1)
    if (last && isWrapped) last.c = inline(item)
    isWrapped = false
  }
  const end = () => {
    endItem()
    if (para) out.push({ t: 'p', lines: para })
    if (list) out.push({ t: 'list', items: list })
    para = null
    list = null
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fence = FENCE.exec(line)
    if (fence) {
      end()
      const body: string[] = []
      for (i++; i < lines.length && !(FENCE.exec(lines[i])?.[1] === fence[1]); i++) body.push(lines[i])
      out.push({ t: 'code', lang: fence[2] ?? '', v: body.join('\n') })
      continue
    }
    if (TABLE_ROW.test(line)) {
      end()
      const isHead = i + 1 < lines.length && isRule(lines[i + 1])
      const head = isHead ? cells(line) : null
      const rows: Inline[][][] = isHead ? [] : [cells(line)]
      for (i += isHead ? 2 : 1; i < lines.length && TABLE_ROW.test(lines[i]); i++) rows.push(cells(lines[i]))
      i--
      out.push({ t: 'table', head, rows })
      continue
    }
    if (QUOTE.test(line)) {
      end()
      const body: string[] = []
      for (; i < lines.length && QUOTE.test(lines[i]); i++) body.push(QUOTE.exec(lines[i])?.[1] ?? '')
      i--
      out.push({ t: 'quote', v: body.join('\n') })
      continue
    }
    if (!line.trim()) {
      end()
      continue
    }
    const h = HEADING.exec(line)
    if (h) {
      end()
      out.push({ t: 'h', level: h[1].length, c: inline(h[2]) })
      continue
    }
    const b = BULLET.exec(line)
    const n = b ? null : NUMBERED.exec(line)
    const li = b ?? n
    if (li) {
      if (para) end()
      endItem()
      list ??= []
      item = li[2]
      list.push({ depth: depthOf(li[1]), ordered: !!n, c: inline(li[2]) })
      continue
    }
    if (list && WRAPPED.test(line)) {
      item += ` ${line.trim()}`
      isWrapped = true
      continue
    }
    if (list) end()
    para ??= []
    para.push(inline(line))
  }
  end()
  return out
}

export type Tree<T extends Item = Item> = { ordered: boolean; items: { item: T; sub: Tree<T>[] }[] }

export function listTree<T extends Item>(items: readonly T[]): Tree<T>[] {
  const top: Tree<T>[] = []
  const stack: { depth: number; tree: Tree<T> }[] = []
  for (const item of items) {
    while (stack.length && stack[stack.length - 1].depth > item.depth) stack.pop()
    let here = stack[stack.length - 1]
    if (!here || here.depth < item.depth) {
      const tree: Tree<T> = { ordered: item.ordered, items: [] }
      const parent = here?.tree.items.at(-1)
      if (parent) parent.sub.push(tree)
      else top.push(tree)
      here = { depth: item.depth, tree }
      stack.push(here)
    } else if (here.tree.ordered !== item.ordered) {
      stack.pop()
      const tree: Tree<T> = { ordered: item.ordered, items: [] }
      const parent = stack[stack.length - 1]?.tree.items.at(-1)
      if (parent) parent.sub.push(tree)
      else top.push(tree)
      here = { depth: item.depth, tree }
      stack.push(here)
    }
    here.tree.items.push({ item, sub: [] })
  }
  return top
}
