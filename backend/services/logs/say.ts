import { type LogLine, LogLineKind } from '../../core/logline.ts'

const two = (n: number): string => String(n).padStart(2, '0')
const clock = (ms: number, withMs = false): string => {
  const d = new Date(ms)
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}${withMs ? `.${String(d.getMilliseconds()).padStart(3, '0')}` : ''}`
}
const dayOf = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}
export const when = (ms: number, now = Date.now(), withMs = false): string => (dayOf(ms) === dayOf(now) ? clock(ms, withMs) : `${dayOf(ms)} ${clock(ms, withMs)}`)
export function zone(now = new Date()): string {
  const m = -now.getTimezoneOffset()
  const abs = Math.abs(m)
  return m === 0 ? 'UTC' : `UTC${m < 0 ? '-' : '+'}${two(Math.floor(abs / 60))}:${two(abs % 60)}`
}

const FENCE = 'dominus-logs'
const FENCED = /dominus-logs/gi
export const unfenced = (text: string): string => text.replace(FENCED, 'dominus_logs')
const freshId = (): string => [...crypto.getRandomValues(new Uint8Array(4))].map(b => b.toString(16).padStart(2, '0')).join('')
export function fenced(body: string, id = freshId()): string {
  return `<${FENCE} id="${id}">\n${body}\n</${FENCE} id="${id}">`
}

export function cut(text: string, most: number): string {
  const all = Array.from(text)
  return all.length <= most ? text : `${all.slice(0, Math.max(0, most - 1)).join('')}…`
}

export const lineText = (l: LogLine, most: number, now = Date.now()): string => {
  const who = l.container && l.container !== l.short ? `${l.short}/${l.container}` : l.short
  return cut(unfenced(`${l.ref} ${when(l.at, now, true)} ${who} ${l.kind === LogLineKind.Event ? 'EVENT' : l.level.toUpperCase()} ${l.text.replace(/\n/g, ' ')}`), most)
}

const MOST_NAMED = 3
export function pickedLabel(lines: readonly LogLine[], ref: string): string {
  const pods = [...new Set(lines.map(l => l.short))]
  const named = pods.length > MOST_NAMED ? `${pods.slice(0, MOST_NAMED).join(', ')} +${pods.length - MOST_NAMED}` : pods.join(', ')
  const first = Math.min(...lines.map(l => l.at))
  return `${lines.length} line${lines.length === 1 ? '' : 's'} · ${named} ${clock(first)} #${ref}`
}

const UNIT = { s: 1000, m: 60_000, h: 3600_000, d: 86_400_000 } as const
export function readWhen(text: string, now = Date.now()): number | null {
  const s = text.trim()
  if (/^\d{12,14}$/.test(s)) return Number(s)
  const back = /^(\d+)\s*([smhd])( ago)?$/.exec(s)
  if (back) return now - Number(back[1]) * UNIT[back[2] as keyof typeof UNIT]
  const time = /^(\d{1,2}):(\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?$/.exec(s)
  if (time) {
    const d = new Date(now)
    d.setHours(Number(time[1]), Number(time[2]), Number(time[3] ?? 0), Number((time[4] ?? '0').padEnd(3, '0')))
    return d.getTime() > now + 60_000 ? d.getTime() - UNIT.d : d.getTime()
  }
  const at = Date.parse(s)
  return Number.isNaN(at) ? null : at
}
