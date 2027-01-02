import { createHash } from 'node:crypto'
import type { Effort, ModelId } from '../settings/models.ts'

const RULE = /^\s*─{8,}/
const PROMPT = /^\s*❯/
const OPTION = /^\s*(?:❯\s*)?(\d)\.\s+(.*\S)\s*$/
const PICKED = /^\s*❯\s*\d\.\s/
const FOOTER_LINES = 6
const TITLE = /\S ─+$/
const BAR = /^[ \t]*│ ?/gm

const ESC = '\u001b'
const CODE = new RegExp(`${ESC}(?:\\[([0-9;:]*)([A-Za-z])|\\][^\\u0007${ESC}]*(?:\\u0007|${ESC}\\\\)|[()][A-Z0-9])`, 'g')

export const squash = (s: string): string => s.replace(/\s+/g, '')

export const plainScreen = (screen: string): string => screen.replace(CODE, '')

function withoutDim(line: string): string {
  let isDim = false
  let at = 0
  let out = ''
  for (const m of line.matchAll(CODE)) {
    if (!isDim) out += line.slice(at, m.index)
    at = m.index + m[0].length
    if (m[2] !== 'm') continue
    const codes = (m[1] || '0').split(';')
    if (codes.includes('2') && !['38', '48'].includes(codes[0])) isDim = true
    else if (codes.some(c => c === '0' || c === '22')) isDim = false
  }
  return isDim ? out : out + line.slice(at)
}

export function promptBox(screen: string): { typed: string } | null {
  const styled = screen.split('\n')
  const lines = styled.map(plainScreen)
  const top = lines.findLastIndex((l, i) => PROMPT.test(l) && RULE.test(lines[i - 1] ?? ''))
  if (top < 0) return null
  const end = lines.findIndex((l, i) => i > top && RULE.test(l))
  if (end < 0) return null
  const typed = styled.slice(top, end).map(withoutDim).join('\n').replace(PROMPT, '').trim()
  return { typed }
}

const MODE_LINES = [['default', 'manual mode on'], ['acceptEdits', 'accept edits on'], ['auto', 'auto mode on'], ['plan', 'plan mode on']] as const

export function modeOn(screen: string): string {
  const lines = screen.split('\n').map(plainScreen)
  const footer = lines.slice(lines.findLastIndex(l => RULE.test(l)) + 1)
  return MODE_LINES.find(([, words]) => footer.some(l => new RegExp(`^\\s*[⏵⏸]+ ${words}\\b`).test(l)))?.[0] ?? ''
}

const MODEL_TITLE = /^\s*Select model\s*$/
const MODEL_ROW = /^\s*(❯\s*)?\d\.\s+(Fable|Opus|Sonnet|Haiku)\b( \d+(?:\.\d+)?)?/
const EFFORT_ROW = /\b(Low|Medium|High|xHigh|Max) effort\b.*←\/→/
const SWITCH_ASKS = /^\s*(?:Switch model|Change effort level)\?\s*$/m

export type ModelMenu = { models: ModelId[]; names: string[]; at: number; effort: Effort | '' }

export function modelMenuOn(screen: string): ModelMenu | null {
  if (promptBox(screen)) return null
  const lines = plainScreen(screen).split('\n')
  const top = lines.findLastIndex(l => MODEL_TITLE.test(l))
  const below = lines.slice(top + 1)
  if (top < 0 || !below.some(l => l.includes('to use this session only'))) return null
  const found = below.flatMap(l => {
    const m = MODEL_ROW.exec(l)
    return m ? [m] : []
  })
  const effort = below.map(l => EFFORT_ROW.exec(l)?.[1]).find(Boolean)?.toLowerCase()
  return { models: found.map(m => m[2].toLowerCase() as ModelId), names: found.map(m => `${m[2]}${m[3] ?? ''}`), at: found.findIndex(m => m[1]), effort: (effort ?? '') as Effort | '' }
}

export const asksSwitch = (screen: string): boolean => !promptBox(screen) && SWITCH_ASKS.test(plainScreen(screen)) && choicesOn(screen)[0]?.label.startsWith('Yes') === true

export type Choice = { n: number; label: string }

function linesOn(screen: string): string[] {
  const lines = plainScreen(screen).split('\n').map(l => l.trimEnd())
  const trim = () => {
    while (lines.length && !lines.at(-1)) lines.pop()
  }
  trim()
  if (TITLE.test(lines.at(-1) ?? '')) lines.pop()
  trim()
  return lines
}

export function choicesOn(screen: string): Choice[] {
  const lines = linesOn(screen)
  const picked = lines.findLastIndex(l => PICKED.test(l))
  if (picked < 0) return []
  let first = picked
  for (let i = picked; i >= 0 && lines[i]; i--) {
    if (OPTION.exec(lines[i])?.[1] !== '1') continue
    first = i
    break
  }
  const out: Choice[] = []
  let at = first
  for (; at < lines.length && lines[at]; at++) {
    const m = OPTION.exec(lines[at])
    if (m && Number(m[1]) === out.length + 1) out.push({ n: Number(m[1]), label: m[2] })
    else if (out.length && /^\s{3,}\S/.test(lines[at])) out[out.length - 1].label += ` ${lines[at].trim()}`
    else break
  }
  return lines.length - at > FOOTER_LINES ? [] : out
}

const withoutBar = (s: string): string => s.replace(BAR, '')

export const showsWords = (screen: string, words: string): boolean => squash(withoutBar(plainScreen(screen))).includes(squash(withoutBar(words)))

export function tickedOn(screen: string): Set<number> {
  const ticked = [...plainScreen(screen).matchAll(/^\s*(?:❯\s*)?(\d)\.\s+\[[✔✓xX]\]/gm)]
  return new Set(ticked.map(m => Number(m[1])))
}

export function promptId(screen: string): string {
  const choices = choicesOn(screen)
  return choices.length ? createHash('sha256').update(squash([dialogOn(screen) || plainScreen(screen), ...choices.map(c => c.label)].join('\n'))).digest('hex').slice(0, 24) : ''
}

const DASHED = /^╌{8,}$/
const DIALOG_EDGE = /^─{8,}$/
const PROCEED = /^\s*Do you want /

export function dialogOn(screen: string): string {
  const lines = linesOn(screen)
  const first = lines.findLastIndex(l => OPTION.exec(l)?.[1] === '1')
  const top = lines.slice(0, Math.max(0, first)).findLastIndex(l => DIALOG_EDGE.test(l))
  if (top < 0) return ''
  const text = lines.slice(top + 1, first).filter(l => !DASHED.test(l))
  while (text.length && !text.at(-1)) text.pop()
  if (PROCEED.test(text.at(-1) ?? '')) text.pop()
  const indent = Math.min(...text.filter(Boolean).map(l => l.length - l.trimStart().length))
  return text.map(l => l.slice(indent)).join('\n').trim()
}

const ASKS = /^\s{1,3}Ask\b(.*)$/
const FEET = /^\s*(?:❯\s*)?(?:Next|Submit)$/
const TICK = /^\[[ ✔✓xX]\]\s*/
const OWN = /^Type something else$/i

export type ScreenQuestion = { question: string; isMany: boolean; isOneOfMany: boolean; options: { label: string; description: string }[] }

function openAsk(lines: readonly string[]): { top: number; first: number; words: string } | null {
  const top = lines.findLastIndex((l, i) => ASKS.test(l) && RULE.test(lines[i - 1] ?? ''))
  if (top < 0) return null
  const first = lines.findIndex((l, i) => i > top && OPTION.exec(l)?.[1] === '1')
  const words = first < 0 ? '' : lines.slice(top + 1, first).map(l => withoutBar(l).trim()).filter(Boolean).join(' ')
  return { top, first, words }
}

export const askedOn = (screen: string): string | null => openAsk(linesOn(screen))?.words ?? null

export function questionOn(screen: string): ScreenQuestion | null {
  const lines = linesOn(screen)
  const ask = openAsk(lines)
  if (!ask?.words) return null
  const { top, first, words: question } = ask
  const options: { label: string; description: string }[] = []
  let isMany = false
  for (const l of lines.slice(first)) {
    const m = OPTION.exec(l)
    if (m && Number(m[1]) === options.length + 1) {
      isMany ||= TICK.test(m[2])
      options.push({ label: m[2].replace(TICK, ''), description: '' })
    } else if (!l || FEET.test(l)) break
    else {
      const last = options[options.length - 1]
      last.description = [last.description, l.trim()].filter(Boolean).join(' ')
    }
  }
  const own = options.findIndex(o => OWN.test(o.label))
  if (own !== options.length - 1 || own < 1) return null
  return { question, isMany, isOneOfMany: /\sSubmit\s*$/.test(lines[top]), options: options.slice(0, own) }
}

const LIMIT_FOOTER_LINES = 8
const LIMIT_LINE = /^\s*[▲△⚠]?\s*Usage limit reached\b/i
const CONTINUING_LINE = /^\s*(Continuing (?:automatically|shortly)\b.*)$/i
const CONTINUING_OPEN = /\b(?:automatically|at|in|on|when)$/i
const CONTINUING_WAIT = /^Continuing (?:shortly\b|automatically\s+(?:at|in|on|when)\s+\S)/i
const HINT_START = /^(?:esc to cancel|\/usage-credits)\b/i

export function limitOn(screen: string): string | null {
  const footer = linesOn(screen).slice(-LIMIT_FOOTER_LINES)
  const at = footer.findLastIndex(l => LIMIT_LINE.test(l))
  if (at < 0) return null
  const tail = footer.slice(at + 1)
  const from = tail.findIndex(l => CONTINUING_LINE.test(l))
  if (from < 0) return null
  const first = CONTINUING_LINE.exec(tail[from])?.[1] ?? ''
  const hasDot = first.includes('·')
  let text = first.split('·')[0].trim()
  if (!hasDot && CONTINUING_OPEN.test(text)) {
    const next = (tail[from + 1] ?? '').trim().split('·')[0].trim()
    if (next && !HINT_START.test(next)) text = `${text} ${next}`
  }
  const clean = text.replace(/\s+/g, ' ').trim()
  return CONTINUING_WAIT.test(clean) ? clean : null
}
