export type Fields = { type?: string; priority?: string; components?: string[]; labels?: string[]; sprint?: string; custom?: Record<string, string> }
type DraftNote = { id: string; at: number; text: string; quote?: string; replyTo?: string; answered?: { at: number; version: number; reply: string } }
export type WriterState = 'starting' | 'working' | 'waiting' | 'needs' | 'ended' | 'none'
export type Draft = {
  id: string
  board: { id: string; name: string; project: string }
  ask: string
  repo: string
  skill: string
  images: string[]
  state: 'writing' | 'ready' | 'revising' | 'filing' | 'refused' | 'filed'
  updatedAt: number
  version: number
  label: string
  title: string
  body: string
  versions: { n: number; label: string; by: 'agent' | 'you'; at: number; why: string; from: number }[]
  fields: Fields
  notes: DraftNote[]
  writer: { state: WriterState; agentId: string | null; name: string }
  refused: { at: number; err: string; fields?: string[] } | null
  filed: { key: string; url: string; at: number; attached: number } | null
  isUnseen: boolean
}
export type DraftList = { drafts: Draft[]; unseen: number }
type FieldKind = 'team' | 'ownTeam' | 'choice' | 'text' | 'number' | 'date' | 'datetime' | 'words' | 'person' | 'issue'
export type FieldSpec = { id: string; name: string; required: boolean; multi: boolean; options: { id: string; name: string }[]; kind?: FieldKind; isExtra?: boolean }
type Team = { id: string; name: string }
export type TicketFields = { project: string; types: { id: string; name: string; fields: FieldSpec[] }[]; sprints: { id: string; name: string; state: 'active' | 'future' }[]; teams: Team[]; defaults: Record<string, string>; teamsErr?: string }

export const STATE: Record<Draft['state'], { glyph: string; name: string; color: string }> = {
  writing: { glyph: '✻', name: 'Writing…', color: 'var(--blue)' },
  ready: { glyph: '●', name: 'Ready to review', color: 'var(--patina)' },
  revising: { glyph: '✻', name: 'Revising your note', color: 'var(--blue)' },
  filing: { glyph: '…', name: 'Filing…', color: 'var(--subtext0)' },
  refused: { glyph: '✗', name: 'Jira refused it', color: 'var(--red)' },
  filed: { glyph: '✓', name: 'Filed', color: 'var(--green)' },
}

export const WRITER: Record<WriterState, string> = {
  starting: 'Starting…',
  working: 'Working',
  waiting: 'Waiting for your notes',
  needs: 'Needs you',
  ended: 'Ended: a note starts a new one',
  none: 'Not started',
}

export const titleOf = (d: Draft): string => d.title || d.ask
