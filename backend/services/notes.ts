// Tray notes: a "needs you" row in the Agents tray for one agent, one JSON
// file in notes/ that the inbox reads (inbox/items.ts readNotes). dominusd
// writes them for POST /v1/notes, naming the agent from its own record of
// the caller, so the row's Go button finds it. The watchers write theirs
// here too (services/watchers/shared.ts).

import { join } from 'node:path'
import { file } from '../core/contract.ts'
import { writeAtomic } from '../core/json.ts'
import type { Note } from './inbox/items.ts'

export const TITLE_MOST = 120
export const MESSAGE_MOST = 500

// Who a note is for: the agent's session, and its pane on the tab server
// ('' for a background agent, found by its session alone).
// `tmux` is the writer's $TMUX, which server the pane is on: a watcher
// fills it from its own environment.
export type NoteFor = { session: string; pane: string; pid: number; tmux?: string }

// One line of text, as a tray row shows it: control characters, line breaks
// among them, become spaces.
export const oneLine = (s: string): string => s.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim()

// Named for the moment and the agent's pid, so the
// inbox's sort by name is by time and two agents never pick one name.
// The nanoseconds past `now`'s millisecond come from the monotonic clock, so
// two notes in one millisecond differ.
export const noteId = (pid: number, now = Date.now()): string => `${BigInt(now) * 1_000_000n + (process.hrtime.bigint() % 1_000_000n)}-${pid}`

// Written whole through a rename, so the tray never reads half of one.
// Throws when it can't be written.
export function writeNote(title: string, message: string, to: NoteFor, dir = file('notes'), now = Date.now()): Note {
  const id = noteId(to.pid, now)
  const note = { title: oneLine(title).slice(0, TITLE_MOST), message: oneLine(message).slice(0, MESSAGE_MOST), at: now, session: to.session, pane: to.pane, ...(to.tmux === undefined ? {} : { tmux: to.tmux }) }
  writeAtomic(join(dir, `${id}.json`), JSON.stringify(note))
  return { file: id, ...note }
}
