// More coercers for fields of parsed JSON whose shape isn't checked whole,
// beside json.ts's: a field of the wrong type reads as empty. The forge and
// Jira clients each kept their own copies of these.

import { str } from './json.ts'

export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

// An ISO time as epoch ms, 0 for none or one that doesn't parse.
export const time = (v: unknown): number => Date.parse(str(v)) || 0

// A string, or a number as its digits: Jira sends some ids either way.
export const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
