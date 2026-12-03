// Text from transcripts, other programs and other people (prompts, PR
// comments, log lines, a command's stderr) can hold control characters,
// which would reach the terminal as escape sequences. C1 (U+0080–U+009F)
// counts: some terminals read U+009B as the start of a sequence, as ESC [.

export const CONTROLS = /[\x00-\x1f\x7f-\x9f]+/g

// Each run of control characters as one space.
export const clean = (s: unknown): string => String(s ?? '').replace(CONTROLS, ' ')

// An error or a program's output, cleaned and cut to `most` characters, for
// a footer note. Cut by code points, so an emoji is never split in two.
export const brief = (s: unknown, most = 120): string => Array.from(clean(s).trim()).slice(0, most).join('')

// Text pasted or written over several lines, for a one-line field or a
// paragraph of a prompt: each line break, with the space round it, and each
// tab as one space. Spaces within a line stay as typed.
export const oneLine = (s: string): string => s.replace(/\s*[\r\n]\s*|\t/g, ' ')

// How long ago `ms` was, short: 41s, 5m, 2h 10m, 3d.
export const ago = (ms: number | null | undefined, now = Date.now()): string => {
  if (!ms) return ''
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
  return `${Math.floor(h / 24)}d`
}
