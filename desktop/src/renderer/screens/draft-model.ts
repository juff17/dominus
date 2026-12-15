export type Fields = { type?: string; priority?: string; components?: string[]; labels?: string[]; sprint?: string }
type DraftNote = { id: string; at: number; text: string; quote?: string; answered?: { at: number; version: number; reply: string } }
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
  title: string
  body: string
  versions: { n: number; by: 'agent' | 'you'; at: number; why: string }[]
  fields: Fields
  notes: DraftNote[]
  writer: { state: WriterState; agentId: string | null; name: string }
  refused: { at: number; err: string } | null
  filed: { key: string; url: string; at: number; attached: number } | null
  isUnseen: boolean
}
export type DraftList = { drafts: Draft[]; unseen: number }
export type FieldSpec = { id: string; name: string; required: boolean; multi: boolean; options: { id: string; name: string }[] }
export type TicketFields = { project: string; types: { id: string; name: string; fields: FieldSpec[] }[]; sprints: { id: string; name: string; state: 'active' | 'future' }[] }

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

export type Said = { at: number; who: 'You' | 'Agent'; text: string; quote: string; tail: string }
type Thread = Said & { replies: Said[] }

export function threadsOf(d: Pick<Draft, 'version' | 'versions' | 'notes'>, at: number): Thread[] {
  const savedAt = at < d.version ? (d.versions.find(v => v.n === at)?.at ?? 0) : Infinity
  const answered = new Set(d.notes.flatMap(n => (n.answered ? [n.answered.version] : [])))
  const why = (n: number) => d.versions.find(v => v.n === n)?.why ?? ''
  const notes: Thread[] = d.notes
    .filter(n => n.at <= savedAt || (n.answered && n.answered.version <= at))
    .map(n => {
      const a = n.answered && n.answered.version <= at ? n.answered : undefined
      return {
        at: n.at,
        who: 'You',
        text: n.text,
        quote: n.quote ?? '',
        tail: a ? '' : n.answered ? `answered in v${n.answered.version}` : 'waiting for the agent',
        replies: a ? [{ at: a.at, who: 'Agent', text: a.reply || why(a.version), quote: '', tail: `made v${a.version}` }] : [],
      }
    })
  const own: Thread[] = d.versions.filter(v => v.n <= at && v.by === 'agent' && v.why && !answered.has(v.n)).map(v => ({ at: v.at, who: 'Agent', text: v.why, quote: '', tail: `made v${v.n}`, replies: [] }))
  return [...notes, ...own].sort((x, y) => x.at - y.at)
}
