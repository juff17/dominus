import * as z from 'zod'
import { ACCEPTED, type Api, RESULT, filled, flag } from '../../server/endpoint.ts'
import { FieldKind } from '../../clients/jira/field-kind.ts'
import { CUSTOM_MOST, NOTE_MOST } from './words.ts'

const Version = z.int({ error: 'version is the draft version you read' }).min(0)

export const TicketDraftFields = z.strictObject({
  type: z.string().describe("The issue type's id").optional(),
  priority: z.string().describe("The priority's id").optional(),
  components: z.array(z.string()).optional(),
  labels: z.array(z.string()).optional(),
  sprint: z.string().describe('A sprint id, backlog, or none for the active sprint').optional(),
  custom: z.record(z.string(), z.string().max(CUSTOM_MOST)).describe("The value for each field that has a kind, by the field's id, in the form its kind says. The word none leaves a team or choice empty, and a field left out gets its default").optional(),
}).meta({ id: 'TicketDraftFields' })
export type TicketDraftFields = z.output<typeof TicketDraftFields>

export const TicketFields = z.object({
  project: z.string(),
  types: z.array(z.object({
    id: z.string(),
    name: z.string(),
    sprint: z.object({ id: z.string(), required: z.boolean() }).describe("Jira's Sprint field, when the type's create screen has it: the draft's sprint fills it").optional(),
    fields: z.array(z.object({
      id: z.string(),
      name: z.string(),
      required: z.boolean(),
      multi: z.boolean(),
      kind: z.enum(FieldKind).describe("What a draft's custom holds for the field, from its type in Jira: team is Jira's Team field, whose values are in teams. choice takes an option's id. words is split on spaces, person is an email or name, and issue is a ticket key. A required field without one, other than priority, components and labels, can't be filled in Dominus").optional(),
      isExtra: z.boolean().describe('The field is optional, so it is listed only with all=true').optional(),
      options: z.array(z.object({ id: z.string(), name: z.string() })),
    })),
  })),
  sprints: z.array(z.object({ id: z.string(), name: z.string(), state: z.enum(['active', 'future']) })),
  teams: z.array(z.object({ id: z.string(), name: z.string() })).describe("The teams on the project's tickets, by name, and the one in Settings. Empty when no issue type has a Team field"),
  defaults: z.record(z.string(), z.string()).describe("The value's id Settings gives a custom field, by the field's id"),
  teamsErr: z.string().describe("Why the teams couldn't be read").optional(),
}).meta({ id: 'TicketFields' })
export type TicketFields = z.output<typeof TicketFields>

export const TicketDraft = z.object({
  id: z.string(),
  provider: z.string().meta({ example: 'jira' }),
  board: z.object({ id: z.string(), name: z.string(), project: z.string() }),
  ask: z.string(),
  repo: z.string(),
  skill: z.string(),
  images: z.array(z.string()),
  state: z.enum(['writing', 'ready', 'revising', 'filing', 'refused', 'filed']),
  createdAt: z.int(),
  updatedAt: z.int(),
  version: z.int().describe("The current version's n: the newest one, or the older one you last sent a note from. Send it back to edit or file the draft"),
  label: z.string().describe('The version as shown, such as 2.1, empty before the first'),
  title: z.string(),
  body: z.string().describe('Markdown'),
  versions: z.array(z.object({
    n: z.int(),
    label: z.string().describe('As shown: 2, or 2.1 for a version that answers a reply'),
    by: z.enum(['agent', 'you']),
    at: z.int(),
    why: z.string(),
    from: z.int().describe('The n of the version it was written from, 0 for the first'),
  })),
  fields: TicketDraftFields,
  notes: z.array(z.object({
    id: z.string(),
    at: z.int(),
    text: z.string(),
    quote: z.string().optional(),
    replyTo: z.string().describe("The thread it replies in: a note's id, or v and a version's number").optional(),
    answered: z.object({ at: z.int(), version: z.int(), reply: z.string() }).optional(),
  })),
  writer: z.object({
    isSession: z.boolean().describe('A session you asked for the ticket, not an agent started to write it'),
    state: z.enum(['starting', 'working', 'waiting', 'needs', 'ended', 'none']),
    agentId: z.string().nullable(),
    name: z.string(),
  }),
  refused: z.object({
    at: z.int(),
    err: z.string(),
    by: z.enum(['tracker', 'dominus', 'stopped', 'unsure']).describe('Who stopped it: the tracker refused it, Dominus could not send it, Dominus stopped part way, or the tracker never confirmed it. After the last two the ticket may exist').optional(),
    fields: z.array(z.string()).describe('The fields the tracker named').optional(),
  }).nullable(),
  filed: z.object({
    key: z.string(),
    url: z.string(),
    at: z.int(),
    attached: z.int(),
    type: z.string().describe("The issue type's name").optional(),
    sprint: z.string().describe("The sprint's name, or Backlog").optional(),
    warnings: z.array(z.string()).describe('What went wrong after the ticket was made, such as an image that was not attached').optional(),
  }).nullable(),
  isUnseen: z.boolean(),
}).meta({ id: 'TicketDraft' })
export type TicketDraft = z.output<typeof TicketDraft>

const tag = 'Tickets'

export const DRAFT_API = {
  'GET /v1/tickets/fields': {
    id: 'getTicketFields', scope: 'read', tag,
    dependsOn: ['settings', 'jira', 'board'],
    summary: 'What a new ticket on the board can be, from the tracker',
    description: "The board's project, its issue types with the fields Dominus shows (priority, components, labels, team) and any other required field, each with its kind and the values the tracker allows, the board's active and future sprints, and the teams. Kept 15 minutes. With no Jira login or board yet, it answers `422 not-set-up`.",
    query: z.object({
      fresh: flag(false).describe('true reads it again'),
      all: flag(false).describe('true lists the optional fields too'),
      draftId: z.string().optional().describe("Reads the board this draft was made for, not the one chosen now. An agent names only a draft it writes. A draft's writer agent gets its own draft's board without it"),
    }),
    replies: { 200: { says: 'The fields', schema: TicketFields } },
    refuses: [404, 409],
  },
  'GET /v1/tickets/drafts': {
    id: 'listTicketDrafts', scope: 'read', tag,
    dependsOn: ['drafts'],
    summary: 'Ticket drafts waiting for you, and the ones you filed',
    replies: {
      200: { says: 'The drafts, newest change first', schema: z.object({ drafts: z.array(TicketDraft), unseen: z.int().describe("Drafts the writer made ready that you haven't opened") }) },
    },
  },
  'POST /v1/tickets/drafts': {
    id: 'createTicketDraft', scope: 'spawn', tag,
    summary: 'Start a writer agent on a new ticket draft',
    description: 'The writer runs read-only in the repo, writes the draft with the skill given (Settings › Tickets picks the default) and saves it through MCP. Nothing reaches the tracker until the draft is filed.',
    body: z.object({
      ask: filled.describe('What the ticket should do, in your words'),
      skill: z.string().describe('The skill that writes it').optional(),
      repo: z.string().describe('The repo it reads; none lets the writer find it in the agent folder').optional(),
      images: z.array(z.string()).describe('Paths that POST /v1/images?for=ticket gave').default([]),
      sprint: z.string().describe('A sprint id, or backlog').optional(),
    }),
    replies: { 201: { says: 'The draft, being written', schema: TicketDraft } },
    refuses: [409],
  },
  'GET /v1/tickets/drafts/{draftId}': {
    id: 'getTicketDraft', scope: 'read', tag,
    dependsOn: ['drafts/{draftId}'],
    summary: 'One draft whole, with its notes',
    description: 'A writer reads only its own draft.',
    replies: { 200: { says: 'The draft', schema: TicketDraft } },
    refuses: [404],
  },
  'PUT /v1/tickets/drafts/{draftId}': {
    id: 'editTicketDraft', scope: 'act', tag,
    summary: 'Save your own edit of a draft as its next version',
    body: z.object({
      version: Version.describe('The version you edited'),
      title: z.string().optional(),
      body: z.string().describe('Markdown').optional(),
      fields: TicketDraftFields.optional(),
    }),
    replies: { 200: { says: 'The draft', schema: TicketDraft } },
    refuses: [404, 409],
  },
  'DELETE /v1/tickets/drafts/{draftId}': {
    id: 'discardTicketDraft', scope: 'act', tag,
    summary: 'Throw a draft away',
    replies: { 204: { says: 'Gone' } },
    refuses: [404, 409],
  },
  'GET /v1/tickets/drafts/{draftId}/images/{n}': {
    id: 'getTicketDraftImage', scope: 'read', tag,
    dependsOn: [],
    summary: "One of the draft's images, counted from 0",
    replies: { 200: { says: 'The image', types: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] } },
    refuses: [404],
  },
  'GET /v1/tickets/drafts/{draftId}/versions/{n}': {
    id: 'getTicketDraftVersion', scope: 'read', tag,
    dependsOn: [],
    summary: 'One saved version of the draft, with its title and body',
    description: "For the user's version history. The writer reads its draft with get_ticket_draft.",
    replies: {
      200: { says: 'The version', schema: z.object({ n: z.int(), by: z.enum(['agent', 'you']), at: z.int(), why: z.string(), title: z.string(), body: z.string() }) },
    },
    refuses: [404],
  },
  'POST /v1/tickets/drafts/{draftId}/versions': {
    id: 'saveTicketDraft', scope: 'propose', tag,
    summary: 'The writer saves its next version of its draft',
    description: "Only the agent that writes the draft, through the MCP server's token. version is the one it read: a draft you changed since is refused (409), so it reads it again and keeps your changes.",
    body: z.object({
      version: Version,
      title: filled,
      body: z.string().describe('Markdown'),
      fields: TicketDraftFields.optional(),
      answering: z.array(z.string()).describe('The notes this version answers').optional(),
      reply: z.string().describe('A line to you about what changed. With the title and body unchanged, it answers the notes without a new version').optional(),
      why: z.string().describe('A short reason shown in the versions list').optional(),
    }),
    replies: { 201: { says: 'Saved', schema: z.object({ id: z.string(), version: z.int(), state: z.string(), openNotes: z.int() }) } },
    refuses: [404, 409],
  },
  'POST /v1/tickets/session-drafts': {
    id: 'createSessionTicketDraft', scope: 'propose', tag,
    summary: 'A session saves the first version of a ticket draft it wrote itself',
    description: "For a session you asked for a ticket, through the MCP server's token. No writer agent starts: the calling session is the draft's writer, so your notes reach it as a message, and filing the draft never closes it. Once the session has ended, a note starts a writer agent. Nothing reaches the tracker until the draft is filed.",
    body: z.object({
      title: filled,
      body: z.string().describe('Markdown'),
      fields: TicketDraftFields.optional(),
      repo: z.string().describe('The repo the ticket is about; none means the one the session is in').optional(),
      why: z.string().describe('A line to you shown beside the version').optional(),
    }),
    replies: { 201: { says: 'The draft, ready to review', schema: z.object({ id: z.string(), version: z.int(), state: z.string() }) } },
  },
  'POST /v1/tickets/drafts/{draftId}/notes': {
    id: 'noteTicketDraft', scope: 'act', tag,
    summary: 'Ask the writer to change something',
    description: "Resumes the writer's session with the note, or starts a new writer if it can't be resumed. A note sent while the writer works is answered in that turn, or wakes it once the turn ends. isOk says the note is saved, so don't send it again. If the writer didn't start, tone is warn and the message says why.",
    body: z.object({
      text: filled.max(NOTE_MOST),
      quote: z.string().describe('The part of the draft the note is about').optional(),
      replyTo: z.string().describe("The thread it replies in: a note's id, or v and the number of a version the agent saved, such as v1. It must be a thread of the version the note is sent from. A save that answers only replies makes a minor version").optional(),
      version: Version.describe('The version the note is sent from, the current one if left out. An older one becomes current: a reply there makes its next minor version, and any other note the next major one. Refused while a note is open on another version').optional(),
    }),
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404],
  },
  'POST /v1/tickets/drafts/{draftId}/file': {
    id: 'fileTicketDraft', scope: 'approve', tag,
    summary: "File the draft in the tracker, on the board's sprint, with its images",
    description: "The only route that writes a draft to the tracker. A refusal keeps the draft, marked refused with the tracker's reason. Filed, it moves to history and can't be changed.",
    body: z.object({ version: Version.describe('The version you are filing') }),
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404],
  },
  'PUT /v1/tickets/drafts/{draftId}/marks': {
    id: 'markTicketDraft', scope: 'act', tag,
    summary: 'You opened the draft, so it no longer counts on the Tickets badge',
    body: z.object({ isSeen: z.literal(true) }),
    replies: { 204: { says: 'Seen' } },
    refuses: [404],
  },
} as const satisfies Api
