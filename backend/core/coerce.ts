import { str } from './json.ts'

export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

export const time = (v: unknown): number => Date.parse(str(v)) || 0

export const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

export function count(digits: string): number {
  const n = Number.parseInt(digits, 10)
  return Number.isSafeInteger(n) ? n : 0
}
