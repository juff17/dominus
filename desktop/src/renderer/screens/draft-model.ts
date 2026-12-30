import { STATE as SHARED, type Look, Tone, lookOf } from '../states.ts'

export type Fields = { type?: string; priority?: string; components?: string[]; labels?: string[]; sprint?: string; custom?: Record<string, string> }
type DraftNote = { id: string; at: number; text: string; quote?: string; replyTo?: string; answered?: { at: number; version: number; reply: string } }
export const WriterState = { Starting: 'starting', Working: 'working', Waiting: 'waiting', Needs: 'needs', Ended: 'ended', None: 'none' } as const
export type WriterState = (typeof WriterState)[keyof typeof WriterState]
export const DraftBy = { Agent: 'agent', You: 'you' } as const
export type DraftBy = (typeof DraftBy)[keyof typeof DraftBy]
export const DraftState = { Writing: 'writing', Ready: 'ready', Revising: 'revising', Filing: 'filing', Refused: 'refused', Filed: 'filed' } as const
export type DraftState = (typeof DraftState)[keyof typeof DraftState]
export const RefusedBy = { Tracker: 'tracker', Dominus: 'dominus', Stopped: 'stopped', Unsure: 'unsure' } as const
export type RefusedBy = (typeof RefusedBy)[keyof typeof RefusedBy]
export const REFUSED: Record<RefusedBy, string> = { tracker: 'Jira refused the ticket, so nothing was submitted.', dominus: 'The ticket couldn’t be submitted.', stopped: 'Dominus stopped while it was submitting, so the ticket may already be in Jira.', unsure: 'Jira didn’t confirm the ticket, so it may already be there.' }
const KEPT = 'Your draft is kept as it was.'
const FIX = `${KEPT} Fix it and submit again, or ask the agent below.`
export const REFUSED_NEXT: Record<RefusedBy, string> = { tracker: FIX, dominus: FIX, stopped: KEPT, unsure: `${KEPT} Check Jira before you submit it again.` }
export type Draft = {
  id: string
  board: { id: string; name: string; project: string }
  ask: string
  repo: string
  skill: string
  images: string[]
  state: DraftState
  updatedAt: number
  version: number
  label: string
  title: string
  body: string
  versions: { n: number; label: string; by: DraftBy; at: number; why: string; from: number }[]
  fields: Fields
  notes: DraftNote[]
  writer: { state: WriterState; agentId: string | null; name: string; isSession: boolean }
  refused: { at: number; err: string; by?: RefusedBy; fields?: string[] } | null
  filed: { key: string; url: string; at: number; attached: number; type?: string; sprint?: string; warnings?: string[] } | null
  isUnseen: boolean
}
export type DraftList = { drafts: Draft[]; unseen: number }
export const FieldKind = { Team: 'team', Choice: 'choice', Text: 'text', Number: 'number', Date: 'date', Datetime: 'datetime', Words: 'words', Person: 'person', Issue: 'issue' } as const
export type FieldKind = (typeof FieldKind)[keyof typeof FieldKind]
export type FieldSpec = { id: string; name: string; required: boolean; multi: boolean; options: { id: string; name: string }[]; kind?: FieldKind; isExtra?: boolean }
type Team = { id: string; name: string }
export const SprintState = { Active: 'active', Future: 'future' } as const
export type SprintState = (typeof SprintState)[keyof typeof SprintState]
export type TicketFields = { project: string; types: { id: string; name: string; fields: FieldSpec[] }[]; sprints: { id: string; name: string; state: SprintState }[]; teams: Team[]; defaults: Record<string, string>; teamsErr?: string }

export const STATE: Record<DraftState, Look> = {
  writing: lookOf('✻', Tone.Info, 'Writing…'),
  ready: lookOf('✓', Tone.Ok, 'Ready to review'),
  revising: lookOf('✻', Tone.Info, 'Revising your note'),
  filing: lookOf('✻', Tone.Info, 'Submitting…'),
  refused: lookOf('✗', Tone.Danger, 'Not submitted'),
  filed: lookOf('✓', Tone.Ok, 'Submitted'),
}

export const WRITER: Record<WriterState, Look> = {
  starting: lookOf('✻', Tone.Info, 'Starting…'),
  working: SHARED.working,
  waiting: lookOf('○', Tone.Quiet, 'Waiting for your notes'),
  needs: SHARED.needs,
  ended: lookOf('■', Tone.Quiet, 'Ended: a note starts a new one'),
  none: lookOf('○', Tone.Quiet, 'Not started'),
}

export const titleOf = (d: Draft): string => d.title || d.ask
