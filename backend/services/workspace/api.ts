import * as z from 'zod'
import { DETAIL_MOST, MESSAGE_MOST, NOTE_ID, TITLE_MOST, URL_MOST } from './notes.ts'
import { type Api, filled } from '../../server/endpoint.ts'

export const Note = z.object({
  file: z.string().describe("The note's id"),
  title: z.string(),
  message: z.string(),
  detail: z.string().optional(),
  url: z.string().optional(),
  session: z.string(),
  pane: z.string().optional(),
  tmux: z.string().optional(),
  at: z.number(),
  agentId: z.string().nullable().describe("The agent it's from; null when its session is gone"),
}).meta({ id: 'Note' })
export type Note = z.output<typeof Note>

const NoteCreated = z.object({
  id: z.string().meta({ example: '1764851200123456789-48211' }),
  title: z.string(),
  message: z.string(),
  detail: z.string().optional(),
  url: z.string().optional(),
  at: z.int().describe('Epoch milliseconds'),
}).meta({ id: 'NoteCreated' })

export const WORKSPACE_API = {
  'POST /v1/images': {
    id: 'saveImage', scope: 'act', tag: 'Media',
    summary: 'Save a pasted image, to name in a prompt, brief or todo',
    query: z.object({
      for: z.enum(['agent', 'todo', 'ticket', 'comment']).default("agent").describe("comment: one you paste into a PR comment or reply in Approvals, to name in the approve call's `images`"),
    }),
    takes: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
    replies: { 201: { says: 'Saved', schema: z.object({ path: z.string() }) } },
    refuses: [415],
  },
  'POST /v1/notes': {
    id: 'createNote', scope: 'propose', tag: 'Notes',
    summary: `Put a "needs you" note in the desktop app's Approvals for the calling agent`,
    description: "Only with a caller-bound token: dominusd fills in the agent's session and pane from its own record of the caller, so going to it from the note finds it. Control characters in the text become spaces. Any other token has no agent to name, and is refused with `403 unknown-caller`.",
    body: z.strictObject({
      title: filled.max(TITLE_MOST).meta({ example: 'acme/api !412' }),
      message: filled.max(MESSAGE_MOST).meta({ example: 'Pipeline failed on test:unit' }),
      detail: z.string().max(DETAIL_MOST).describe('More about it, shown when the note is open').meta({ example: 'failed \'CI\' on main at c0ffee00 in 8m, 1 of 2 jobs failed: Test / unit' }).optional(),
      url: z.string().max(URL_MOST).describe('A link the open note shows, such as the PR or pipeline. Empty counts as left out').meta({ example: 'https://gitlab.com/acme/api/-/pipelines/900' }).optional(),
    }),
    replies: { 201: { says: 'The note', location: 'The note, as DELETE /v1/notes/{noteId} names it', schema: NoteCreated } },
  },
  'POST /v1/watched/notes': {
    id: 'createWatcherNote', scope: 'local', tag: 'Watchers',
    summary: 'Leave a note for a PR or pipeline watcher',
    description: 'The watcher runs in the shell of its agent, so it names the session and pane itself. It names the note too, so one it sends or leaves twice is there once.',
    isExact: true,
    body: z.strictObject({
      id: z.string().regex(NOTE_ID).describe('When it was made, in nanoseconds, and the watcher’s process id').meta({ example: '1764851200123456789-4821' }),
      title: filled,
      message: z.string(),
      detail: z.string().optional(),
      url: z.string().optional(),
      isKept: z.boolean().default(false).describe('Keep it for a week, not only as long as Settings says'),
      session: z.string(),
      pane: z.string(),
      tmux: z.string(),
      pid: z.int().min(1),
    }),
    replies: { 204: { says: 'Left' } },
  },
  'DELETE /v1/notes/{noteId}': {
    id: 'dismissNote', scope: 'act', tag: 'Notes',
    summary: 'Dismiss a note an agent left for you',
    description: "A caller-bound token may dismiss only its own agent's notes; another's is 404.",
    replies: { 204: { says: 'Dismissed' } },
    refuses: [404],
  },
} as const satisfies Api
