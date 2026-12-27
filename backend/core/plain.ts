const CONTROLS = /[\x00-\x1f\x7f-\x9f]+/g

export const clean = (s: unknown): string => String(s ?? '').replace(CONTROLS, ' ')

export const brief = (s: unknown, most = 120): string => Array.from(clean(s).trim()).slice(0, most).join('')
