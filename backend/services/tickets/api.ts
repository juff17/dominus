import * as z from 'zod'
import { ACCEPTED, type Api, RESULT, filled, flag } from '../../server/endpoint.ts'
import { ShownKind } from '../../clients/jira/ticket-field.ts'
import { Scope } from '../../server/shared.ts'
import { CONTEXT_MAX } from './words.ts'

const Role = z.enum(['work', 'review']).meta({ id: 'Role' })

export const TicketPr = z.object({
  url: z.string(),
  ref: z.string().meta({ example: '#318' }),
  repo: z.string(),
  title: z.string(),
  state: z.enum(['open', 'merged', 'closed']),
  at: z.number().describe('When the hub first matched it to the ticket'),
  isDraft: z.boolean(),
  isLive: z.boolean().describe('Open and in the latest PR poll: pipeline, reviews and branch facts are current. False leaves them null'),
  pipeline: z.object({
    state: z.enum(['passed', 'failed', 'running', 'pending', 'manual', 'canceled', 'none']),
    job: z.string(),
    done: z.number(),
    total: z.number(),
  }).nullable(),
  reviews: z.object({
    approvedBy: z.array(z.string()),
    required: z.number().describe('Approvals the forge requires. GitHub reads as 0'),
    changes: z.boolean(),
  }).nullable(),
  behind: z.number().nullable().describe('Commits behind its base, or null when not behind'),
  hasConflict: z.boolean(),
  monitors: z.array(z.object({ key: z.string(), kind: z.string().meta({ example: 'pr' }), state: z.string() })).describe("The monitors attached to it that haven't ended"),
}).meta({ id: 'TicketPr' })
export type TicketPr = z.output<typeof TicketPr>

export const TicketEnded = z.object({
  id: z.string().describe("The History entry's id, or empty when History has no session for it"),
  how: z.enum(['finished', 'closed', 'failed']),
  at: z.number().describe('When it ended, or 0 when unknown'),
  branch: z.string(),
  hasFolder: z.boolean().describe('Its worktree is still there, so it can be reopened'),
}).meta({ id: 'TicketEnded' })
export type TicketEnded = z.output<typeof TicketEnded>

export const Ticket = z.object({
  key: z.string(),
  title: z.string(),
  url: z.string(),
  column: z.string().describe("The board column's id: where it was dragged, while it moves"),
  isMoving: z.boolean().describe("Dragged to its column and Jira hasn't answered yet"),
  startFailed: z.object({ role: Role, message: z.string(), at: z.number() }).nullable().describe('The last agent a rule failed to start on it, until that role starts'),
  type: z.string(),
  typeIcon: z.string().describe("Its type's icon in the tracker, for getTicketIcon. Missing when the tracker gave none").optional(),
  priority: z.string().optional(),
  priorityIcon: z.string().describe("Its priority's icon in the tracker, for getTicketIcon. Missing when the tracker gave none").optional(),
  points: z.number().optional(),
  parent: z.string().optional(),
  assignee: z.object({ id: z.string().optional(), name: z.string().optional() }).optional(),
  updated: z.string().optional(),
  lane: z.enum(['unassigned', 'mine']),
  agents: z.object({ work: z.string().nullable(), review: z.string().nullable() }).describe("Each role's agent id, or null"),
  pr: TicketPr.nullable().describe("The newest PR a branch of this ticket's agents opened, kept after their sessions close, or null").optional(),
  ended: z.object({ work: TicketEnded.optional(), review: TicketEnded.optional(), test: TicketEnded.optional() }).describe("How each role's last session ended, for a role whose linked agent is gone").optional(),
}).meta({ id: 'Ticket' })
export type Ticket = z.output<typeof Ticket>

export const TicketDetails = z.object({
  description: z.string().describe('Markdown'),
  components: z.array(z.string()),
  labels: z.array(z.string()),
  reporter: z.string().describe('Empty when the tracker names nobody'),
  fields: z.array(z.object({
    id: z.string().meta({ example: 'customfield_10050' }),
    name: z.string().meta({ example: 'Software engineer' }),
    kind: z.enum(ShownKind).describe('How to show the value: long is Markdown, and date and datetime are ISO'),
    value: z.string().describe('Several values are joined with commas'),
  })).describe("Its custom fields that have a value, whatever they are, and its due date, versions, environment, resolution and security level, by name. Leaves out the board's points field, which is the ticket's points, and Jira's internal ones"),
  links: z.array(z.object({
    how: z.string().meta({ example: 'is blocked by' }),
    key: z.string(),
    type: z.string(),
    typeIcon: z.string().describe("Its type's icon in the tracker, for getTicketIcon").optional(),
    title: z.string(),
    url: z.string(),
    status: z.string(),
    isDone: z.boolean(),
  })),
  comments: z.array(z.object({ id: z.string(), by: z.string(), at: z.number(), body: z.string().describe('Markdown') })).nullable().describe("The newest 20, newest first, or null when they couldn't be read"),
  commentCount: z.int().describe('Every comment on the ticket'),
}).meta({ id: 'TicketDetails' })
export type TicketDetails = z.output<typeof TicketDetails>

export const JiraLogin = z.object({
  file: z.string().describe('The .env file the values are kept in'),
  site: z.string(),
  email: z.string(),
  kind: z.enum(['scoped', 'classic']),
  isTokenSet: z.boolean().describe('Whether a token is set; the token itself is never returned'),
  fromEnv: z.array(z.enum(['site', 'email', 'token', 'kind'])).describe('The fields an exported JIRA_ variable sets, which win over .env'),
  store: z.enum(['keyring', 'file', 'env', 'none']).describe('Where the token is kept: the system keyring, .env as plain text, an exported JIRA_API_TOKEN, or nowhere'),
  hasKeyring: z.boolean().describe('Whether dominusd can reach a system keyring (secret-tool) to keep the token in'),
}).meta({ id: 'JiraLogin' })
export type JiraLogin = z.output<typeof JiraLogin>

const Sprint = z.object({ id: z.string(), name: z.string(), starts: z.string().optional(), ends: z.string().optional() })

export const Tickets = z.object({
  missing: z.array(z.string()).describe('What setup still needs (JIRA_SITE, board…)'),
  setup: z.object({
    env: z.record(z.string(), z.boolean()).describe('Whether each JIRA_ key is set'),
    envFile: z.string(),
    board: z.string().describe("The chosen board's id, empty for none"),
    boardName: z.string(),
    mcp: z.boolean().nullable().describe('Whether Claude Code has the Atlassian MCP server, null before it was looked at'),
    check: z.object({ state: z.enum(['idle', 'running', 'ok', 'failed']), name: z.string().optional(), why: z.string().optional(), err: z.string().optional() }).describe('The last try of the login'),
  }),
  fetch: z.object({ state: z.enum(['idle', 'loading', 'failed']), why: z.string().optional(), err: z.string().optional(), at: z.number().optional() }),
  fetchedAt: z.number(),
  me: z.object({ id: z.string(), name: z.string() }).nullable(),
  showDone: z.boolean(),
  board: z.object({
    id: z.string(),
    name: z.string(),
    sprint: Sprint.nullable(),
    next: Sprint.nullable().describe('The next planned sprint, between sprints').optional(),
    others: z.array(z.string()).describe('Other active sprints the board has').optional(),
    columns: z.array(z.object({
      id: z.string(),
      name: z.string(),
      phase: z.enum(['todo', 'doing', 'done']),
      started: z.boolean().optional(),
      statusIds: z.array(z.string()).describe('The Jira statuses it shows').optional(),
    })),
  }).nullable(),
  links: z.record(z.string(), z.record(z.string(), z.object({ name: z.string(), at: z.number(), jobId: z.string().describe('The job claude --bg printed, when it printed one').optional() }))).describe("Each ticket's agents by role, as the session names (and jobs) they were started as, kept 30 days and after that while the agent is listed"),
  sessions: z.record(z.string(), z.object({ key: z.string(), role: z.enum(['work', 'review', 'test']), url: z.string().nullable().describe("The ticket's page, null when .env names no site") })).describe('The ticket each listed agent was started on as a worker or reviewer, by agent id, whether or not the board shows the ticket'),
  opened: z.record(z.string(), z.array(z.object({ key: z.string(), url: z.string().nullable().describe("The ticket's page, null when .env names no site") }))).describe('The tickets named by the branches of the PRs each listed agent opened through Approvals, by agent id, leaving out the one in sessions'),
  tickets: z.array(Ticket),
}).meta({ id: 'Tickets' })
export type Tickets = z.output<typeof Tickets>

const tag = 'Tickets'

export const TICKET_API = {
  'GET /v1/jira': {
    id: 'getJiraLogin', scope: 'read', tag,
    dependsOn: ['jira'],
    summary: 'The Jira login Tickets uses, from .env and the environment, without the token',
    replies: { 200: { says: 'The login', schema: JiraLogin } },
  },
  'PUT /v1/jira': {
    id: 'setJiraLogin', scope: 'admin', tag,
    summary: 'Set, replace or clear Jira values in .env, checked with Jira first',
    description: "Only the fields named change; null clears one. When the values that result are complete, one read call to Jira checks them first, and if Jira refuses them nothing is saved (409, with Jira's reason). A key exported in dominusd's environment still wins over .env. The token is kept in the system keyring when dominusd can reach one, else in .env, and never returned.\n\n`store` alone moves a token saved while no keyring could be reached, as on a first install: 409 when .env holds no token, no keyring can be reached, or the keyring refused it.",
    body: z.strictObject({
      site: z.string().nullable().optional(),
      email: z.string().nullable().optional(),
      token: z.string().nullable().optional(),
      kind: z.enum(['scoped', 'classic']).nullable().optional(),
      store: z.literal('keyring').optional().describe('Move the token from .env to the system keyring. Sent alone'),
    }),
    replies: { 200: { says: 'The login after the change, and who Jira says you are when it checked', schema: JiraLogin.extend({ name: z.string().nullable() }) } },
    refuses: [409],
  },
  'GET /v1/tickets': {
    id: 'getTickets', scope: 'read', tag,
    dependsOn: ['tickets', 'settings'],
    summary: "Your team's sprint board, as last fetched, and each ticket's agents",
    replies: { 200: { says: 'The board', schema: Tickets } },
  },
  'POST /v1/tickets/refresh': {
    id: 'refreshTickets', scope: 'act', tag,
    summary: "Fetch the board from Jira again, or check the setup when it's incomplete",
    query: z.object({ fresh: flag(true).describe("false keeps the board's columns and sprint (kept 15 minutes) and fetches only the tickets") }),
    replies: { 200: RESULT, 202: ACCEPTED },
  },
  'GET /v1/tickets/boards': {
    id: 'searchBoards', scope: 'read', tag,
    dependsOn: [],
    summary: 'Jira boards whose name holds the query, to pick one from',
    query: z.object({ q: z.string().default('') }),
    replies: { 200: { says: 'The boards', schema: z.object({ boards: z.array(z.object({ id: z.string(), name: z.string(), project: z.string() })) }) } },
    refuses: [409],
  },
  'PUT /v1/tickets/board': {
    id: 'pickBoard', scope: 'act', tag,
    summary: 'Use this board from now on',
    body: z.object({ boardId: filled, name: z.string().optional(), project: z.string().optional() }),
    replies: { 200: RESULT, 202: ACCEPTED },
  },
  'POST /v1/tickets/{ticketKey}/move': {
    id: 'moveTicket', scope: 'act', tag,
    summary: 'Move a ticket to another column of the board, in Jira too',
    description: "Your own drag, so it doesn't wait in Approvals. The ticket shows in the column at once, marked isMoving, and dominusd moves it in Jira through a transition that lands it in one of the column's statuses. When Jira refuses (no transition from its status, one that asks for fields, no permission) it goes back, and the result says why. Only the column changes: the lane is the assignee's. Its own column changes nothing.",
    body: z.object({ columnId: filled.describe("The board column's id") }),
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404],
  },
  'GET /v1/tickets/icons': {
    id: 'getTicketIcon', scope: 'read', tag,
    dependsOn: [],
    summary: "A ticket type's or priority's icon, read from the tracker",
    description: "Reads only from the icon folders of the tracker's own site, without the login. Kept until dominusd stops. A failed read is tried again after a minute.",
    query: z.object({ path: z.string().min(1).describe("A ticket's typeIcon or priorityIcon") }),
    replies: { 200: { says: 'The icon', types: ['image/svg+xml', 'image/png', 'image/gif', 'image/jpeg', 'image/webp'] } },
    refuses: [404],
  },
  'GET /v1/tickets/{ticketKey}/details': {
    id: 'getTicketDetails', scope: 'read', tag,
    dependsOn: ['board'],
    summary: "A ticket's text, links and comments, read from the tracker",
    description: "Kept a minute, and read again when the board shows the ticket changed. When the tracker doesn't answer, details is null and err says why.",
    replies: { 200: { says: "The details, or why they couldn't be read", schema: z.object({ details: TicketDetails.nullable(), err: z.string().nullable() }) } },
    refuses: [404],
  },
  'GET /v1/tickets/{ticketKey}/context': {
    id: 'ticketContextChips', scope: 'read', tag,
    dependsOn: ['tickets'],
    summary: 'Quick adds for the note an agent starts with',
    description: "Text the Add details field can add to its note for one role, such as where the worker's session transcript is, for a reviewer. A chip shows only when its source is there.",
    query: z.object({ role: Role }),
    replies: {
      200: { says: "The note's longest length, and the chips for the role", schema: z.object({
        max: z.int().meta({ example: 2000 }),
        chips: z.array(z.object({
          id: z.string().meta({ example: 'worker-session' }),
          label: z.string().meta({ example: "Worker's session" }),
          text: z.string().describe('What the chip adds to the note'),
        })),
      }) },
    },
    refuses: [404],
  },
  'POST /v1/tickets/{ticketKey}/agents': {
    id: 'startTicketAgent', scope: 'spawn', tag,
    summary: 'Start a worker or reviewer on a ticket',
    description: 'A ticket has at most one agent of each role (409).',
    body: z.object({
      role: Role,
      isFix: z.boolean().default(false).describe('A reviewer fixes what it finds rather than only reporting'),
      scope: Scope.optional(),
      context: z.string().max(CONTEXT_MAX).default('').describe("The user's own note for the agent, added to its prompt after the ticket's facts"),
      environmentId: z.string().default('').describe('The environment the agent uses: its variables, by name for secrets, and its instructions. Refused for a reviewer that only reviews'),
    }),
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404, 409, 503],
  },
  'POST /v1/tickets/{ticketKey}/agents/{role}/reopen': {
    id: 'reopenTicketAgent', scope: 'spawn', tag,
    summary: "Reopen a ticket's closed agent in its worktree",
    description: "Resumes the role's last session, as History's Reopen does, and links the ticket to it again. 409 when the role has a live agent or its worktree is gone, 404 when History has no session for it.",
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404, 409, 503],
  },
} as const satisfies Api
