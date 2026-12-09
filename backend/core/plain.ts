export const CONTROLS = /[\x00-\x1f\x7f-\x9f]+/g

export const clean = (s: unknown): string => String(s ?? '').replace(CONTROLS, ' ')

export const brief = (s: unknown, most = 120): string => Array.from(clean(s).trim()).slice(0, most).join('')

export const oneLine = (s: string): string => s.replace(/\s*[\r\n]\s*|\t/g, ' ')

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
