export type Spot = { start: number; text: string }
export type Written = { value: string; spot: Spot }

export function movedSpot(spot: Spot, before: string, now: string): Spot | null {
  if (before === now) return spot
  const most = Math.min(before.length, now.length)
  let head = 0
  while (head < most && before[head] === now[head]) head++
  let tail = 0
  while (tail < most - head && before[before.length - 1 - tail] === now[now.length - 1 - tail]) tail++
  const end = before.length - tail
  if (end <= spot.start) return { ...spot, start: spot.start + now.length - before.length }
  return head >= spot.start + spot.text.length ? spot : null
}

export function writeAt(value: string, spot: Spot, heard: string, max = Infinity): Written {
  const before = value.slice(0, spot.start)
  const after = value.slice(spot.start + spot.text.length)
  const lead = heard && before && !/\s$/.test(before) ? ' ' : ''
  const trail = heard && after && !/^[\s.,;:!?)]/.test(after) ? ' ' : ''
  const room = Math.max(0, max - before.length - after.length)
  const text = `${lead}${heard}${trail}`.slice(0, room)
  return { value: before + text + after, spot: { start: spot.start, text } }
}

export function caretAfter(caret: number, was: Spot, now: Spot): number {
  if (caret < was.start || (caret === was.start && was.text)) return caret
  const end = was.start + was.text.length
  return caret <= end ? now.start + now.text.length : caret + now.text.length - was.text.length
}

const REVEAL_SHARE = 5
const WORD = /\S+\s*/g

export function revealed(shown: string, heard: string): string {
  const words = heard.match(WORD) ?? []
  const left = words.length - (shown.match(WORD) ?? []).length
  return left > 0 ? words.slice(0, words.length - left + Math.ceil(left / REVEAL_SHARE)).join('').trimEnd() : heard
}
