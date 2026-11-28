// The footer note every viewer shows: what a key did, or why it didn't.
// One shape and one set of tones, so a note reads the same in Monitors, the
// approvals panel, Tickets, Todo, Settings and Diagrams.

import { noteExpiry } from '../../tui/note.ts'
import { P } from '../../tui/palette.ts'

// ok: it worked. working: under way. warn: it didn't, but nothing broke.
// bad: it failed. sub: said in passing.
export type Tone = 'ok' | 'working' | 'warn' | 'bad' | 'sub'
export type Note = { text: string; tone: Tone }

export const TONE_COLOR: Record<Tone, string> = { ok: P.green, working: P.blue, warn: P.peach, bad: P.red, sub: P.sub }

// How long a note shows when the viewer has no setting for it.
export const NOTE_MS = 5000

// Clears holder.note `ms` after it first shows, unless a key or a newer note
// has replaced it by then. Call what it returns after each draw. `ms` may be
// read for each note, for a viewer whose Settings say how long.
export function expireNotes(holder: { note: Note | null }, redraw: () => void, ms: number | ((note: Note) => number) = NOTE_MS): () => void {
  return noteExpiry(
    () => holder.note,
    () => {
      holder.note = null
    },
    redraw,
    ms,
  )
}
