import * as z from 'zod'
import { ACCEPTED, type Api, RESULT, filled } from '../../server/endpoint.ts'
import { Level } from '../../core/logline.ts'
import { LogLine, unique } from './api.ts'
import { REPORT_LIMITS, ReportKind, ReportState, RULE_LIMITS, WATCHER_LIMITS } from './words.ts'

const LogWakeRule = z.object({
  on: z.enum(['lines', 'pods', 'digest', 'daily']),
  level: z.enum(Level).optional(),
  query: z.string().max(RULE_LIMITS.query).optional(),
  everyMins: z.int().min(RULE_LIMITS.minMins).max(RULE_LIMITS.maxMins).optional(),
  fields: z.array(z.string().min(1).max(RULE_LIMITS.field)).max(RULE_LIMITS.fields).optional(),
  at: z.string().describe('A local time, HH:MM').optional(),
}).meta({ id: 'LogWakeRule' })

export const LogWatcher = z.object({
  id: z.string(),
  jobId: z.string(),
  agentId: z.string().nullable(),
  prompt: z.string(),
  place: z.string(),
  name: z.string(),
  reads: z.array(z.string()),
  wakeOn: z.array(LogWakeRule),
  wakeSays: z.array(z.string()).describe('Each rule in words'),
  quietAbout: z.string(),
  doing: z.string(),
  until: z.number().nullable(),
  startedAt: z.int(),
  endedAt: z.int().nullable(),
  state: z.enum(['running', 'stopped', 'failed']),
  why: z.string().describe('Why it ended'),
  mood: z.enum(['needs', 'know', 'busy', 'calm', 'off', 'failed']),
  say: z.string().meta({ example: 'All quiet' }),
  problems: z.array(z.object({ place: z.string(), problem: z.string() })),
  newest: z.string().nullable().describe('Its newest report'),
}).meta({ id: 'LogWatcher' })
export type LogWatcher = z.output<typeof LogWatcher>

export const LogReport = z.object({
  id: z.string().meta({ example: 'r12' }),
  watcherId: z.string(),
  watcher: z.string(),
  kind: z.enum(ReportKind),
  title: z.string(),
  why: z.string(),
  next: z.string(),
  services: z.array(z.string()),
  lines: z.array(LogLine),
  sameAs: z.string().nullable(),
  updates: z.array(z.object({ at: z.int(), text: z.string() })).max(REPORT_LIMITS.updates).describe('What its watcher added since, oldest first'),
  state: z.enum(ReportState),
  isSeen: z.boolean(),
  at: z.int(),
}).meta({ id: 'LogReport' })
export type LogReport = z.output<typeof LogReport>

const Services = z.array(z.string().max(REPORT_LIMITS.service)).max(REPORT_LIMITS.services)

const tag = 'Logs'

export const WATCHER_API = {
  'GET /v1/watchers': {
    id: 'listWatchers', scope: 'read', tag,
    dependsOn: ['watchers', 'reports', 'settings'],
    summary: 'The log watchers, and their reports',
    description: 'Running ones, and those that ended in the last 30 days. `reports` holds every open report and the past ones of these watchers.',
    replies: {
      200: { says: 'The watchers', schema: z.object({ watchers: z.array(LogWatcher), reports: z.array(LogReport), limit: z.int().describe('How many may run at once') }) },
    },
  },
  'POST /v1/watchers': {
    id: 'startWatcher', scope: 'spawn', tag,
    summary: 'Start a background agent that reads logs and reports',
    description: "It is read-only. The result's `name` is the watcher's id.",
    body: z.object({
      prompt: filled.max(WATCHER_LIMITS.prompt).trim().describe('What to watch, in your own words'),
      place: z.string().describe('Where it starts from; it can read other services too').default(''),
      selection: z.string().describe('Picked lines to show it').optional(),
      until: z.number().nullable().describe('When it ends by itself, in epoch milliseconds. Left out, when you stop it').optional(),
    }),
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [409],
  },
  'PATCH /v1/watchers/{watcherId}': {
    id: 'updateWatcher', scope: 'act', tag,
    params: { watcherId: "The watcher's id, or `me` from its own agent" },
    summary: 'Change a watcher’s name, places, wake rules or what it is doing',
    description: "A caller-bound token changes only its own watcher. A place that can't be read is refused with what it holds, or why.",
    body: z.object({
      name: filled.max(WATCHER_LIMITS.name).trim().optional(),
      reads: z.array(z.string()).min(1).max(WATCHER_LIMITS.reads).optional(),
      wakeOn: z.array(LogWakeRule).min(1).max(WATCHER_LIMITS.rules).optional(),
      quietAbout: z.string().max(WATCHER_LIMITS.quietAbout).trim().optional(),
      doing: z.string().max(WATCHER_LIMITS.doing).trim().describe("Cleared when the agent's turn ends").optional(),
    }),
    replies: { 200: { says: 'The watcher', schema: LogWatcher } },
    refuses: [404],
  },
  'GET /v1/watchers/{watcherId}/feed': {
    id: 'waitForWatcher', scope: 'read', tag,
    dependsOn: [],
    params: { watcherId: "The watcher's id, or `me` from its own agent" },
    summary: 'Wait for something a watcher asked to be woken for',
    description: "Read by `dominus-watch-logs hub`, which a watcher runs in the background. A `text/event-stream` with one `wake` event, `{events, open}`, once a rule matches; then it ends. `open` is the watcher's open reports (`id`, `at`, `kind`, `title`). What matched while nobody waited comes at once. An `ended` event, `{why}`, comes instead when a second wait replaces this one (`replaced`) or the watcher stops (`ended`). `410` once the watcher has stopped.",
    replies: { 200: { says: 'The stream', types: ['text/event-stream'] } },
    refuses: [404, 410],
  },
  'GET /v1/reports': {
    id: 'listReports', scope: 'read', tag,
    dependsOn: ['reports'],
    summary: 'The open reports of every log watcher',
    query: z.object({ service: z.array(z.string()).default([]).describe('Only reports about this service. Repeat it for several') }),
    replies: { 200: { says: 'The reports', schema: z.object({ reports: z.array(LogReport) }) } },
  },
  'POST /v1/reports': {
    id: 'createReport', scope: 'propose', tag,
    summary: 'Report one finding (a log watcher’s agent)',
    description: "Only with a caller-bound token that is a log watcher's. Longer text is refused, never cut. dominusd fills in the text of the lines it cites, so a quote can't be wrong. `needs_you` also leaves a note in Approvals.",
    body: z.object({
      kind: z.enum(ReportKind),
      title: filled.max(REPORT_LIMITS.title).trim(),
      why: filled.max(REPORT_LIMITS.why).trim(),
      next: z.string().max(REPORT_LIMITS.next).trim().default(''),
      lines: unique(z.array(z.string()).max(REPORT_LIMITS.lines)).describe('Refs of the lines that prove it').default([]),
      services: Services.describe('The places it is about. Left out, what the watcher reads').optional(),
      sameAs: z.string().describe("Another watcher's open report with the same cause: they show as one").optional(),
    }),
    replies: { 201: { says: 'The report', schema: LogReport } },
  },
  'POST /v1/reports/{reportId}/updates': {
    id: 'updateReport', scope: 'propose', tag,
    summary: 'Add news to an open report (the log watcher that sent it)',
    description: 'Only with a caller-bound token of the watcher that sent the report. The report keeps its id, and its note in Approvals changes in place. Turning it into `needs_you` leaves a note, and out of it takes the note away. A closed report is refused: the same thing again is a new report.',
    body: z.object({
      news: filled.max(REPORT_LIMITS.news).trim(),
      kind: z.enum([ReportKind.NeedsYou, ReportKind.WorthKnowing]).optional(),
      title: filled.max(REPORT_LIMITS.title).trim().optional(),
      why: z.string().max(REPORT_LIMITS.why).trim().optional(),
      next: z.string().max(REPORT_LIMITS.next).trim().optional(),
      lines: unique(z.array(z.string()).max(REPORT_LIMITS.lines)).describe('Refs of the new lines that prove it').default([]),
      services: Services.describe('Places it has reached since').default([]),
    }),
    replies: { 201: { says: 'The report', schema: LogReport } },
  },
  'PATCH /v1/reports/{reportId}': {
    id: 'changeReport', scope: 'act', tag,
    summary: 'Mark a report done or seen',
    description: 'Done also closes the reports shown with it.',
    body: z.object({ state: z.enum(['done']).optional(), isSeen: z.boolean().optional() }),
    replies: { 200: { says: 'The report', schema: LogReport } },
    refuses: [404],
  },
} as const satisfies Api
