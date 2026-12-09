import { join } from 'node:path'
import { file } from '../core/contract.ts'
import { writeAtomic } from '../core/json.ts'
import type { Note } from './inbox/items.ts'

export const TITLE_MOST = 120
export const MESSAGE_MOST = 500

export type NoteFor = { session: string; pane: string; pid: number; tmux?: string }

export const oneLine = (s: string): string => s.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim()

export const noteId = (pid: number, now = Date.now()): string => `${BigInt(now) * 1_000_000n + (process.hrtime.bigint() % 1_000_000n)}-${pid}`

export function writeNote(title: string, message: string, to: NoteFor, dir = file('notes'), now = Date.now()): Note {
  const id = noteId(to.pid, now)
  const note = { title: oneLine(title).slice(0, TITLE_MOST), message: oneLine(message).slice(0, MESSAGE_MOST), at: now, session: to.session, pane: to.pane, ...(to.tmux === undefined ? {} : { tmux: to.tmux }) }
  writeAtomic(join(dir, `${id}.json`), JSON.stringify(note))
  return { file: id, ...note }
}
