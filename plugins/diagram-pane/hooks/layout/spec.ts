export type Kind = 'map' | 'states' | 'sequence' | 'swimlanes' | 'layers' | 'timeline' | 'compare'
export type Tone = 'plain' | 'dashed' | 'accent' | 'gone'
export type Group = { name: string; note: string }
export type Box = { id: string; name: string; detail: string; group: number; isDecision: boolean; tone: Tone }
export type Arrow = { from: string; to: string; label: string; tone: Tone; isBoth: boolean; group: number }
export type Step = { kind: 'message'; arrow: Arrow } | { kind: 'open' | 'else'; text: string } | { kind: 'close' }
export type Moment = { at: string; name: string; details: string[]; tone: Tone }
export type Span = { from: number; to: number; label: string; tone: Tone }
export type Legend = { tone: Tone; text: string }
export type Spec = {
  kind: Kind
  title: string
  subtitle: string
  groups: Group[]
  boxes: Box[]
  arrows: Arrow[]
  steps: Step[]
  moments: Moment[]
  spans: Span[]
  legend: Legend[]
}

const KINDS: readonly string[] = ['map', 'states', 'sequence', 'swimlanes', 'layers', 'timeline', 'compare'] satisfies Kind[]
const isKind = (word: string): word is Kind => KINDS.includes(word)
const MAX_ERRORS = 8
const MAX_BOXES = 40
const MAX_LINES = 200

const ARROW = /^([\w.-]+?)\s*(<-->|<=>|<->|-->|=>|->)\s*([\w.-]+)\s*(?::\s*(.*))?$/
const SPAN = /^(.+?)\s*(-->|=>|->)\s*(.+?)\s*:\s+(.*)$/
const BOX = /^([\w.-]+)([?!]*)\s*:\s*(.*)$/
const HEADING = /^(title|subtitle)\s*:\s*(.*)$/i
const KEY = /^(plain|dashed|accent)\s*:\s*(.*)$/i
const GROUP = /^\[(.*)\]$/
const MOMENT = /^([-!o])\s+(.*)$/
const OPEN = /^(?:if|loop|for|while)\b\s*(.*)$/i
const ELSE = /^else\b\s*(.*)$/i

const toneOf = (arrow: string): Tone => (arrow.includes('=') ? 'accent' : arrow.includes('--') ? 'dashed' : 'plain')
const titled = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const parts = (text: string) => text.split('|').map(p => p.trim())

export type Read = { spec: Spec } | { error: string }

class Reader {
  readonly spec: Spec
  readonly errors: string[] = []
  private readonly waiting: { line: number; from: string; to: string; label: string; tone: Tone }[] = []

  constructor(kind: Kind) {
    this.spec = { kind, title: '', subtitle: '', groups: [], boxes: [], arrows: [], steps: [], moments: [], spans: [], legend: [] }
  }

  read(text: string, line: number) {
    if (this.heading(text) || this.grouped(text)) return
    if (this.spec.kind === 'timeline') return this.moment(text, line)
    if (this.spec.kind === 'sequence' && this.block(text)) return
    if (this.arrow(text, line) || this.box(text, line)) return
    this.errors.push(`line ${line}: can't read "${text}"`)
  }

  private heading(text: string) {
    const head = HEADING.exec(text)
    if (head) {
      if (head[1]?.toLowerCase() === 'title') this.spec.title = head[2] ?? ''
      else this.spec.subtitle = head[2] ?? ''
      return true
    }
    const key = KEY.exec(text)
    if (key) this.spec.legend.push({ tone: key[1]?.toLowerCase() === 'dashed' ? 'dashed' : key[1]?.toLowerCase() === 'accent' ? 'accent' : 'plain', text: key[2] ?? '' })
    return key !== null
  }

  private grouped(text: string) {
    const group = GROUP.exec(text)
    if (!group) return false
    const [name = '', note = ''] = parts(group[1] ?? '')
    this.spec.groups.push({ name, note })
    return true
  }

  private moment(text: string, line: number) {
    const point = MOMENT.exec(text)
    if (point) {
      const [at = '', name = '', ...details] = parts(point[2] ?? '')
      const tone: Tone = point[1] === '!' ? 'accent' : point[1] === 'o' ? 'dashed' : 'plain'
      this.spec.moments.push({ at, name, details: details.filter(Boolean), tone })
      return
    }
    const span = SPAN.exec(text)
    if (span) this.waiting.push({ line, from: span[1] ?? '', to: span[3] ?? '', label: span[4] ?? '', tone: toneOf(span[2] ?? '') })
    else this.errors.push(`line ${line}: a timeline holds "- when | name | detail" and "when -> when: label", not "${text}"`)
  }

  private block(text: string) {
    if (/^end$/i.test(text)) {
      this.spec.steps.push({ kind: 'close' })
      return true
    }
    if (ARROW.test(text) || BOX.test(text)) return false
    const open = OPEN.exec(text)
    const other = open ? null : ELSE.exec(text)
    if (open) this.spec.steps.push({ kind: 'open', text: titled(text) })
    if (other) this.spec.steps.push({ kind: 'else', text: titled(text) })
    return open !== null || other !== null
  }

  private arrow(text: string, line: number) {
    const found = ARROW.exec(text)
    if (!found) return false
    const [, from = '', shape = '', to = '', label = ''] = found
    const arrow: Arrow = { from, to, label: label.trim(), tone: toneOf(shape), isBoth: shape.startsWith('<'), group: Math.max(0, this.spec.groups.length - 1) }
    if (from === to && this.spec.kind !== 'sequence') this.errors.push(`line ${line}: "${from}" points at itself. Say it in the box's detail instead`)
    this.spec.arrows.push(arrow)
    this.spec.steps.push({ kind: 'message', arrow })
    return true
  }

  private box(text: string, line: number) {
    const found = BOX.exec(text)
    if (!found) return false
    const [, id = '', marks = '', rest = ''] = found
    const [name = '', ...detail] = parts(rest)
    const group = Math.max(0, this.spec.groups.length - 1)
    if (this.spec.boxes.some(b => b.id === id && (b.group === group || this.spec.kind !== 'compare'))) this.errors.push(`line ${line}: there are two boxes called ${id}`)
    this.spec.boxes.push({ id, name: name || id, detail: detail.join(' '), group, isDecision: marks.includes('?'), tone: marks.includes('!') ? 'accent' : 'plain' })
    return true
  }

  finish(): Read {
    this.join()
    this.check()
    if (!this.errors.length) return { spec: this.spec }
    return { error: this.errors.slice(0, MAX_ERRORS).join('\n') }
  }

  private join() {
    const { moments, spans } = this.spec
    const find = (key: string) => moments.findIndex(m => m.at === key || m.name === key)
    for (const { line, from, to, label, tone } of this.waiting) {
      const ends = [find(from), find(to)].sort((a, b) => a - b)
      const [a = -1, b = -1] = ends
      if (a < 0) this.errors.push(`line ${line}: no event at "${find(from) < 0 ? from : to}". A bar runs between two events of the list`)
      else spans.push({ from: a, to: b, label, tone })
    }
  }

  private check() {
    const { kind, groups, boxes, arrows, moments } = this.spec
    if (kind === 'timeline') {
      if (!moments.length) this.errors.push('a timeline needs events: "- 14:02 | Name | detail"')
      return
    }
    if (!boxes.length) this.errors.push('there are no boxes: add "id: Name | detail" lines')
    if (boxes.length > MAX_BOXES) this.errors.push(`${boxes.length} boxes are too many to read: ${MAX_BOXES} at most, or draw two pictures`)
    if ((kind === 'swimlanes' || kind === 'layers') && !groups.length) this.errors.push(`${kind} needs groups: put "[Name]" above the boxes of each one`)
    if (kind === 'compare') this.shareBoxes()
    const known = new Set(boxes.map(b => b.id))
    for (const id of new Set(arrows.flatMap(a => [a.from, a.to]))) if (!known.has(id)) this.errors.push(`an arrow names "${id}", and no box has that id`)
  }

  private shareBoxes() {
    const { groups, boxes, arrows } = this.spec
    if (groups.length !== 2) {
      this.errors.push('compare needs two groups, such as [Before] and [After]')
      return
    }
    for (const arrow of arrows)
      for (const id of [arrow.from, arrow.to]) {
        const other = boxes.find(b => b.id === id)
        if (other && !boxes.some(b => b.id === id && b.group === arrow.group)) boxes.push({ ...other, group: arrow.group })
      }
  }
}

export function readSpec(source: string): Read {
  const lines = source.split('\n').map((text, i) => ({ text: text.trim(), line: i + 1 }))
  const full = lines.filter(l => l.text && !l.text.startsWith('```'))
  const first = full.shift()
  const kind = first?.text.toLowerCase().replace(/:$/, '') ?? ''
  if (!isKind(kind)) return { error: `the first line names the layout: ${KINDS.join(', ')}` }
  if (full.length > MAX_LINES) return { error: `${full.length} lines are too many for one picture: ${MAX_LINES} at most` }
  const reader = new Reader(kind)
  for (const { text, line } of full) reader.read(text, line)
  return reader.finish()
}
