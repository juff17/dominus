import * as z from 'zod'
import { ACCEPTED, type Api, RESULT, filled, flag, whole } from '../../server/endpoint.ts'
import { Level, LogLineKind } from '../../core/logline.ts'
import { RolloutState, Tone } from './types.ts'
import { ANSWER_MOST, COMMENT_MOST, LIMIT_MOST, PICKED_MOST, QUERY_MOST } from './words.ts'

const PLACE = 'A place as a path, such as prod-1/petstore/upload-worker or local/petstore/api. A slash inside a name is %2F'
const unlessEmpty = <S extends z.ZodType>(schema: S) => z.preprocess(v => (v === '' ? undefined : v), schema.optional())
const time = z.preprocess(v => (typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : v), z.int().min(0).optional())
export const unique = <S extends z.ZodType>(list: S) => z.preprocess(v => (Array.isArray(v) ? [...new Set(v)] : v), list)

const Pane = z.object({
  place: filled,
  query: z.string().max(QUERY_MOST).default(''),
  levels: z.array(z.enum(Level)).nullable().optional(),
  time: z
    .object({ mode: z.enum(['live', 'range', 'previous']), from: z.int().optional().describe('Epoch milliseconds. A range needs it'), to: z.int().nullable().optional() })
    .refine(t => t.mode !== 'range' || t.from !== undefined, { path: ['from'], error: 'A range needs from' })
    .default({ mode: 'live' }),
})

export const LogLine = z.object({
  ref: z.string().describe('A short id that always leads back to this line, the same wherever it is read').meta({ example: 'L9f3k2ab4' }),
  at: z.int(),
  place: z.string(),
  pod: z.string().describe('The pod, or the Docker container'),
  short: z.string().describe('The part of its name that tells it from its siblings'),
  container: z.string(),
  level: z.enum(Level),
  text: z.string(),
  kind: z.enum(LogLineKind).describe('event: not a log line but something that happened to a pod, such as a restart'),
  head: z.string().nullable().describe('For a line that carries on another, such as a stack trace, the ref of the first'),
}).meta({ id: 'LogLine' })
export type LogLine = z.output<typeof LogLine>

const LogStatus = z.object({
  place: z.string(),
  kind: z.string(),
  say: z.string().meta({ example: 'Rollout stalled 5m' }),
  tone: z.enum(Tone),
  total: z.int(),
  ready: z.int(),
  version: z.string(),
  rollout: z.object({
    state: z.enum(RolloutState).describe('stalled: not finished, and no new pod became ready for 3 minutes'),
    version: z.string(),
    updated: z.int(),
    ready: z.int(),
    want: z.int(),
    startedAt: z.int().nullable(),
    progressAt: z.int(),
  }).nullable(),
  following: z.object({ n: z.int(), of: z.int() }).nullable().describe('Set when it has more containers than are followed'),
  notReady: z.array(z.object({ pod: z.string(), short: z.string(), say: z.string() })),
  restarted: z.object({ pod: z.string(), short: z.string(), at: z.int() }).nullable(),
  code: z.string().nullable().describe('The folder its code is in'),
  checkedAt: z.int(),
}).meta({ id: 'LogStatus' })

const LogDetails = z.object({
  status: LogStatus,
  groups: z.array(z.object({
    id: z.string(),
    name: z.string().meta({ example: 'Out of memory' }),
    tone: z.enum(Tone),
    count: z.int(),
    pods: z.array(z.object({ pod: z.string(), short: z.string(), say: z.string(), age: z.string() })),
  })),
  events: z.array(z.object({ at: z.int(), about: z.string(), text: z.string(), tone: z.string() })),
  eventsProblem: z.string().nullable().describe('Why the Kubernetes events could not be read'),
}).meta({ id: 'LogDetails' })

const LogChoices = z.object({
  path: z.string(),
  level: z.string().meta({ example: 'Namespace' }),
  problem: z.string().nullable(),
  note: z.string(),
  choices: z.array(z.object({
    id: z.string(),
    path: z.string(),
    name: z.string(),
    sub: z.string(),
    meta: z.string(),
    tone: z.enum(Tone),
    isOpenable: z.boolean().describe('It has a level below'),
    isReadable: z.boolean().describe('Its logs can be streamed'),
  })),
}).meta({ id: 'LogChoices' })
type LogChoices = z.output<typeof LogChoices>

const LogSearch = z.object({
  places: z.array(z.string()),
  problems: z.array(z.object({ place: z.string(), problem: z.string() })),
  total: z.int(),
  groups: z.array(z.object({ text: z.string(), level: z.string(), count: z.int(), firstAt: z.int(), lastAt: z.int(), ref: z.string() })),
  lines: z.array(LogLine),
  reach: z.int().nullable().describe('The oldest line it read'),
  searched: z.object({ n: z.int(), of: z.int() }).describe('Containers read, of how many'),
  isCut: z.boolean(),
  why: z.string().nullable(),
}).meta({ id: 'LogSearch' })

export const LogChat = z.object({ id: z.string().describe('The environment'), agentId: z.string().nullable(), jobId: z.string(), state: z.enum(['none', 'running', 'stopped']) }).meta({ id: 'LogChat' })
export type LogChat = z.output<typeof LogChat>

export const LogComment = z.object({
  typed: z.string().nullable().describe('While it waits: what to type into the chat'),
  id: z.string().meta({ example: 'c7' }),
  chatId: z.string(),
  selection: z.string(),
  lines: z.array(LogLine),
  refs: z.array(z.string()),
  state: z.enum(['waiting', 'answered', 'resolved']),
  at: z.int(),
  thread: z.array(z.object({
    by: z.enum(['user', 'agent']),
    text: z.string(),
    at: z.int(),
    via: z.string().nullable().describe("tool, or chat when the agent's last message was used because it didn't answer the comment"),
  })),
}).meta({ id: 'LogComment' })
export type LogComment = z.output<typeof LogComment>

const LogCommentSaved = z.object({ comment: LogComment, typed: z.string().nullable().describe('What to type into the chat') }).meta({ id: 'LogCommentSaved' })

const tag = 'Logs'

export const LOG_API = {
  'GET /v1/logs/stream': {
    id: 'streamLogs', scope: 'read', tag,
    dependsOn: [],
    summary: 'Server-sent events of one place’s log lines and status',
    description: 'A `text/event-stream`. dominusd reads each place once, however many ask, and stops 10 seconds after the last one leaves. `open` comes first: `{place, lines, status, problem, isSettled}`, with the lines already in memory (5,000 at most). Then `lines` (`{lines}`, at most every 150 ms), `status` (`{status}`), `problem` (`{problem}`, null once it can be read again) and `settled` (the first lines are all here). An open stream keeps dominusd up. The shapes are LogLine and LogStatus.',
    query: z.object({
      place: z.string().describe(`${PLACE}. A service, or a pod or container of one`),
    }),
    replies: { 200: { says: 'The stream', types: ['text/event-stream'] } },
  },
  'GET /v1/logs/search': {
    id: 'searchLogs', scope: 'read', tag,
    dependsOn: [],
    summary: 'Search a place’s logs over a time range',
    description: 'Reads the source again, so it reaches as far back as Docker or kubectl keeps, and stops at 20 MB or 10 seconds (`isCut`, with `why`). The newest `limit` matches are kept. A caller-bound token must name a `place`, unless its agent is a logs chat, which gets what is on its screen, or a log watcher, which gets what it reads. Only those two may read a `selection`.',
    query: z.object({
      place: z.array(z.string()).optional().describe(`${PLACE}. Repeat it for several`),
      q: z.string().max(QUERY_MOST).default('').describe('Words that must all be there, "a phrase", /regex/, -word, and fields such as status>=500 or job.scale:4'),
      level: unlessEmpty(z.enum(Level)).describe('This level and worse'),
      levels: z.string().optional().describe('These levels alone, split by commas'),
      from: z.string().optional().describe('Epoch milliseconds, ISO 8601, a local time such as 14:40, or 15m for 15 minutes ago'),
      to: z.string().optional(),
      before: z.string().optional().describe('The lines just before this time, going back as far as it takes to find limit of them'),
      around: z.string().optional().describe('The lines around the one with this ref'),
      selection: z.string().optional().describe('The lines of a saved selection'),
      previous: flag(false).describe('The run before the last restart (Kubernetes only)'),
      limit: whole(50, LIMIT_MOST),
    }),
    replies: { 200: { says: 'What it found', schema: LogSearch } },
    refuses: [404, 409],
  },
  'GET /v1/logs/places': {
    id: 'listLogPlaces', scope: 'read', tag,
    dependsOn: [],
    summary: 'What is inside one level of the path to a log',
    description: "The first level is where lines come from: Docker on this machine, then each kubectl context Settings allows. Only that level is asked for, also a service's pods or containers. A level that can't be read answers with its `problem` and no choices.",
    query: z.object({ path: z.string().default('').describe(`${PLACE}. Left out, the first level`) }),
    replies: { 200: { says: 'The level', schema: LogChoices } },
    refuses: [422],
  },
  'GET /v1/logs/status': {
    id: 'getLogStatus', scope: 'read', tag,
    dependsOn: [],
    summary: 'A service’s rollout, its pods by problem and its recent events, or what a place holds',
    description: "For a place that holds several services, or an empty one, `inside` lists what it holds and `details` is null: every source for an empty one, which is Docker on this machine, then each kubectl context Settings allows. Only that level is asked for. A level that can't be read answers with its `problem` and no choices.",
    query: z.object({
      place: z.string().optional().describe(`${PLACE}. Empty is the top. Left out, a logs chat or watcher gets the first it reads, and anyone else the top`),
      pods: flag(false).describe('Group the pods by problem, 20 of each'),
      find: z.string().default('').describe('Only pods whose name holds this'),
      events: flag(false).describe('Recent Kubernetes events'),
      reach: flag(false).describe('How far back its logs go'),
    }),
    replies: { 200: { says: 'The place', schema: z.object({ inside: LogChoices.nullable(), details: LogDetails.nullable(), reach: z.int().nullable() }) } },
    refuses: [409],
  },
  'GET /v1/logs/chats': {
    id: 'listLogChats', scope: 'read', tag,
    dependsOn: ['logs chats'],
    summary: 'The logs chats Dominus has started, one for each environment',
    replies: { 200: { says: 'The chats', schema: z.object({ chats: z.array(LogChat) }) } },
  },
  'POST /v1/logs/chats': {
    id: 'openLogChat', scope: 'spawn', tag,
    summary: 'Open an environment’s logs chat, or say which one is running',
    description: 'A read-only background session: it may read files, search logs and answer comments, and nothing else. One that was stopped is restarted in its own conversation.',
    body: z.object({ chatId: filled.describe('The environment: local, or a kubectl context').meta({ example: 'prod-1' }) }),
    replies: { 200: RESULT, 202: ACCEPTED },
  },
  'PUT /v1/logs/chats/{chatId}/view': {
    id: 'setLogView', scope: 'act', tag,
    params: { chatId: 'The environment it is for' },
    summary: 'Say what is on the Logs screen, for the chat’s next message',
    body: z.object({
      panes: z.array(Pane).max(2),
    }),
    replies: { 204: { says: 'Noted' } },
  },
  'POST /v1/logs/selections': {
    id: 'saveLogSelection', scope: 'act', tag,
    summary: 'Save picked lines under a short ref, kept 7 days',
    body: z.object({ refs: unique(z.array(z.string()).min(1).max(PICKED_MOST)).describe("The lines' refs") }),
    replies: {
      201: { says: 'The selection', schema: z.object({ id: z.string().meta({ example: 'k3' }), label: z.string().meta({ example: '2 lines · p8m 14:40:13 #k3' }), refs: z.array(z.string()) }) },
    },
    refuses: [409],
  },
  'GET /v1/logs/context': {
    id: 'getLogContext', scope: 'read', tag,
    dependsOn: [],
    summary: 'What is on screen and the lines picked, as the block a logs chat gets with a message',
    description: "Called by the hook the logs chat is started with. A caller-bound token gets its own chat's; yours names the chat. When nothing changed since the last call it says so in one line, unless `whole`.",
    query: z.object({
      chatId: z.string().optional(),
      refs: z.string().default('').describe('Selections the message names, split by commas'),
      whole: flag(false),
      since: time.describe('When the hook asking started, in ms. Too long ago, and the view is told again next time'),
    }),
    replies: { 200: { says: 'The block', schema: z.object({ block: z.string() }) } },
  },
  'GET /v1/logs/comments': {
    id: 'listLogComments', scope: 'read', tag,
    dependsOn: ['logs chats'],
    summary: 'Comments on log lines, with their threads',
    query: z.object({ chatId: z.string().optional().describe("Only this environment's") }),
    replies: { 200: { says: 'The comments', schema: z.object({ comments: z.array(LogComment) }) } },
    refuses: [422],
  },
  'POST /v1/logs/comments': {
    id: 'addLogComment', scope: 'act', tag,
    summary: 'Comment on a selection',
    description: '`typed` is what to type into the chat, so the agent gets the comment.',
    body: z.object({ chatId: filled, selection: filled.meta({ example: 'k3' }), text: filled.max(COMMENT_MOST).trim() }),
    replies: { 201: { says: 'The comment', schema: LogCommentSaved } },
    refuses: [409],
  },
  'PATCH /v1/logs/comments/{commentId}': {
    id: 'changeLogComment', scope: 'act', tag,
    summary: 'Answer a comment (its agent), or reply to it or resolve it (you)',
    description: "A caller-bound token sends `answer` alone, and only for a comment in its own chat. Another's is 404.",
    body: z.looseObject({ answer: filled.max(ANSWER_MOST).trim().optional(), reply: z.string().max(COMMENT_MOST).trim().optional(), state: z.enum(['resolved']).optional() }),
    replies: { 200: { says: 'The comment', schema: LogCommentSaved } },
    refuses: [404],
  },
} as const satisfies Api
