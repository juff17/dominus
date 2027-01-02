export type Inline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'b'; c: Inline[] }
  | { t: 'i'; c: Inline[] }
  | { t: 's'; c: Inline[] }
  | { t: 'a'; href: string; c: Inline[] }
  | { t: 'img'; ref: string; alt: string }

export type Item = { depth: number; ordered: boolean; c: Inline[]; n?: number }

export type Block =
  | { t: 'h'; level: number; c: Inline[] }
  | { t: 'p'; lines: Inline[][] }
  | { t: 'list'; items: Item[] }
  | { t: 'code'; lang: string; v: string }
  | { t: 'table'; head: Inline[][] | null; rows: Inline[][][] }
  | { t: 'quote'; v: string }
  | { t: 'hr' }

const FENCE = /^\s*(`{3,}|~{3,})\s*(?:([\w{][^\s`]*)(?:\s[^`]*)?)?$/
const HR = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/
const HEADING = /^(#{1,6})\s+(?!\s)(.*)$/
const BULLET = /^(\s*)[-*+]\s+(?!\s)(.*)$/
const NUMBERED = /^(\s*)(\d{1,9})[.)]\s+(?!\s)(.*)$/
const WRAPPED = /^\s{2,}\S/
const QUOTE = /^\s{0,3}>\s?(.*)$/
const TABLE_ROW = /^\s*\|(.*)\|\s*$/
const TABLE_RULE = /^\s*\|?(\s*:?-+:?\s*\|)+\s*(:?-+:?\s*)?\|?\s*$/
const LONGEST_RULE = 2000
const isRule = (line: string): boolean => line.length <= LONGEST_RULE && TABLE_RULE.test(line)
const ATOMS =
  /`(?<code>[^`]+)`|\\(?<escaped>[\\`*_{}[\]()#+\-.!|>~^])|\[!\[(?<badge>[^[\]]*)\]\([^)\s]+\)\]\((?<badgeUrl>https?:\/\/[^)\s]+)\)|!\[(?<alt>[^[\]]*)\]\((?<ref>[^)\s]+)(?:\s+"[^"]*")?\)|(?<!!)\[(?<label>[^[\]]+)\]\((?<url>https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)|\[Image #(?<image>\d+)\]|<(?<angled>https?:\/\/[^\s<>]+)>|(?<![\p{L}\p{N}_])(?<bare>https?:\/\/(?:[^\s<>()`|]|\([^\s<>()`|]*\))*(?:[^\s<>()`|.,:;!?'"*_~\]]|\([^\s<>()`|]*\)))/gu
const EMPHASIS = /\*\*\*(?!\s)(.{1,2000}?)(?<!\s)\*\*\*|\*\*(?!\s)(.{1,2000}?)(?<!\s)\*\*|(?<![\p{L}\p{N}_])__(?!\s)(.{1,2000}?)(?<!\s)__(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_*])\*(?![\s*])(.{1,2000}?)(?<!\s)\*(?![\p{L}\p{N}_*])|(?<![\p{L}\p{N}_])_(?!\s)(.{1,2000}?)(?<!\s)_(?![\p{L}\p{N}_])|~~(?!\s)(.{1,2000}?)(?<!\s)~~/gu

function emphasis(text: string): Inline[] {
  const out: Inline[] = []
  let at = 0
  for (const m of text.matchAll(EMPHASIS)) {
    if (m.index > at) out.push({ t: 'text', v: text.slice(at, m.index) })
    if (m[1] !== undefined) out.push({ t: 'b', c: [{ t: 'i', c: emphasis(m[1]) }] })
    else if (m[2] !== undefined || m[3] !== undefined) out.push({ t: 'b', c: emphasis(m[2] ?? m[3] ?? '') })
    else if (m[6] !== undefined) out.push({ t: 's', c: emphasis(m[6]) })
    else out.push({ t: 'i', c: emphasis(m[4] ?? m[5] ?? '') })
    at = m.index + m[0].length
  }
  if (at < text.length) out.push({ t: 'text', v: text.slice(at) })
  return out
}

const KEPT = /\uE000(\d+)\uE001/g
const OUR_MARKS = /[\uE000\uE001]/g

function restore(list: readonly Inline[], kept: readonly Inline[]): Inline[] {
  const out: Inline[] = []
  const add = (x: Inline) => {
    const last = out.at(-1)
    if (x.t !== 'text') out.push(x)
    else if (last?.t === 'text') last.v += x.v
    else if (x.v) out.push({ ...x })
  }
  for (const x of list) {
    if (x.t === 'text') for (const [i, part] of x.v.split(KEPT).entries()) add(i % 2 ? kept[Number(part)] : { t: 'text', v: part })
    else add('c' in x ? { ...x, c: restore(x.c, kept) } : x)
  }
  return out
}

const MOST_STYLED = 20_000

type Atom = Partial<Record<'code' | 'escaped' | 'badge' | 'badgeUrl' | 'alt' | 'ref' | 'label' | 'url' | 'image' | 'angled' | 'bare', string>>

function atomOf(g: Atom, whole: string, isInLink: boolean): Inline {
  if (g.code !== undefined) return { t: 'code', v: g.code }
  if (g.escaped !== undefined) return { t: 'text', v: g.escaped }
  if (g.ref !== undefined) return { t: 'img', ref: g.ref, alt: g.alt ?? '' }
  if (g.image !== undefined) return { t: 'img', ref: `#${g.image}`, alt: `Image #${g.image}` }
  const href = g.url ?? g.badgeUrl ?? g.angled ?? g.bare
  if (isInLink || href === undefined) return { t: 'text', v: whole }
  return { t: 'a', href, c: g.label !== undefined ? styled(g.label, true) : [{ t: 'text', v: g.badge || href }] }
}

function styled(text: string, isInLink: boolean): Inline[] {
  const kept: Inline[] = []
  const plain = text.replace(ATOMS, (whole: string, ...rest: unknown[]) => `\uE000${kept.push(atomOf(rest.at(-1) as Atom, whole, isInLink)) - 1}\uE001`)
  return restore(emphasis(plain), kept)
}

export function inline(said: string): Inline[] {
  const text = said.replace(OUR_MARKS, '')
  return text.length > MOST_STYLED ? [{ t: 'text', v: text }] : styled(text, false)
}

const textOf = (list: readonly Inline[]): string => list.map(x => (x.t === 'text' || x.t === 'code' ? x.v : x.t === 'img' ? x.alt : textOf(x.c))).join('')

export const plainText = (said: string): string => textOf(inline(said))

const cells = (row: string): Inline[][] =>
  (TABLE_ROW.exec(row)?.[1] ?? '')
    .split(/(?<!\\)\|/)
    .map(c => inline(c.trim()))

const depthOf = (indent: string): number => Math.floor(indent.replace(/\t/g, '  ').length / 2)

export type Fence = { mark: string; lang: string }
export function fenceOf(line: string): Fence | null {
  const m = FENCE.exec(line)
  return m && { mark: m[1], lang: m[2] ?? '' }
}
export function isFenceEnd(line: string, open: Fence): boolean {
  const end = fenceOf(line)
  return end !== null && !end.lang && end.mark.startsWith(open.mark)
}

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
    const fence = fenceOf(line)
    if (fence) {
      end()
      const body: string[] = []
      for (i++; i < lines.length && !isFenceEnd(lines[i], fence); i++) body.push(lines[i])
      out.push({ t: 'code', lang: fence.lang, v: body.join('\n') })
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
    if (HR.test(line)) {
      end()
      out.push({ t: 'hr' })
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
      const start = !list && n ? Number(n[2]) : 1
      list ??= []
      item = n ? n[3] : li[2]
      list.push({ depth: depthOf(li[1]), ordered: !!n, c: inline(item), ...(start === 1 ? {} : { n: start }) })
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
