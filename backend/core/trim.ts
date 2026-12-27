export function trimEnds(text: string, chars: string): string {
  let from = 0
  let to = text.length
  while (from < to && chars.includes(text[from])) from++
  while (to > from && chars.includes(text[to - 1])) to--
  return text.slice(from, to)
}
