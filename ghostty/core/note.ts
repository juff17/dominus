// A note: one line a view shows for a while, in a tone.

// ok: it worked. working: under way. warn: it didn't, but nothing broke.
// bad: it failed. sub: said in passing.
export type Tone = 'ok' | 'working' | 'warn' | 'bad' | 'sub'
export type Note = { text: string; tone: Tone }
