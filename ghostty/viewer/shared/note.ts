// The footer note every viewer shows: what a key did, or why it didn't.
// One shape and one set of tones, so a note reads the same in Monitors, the
// approvals panel, Tickets, Todo, Settings and Diagrams.

import { noteExpiry } from '../../tui/note.ts'
import { P } from '../../tui/palette.ts'
import type { Note, Tone } from '../../core/note.ts'
import type { Result } from '../../services/result.ts'

export type { Note, Tone }

export const TONE_COLOR: Record<Tone, string> = { ok: P.green, working: P.blue, warn: P.peach, bad: P.red, sub: P.sub }

// A service's result as a note. Under way (info) is dim unless the viewer
// says otherwise: Tickets shows a start in its working tone.
export const noteOf = (r: Result, info: Tone = 'sub'): Note => ({ text: r.message, tone: r.tone === 'info' ? info : r.tone })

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
