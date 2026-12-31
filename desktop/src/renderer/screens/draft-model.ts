import { STATE as SHARED, type Look, Tone, lookOf } from '../states.ts'
import type { TicketDraft, TicketDraftFields, TicketFields } from '../../../../backend/services/tickets/drafts-api.ts'

export type { TicketFields }

export const WriterState = { Starting: 'starting', Working: 'working', Waiting: 'waiting', Needs: 'needs', Ended: 'ended', None: 'none' } as const
export type WriterState = (typeof WriterState)[keyof typeof WriterState]
export const DraftBy = { Agent: 'agent', You: 'you' } as const
export type DraftBy = (typeof DraftBy)[keyof typeof DraftBy]
export const DraftState = { Writing: 'writing', Ready: 'ready', Revising: 'revising', Filing: 'filing', Refused: 'refused', Filed: 'filed' } as const
export type DraftState = (typeof DraftState)[keyof typeof DraftState]
export const RefusedBy = { Tracker: 'tracker', Dominus: 'dominus', Stopped: 'stopped', Unsure: 'unsure' } as const
export type RefusedBy = (typeof RefusedBy)[keyof typeof RefusedBy]
export const REFUSED: Record<RefusedBy, string> = { tracker: 'Jira refused the ticket, so nothing was submitted.', dominus: 'The ticket couldn’t be submitted.', stopped: 'Dominus stopped while it was submitting, so the ticket may already be in Jira.', unsure: 'Jira didn’t confirm the ticket, so it may already be there.' }
const KEPT = 'Your draft is kept.'
const FIX = `${KEPT} Fix it and submit again, or ask the agent below.`
export const REFUSED_NEXT: Record<RefusedBy, string> = { tracker: FIX, dominus: FIX, stopped: KEPT, unsure: `${KEPT} Check Jira before you submit it again.` }
export const FieldKind = { Team: 'team', Choice: 'choice', Text: 'text', Number: 'number', Date: 'date', Datetime: 'datetime', Words: 'words', Person: 'person', Issue: 'issue' } as const
export type FieldKind = (typeof FieldKind)[keyof typeof FieldKind]
export const SprintState = { Active: 'active', Future: 'future' } as const
export type SprintState = (typeof SprintState)[keyof typeof SprintState]
export type Fields = TicketDraftFields
export type Draft = TicketDraft
export type FieldSpec = TicketFields['types'][number]['fields'][number]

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
