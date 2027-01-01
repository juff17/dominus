import * as z from 'zod'
import { prNamed } from '../../server/shared.ts'
import { ACCEPTED, type Api, RESULT, filled, image } from '../../server/endpoint.ts'
import { MODEL_IDS } from '../../settings/models.ts'

export const PrFamily = z.object({
  key: z.string().describe("The PR's link in lower case with no trailing slash, to compare with"),
  url: z.string(),
  forge: z.enum(['gh', 'gl']),
  repo: z.string(),
  ref: z.string().describe('#123 on GitHub, !45 on GitLab'),
  title: z.string().describe('Empty when no list has it'),
  state: z.enum(['open', 'merged', 'closed', 'unknown']).describe("open: in the PRs screen's last read. merged and closed: as its monitor last said, or as the forge said once it left that read. unknown: none of them says"),
  ticket: z.string().describe('The ticket it was opened for, else the only ticket of an agent that wrote or reviews it; empty when none'),
  agents: z.array(z.object({
    id: z.string(),
    title: z.string(),
    role: z.enum(['worker', 'reviewer', 'writer', 'todo', 'new', 'monitor', 'logs']).nullable(),
    part: z.enum(['author', 'reviewer', 'watcher']),
    isLive: z.boolean().describe('Still listed in agents. false: it opened the PR through Approvals and has ended; /v1/history may have it'),
    isPast: z.boolean().describe('true on a watcher whose monitor on this PR has ended, left out otherwise').optional(),
  })).describe('Authors first, then reviewers, then watchers'),
}).meta({ id: 'PrFamily' })
export type PrFamily = z.output<typeof PrFamily>

export const RunningMonitor = z.object({
  key: z.string(),
  agentId: z.string(),
  kind: z.enum(['pr', 'pipe', 'logs', 'other']),
  group: z.enum(['needs', 'watching', 'ended']),
  state: z.enum(['watching', 'action', 'stale', 'ended']),
  title: z.string(),
  target: z.string(),
  url: z.string().optional(),
  forge: z.string().nullable(),
  startedAt: z.number(),
  lastEvent: z.object({ line: z.string(), tag: z.string(), at: z.number() }).nullable(),
  ended: z.object({ reason: z.string(), at: z.number() }).nullable(),
  waits: z.array(z.string()).describe('Ids of the proposals it waits on'),
  handed: z.array(z.string()).describe('Ids of the proposals approved and handed back to its session, which does them now; never waiting on you').optional(),
  standIn: z.enum(['left', 'gone', 'handed']).nullable().describe("Set on a row made up for proposals whose monitor isn't running (its session left, its monitor gone, or only hand-backs); such a row has nothing to stop").optional(),
}).meta({ id: 'RunningMonitor' })
export type RunningMonitor = z.output<typeof RunningMonitor>

export const PrMonitorRequest = z.object({
  prUrls: z.array(z.string()).min(1).describe('PRs from the list'),
  watch: z.object({ pipeline: z.boolean().optional(), comments: z.boolean().optional(), rebase: z.boolean().optional(), ping: z.boolean().optional() }).optional(),
  until: z.enum(['merged', 'pipeline', '8h', '24h']).optional(),
  model: z.enum(['', ...MODEL_IDS]).optional().describe('Left out or empty: the one in Settings'),
  effort: z.string().optional().describe('Left out or empty: the one in Settings'),
  brief: z.string().optional(),
  images: z.array(image).optional(),
}).meta({ id: 'PrMonitorRequest' })

export const ForgeHost = z.object({
  forge: z.enum(['gh', 'gl']),
  host: z.string(),
  at: z.number(),
  isOk: z.boolean(),
  me: z.string().describe('Your login on this host').optional(),
  ms: z.number().describe('How long its last fetch took').optional(),
  missed: z.array(z.string()).describe("Projects whose part of the last fetch failed, so what's kept for them isn't taken for gone").optional(),
  isPartial: z.boolean().describe("Its last fetch worked but may lack some PRs: a page of them couldn't be read, or there were more than are read").optional(),
  why: z.enum(['missing', 'auth', 'limited', 'failed']).describe("Why the last fetch failed: missing (the CLI isn't installed), auth (not logged in or refused), limited (rate-limited: what was read before is kept), failed (anything else)").optional(),
  err: z.string().optional(),
  until: z.number().describe('When a rate-limited host is read again, in ms since the epoch').optional(),
}).meta({ id: 'ForgeHost' })
export type ForgeHost = z.output<typeof ForgeHost>

const JobTally = z.object({
  passed: z.int(),
  failed: z.int(),
  running: z.int(),
  manual: z.int(),
  waiting: z.int().describe('Not started'),
  canceled: z.int(),
  job: z.string().describe('The first job in the most urgent state: failed, manual, running, canceled, then waiting. Empty once all passed'),
}).describe('How many jobs stand where. Skipped jobs and optional ones that failed are left out').meta({ id: 'JobTally' })

export const Pr = z.object({
  ...prNamed,
  draft: z.boolean(),
  author: z.string(),
  isBot: z.boolean().describe('A bot opened it; left out otherwise').optional(),
  head: z.string(),
  base: z.string(),
  headSha: z.string().describe('Its newest commit, when it was read').optional(),
  headPipelineId: z.int().describe("On GitLab, the pipeline that tests its newest commit, which a merged result's sha doesn't show").optional(),
  createdAt: z.number().optional(),
  pipeline: z.object({ state: z.string(), job: z.string().optional(), done: z.int().optional(), total: z.int().optional(), tally: JobTally.optional() }),
  reviews: z.object({ approvedBy: z.array(z.string()), required: z.int().describe('Approvals it needs; 0 on GitHub'), changes: z.boolean().describe('Someone asked for changes'), waiting: z.boolean(), threads: z.int().describe('Open threads'), reviewers: z.array(z.string()) }),
  branch: z.object({ state: z.string(), behind: z.int().nullable() }),
  mine: z.boolean(),
  review: z.boolean().describe("Someone else's PR you're asked to review, are assigned to (as Dependabot assigns its own) or, on GitHub, reviewed"),
  asked: z.boolean().describe("You're asked to review it now (a review request on GitHub, a reviewer on GitLab)"),
  monitorKey: z.string().nullable().describe('The monitor babysitting it, if one is'),
  clone: z.string().nullable().describe('The clone a monitor on it starts in, if one was found').optional(),
  autoStartWaits: z.string().nullable().describe("With a rule in Automations that starts PR monitors, why this PR, due a monitor of its own, has none yet (no clone, or claude didn't start); it's tried again on the next refresh").optional(),
  reviewAgent: z.object({ state: z.enum(['started', 'no-clone', 'failed']), note: z.string().describe("What Monitors shows on the PR's row") }).nullable().describe("The reviewer that rules in Automations started, or why it didn't start; null when none looked at this PR"),
}).meta({ id: 'Pr' })
export type Pr = z.output<typeof Pr>

export const PrList = z.object({
  hosts: z.array(ForgeHost),
  counts: z.object({ mine: z.int(), reviewer: z.int() }),
  isRefreshing: z.boolean(),
  attach: z.object({
    model: z.string(),
    effort: z.string(),
    watch: z.object({ pipeline: z.boolean(), comments: z.boolean(), rebase: z.boolean(), ping: z.boolean() }),
    until: z.enum(['merged', 'pipeline', '8h', '24h']),
    models: z.array(z.string()),
    efforts: z.array(z.string()),
  }).describe("The attach drawer's choices, and Settings' defaults for them"),
  prs: z.array(Pr),
}).meta({ id: 'PrList' })
export type PrList = z.output<typeof PrList>

const ofPr = z.string().min(1).optional().describe("Sent from a PR's row: its link. Refused (409) unless the pipeline is of that PR's newest commit")

const Gate = z.object({
  key: z.string(),
  id: z.string(),
  kind: z.enum(['job', 'deployment']),
  name: z.string(),
  stage: z.string().optional(),
  env: z.string().optional(),
  sha: z.string().optional(),
  url: z.string().optional(),
  isSkipped: z.boolean().describe('Skipped until it changes').optional(),
  isProduction: z.boolean().describe('Its name, stage or environment says production, so the app asks once more before it runs').optional(),
}).meta({ id: 'Gate' })

export const Pipeline = z.object({
  key: z.string(),
  forge: z.enum(['gh', 'gl']),
  host: z.string(),
  project: z.string(),
  id: z.int(),
  name: z.string().describe("The workflow's name on GitHub, or the pipeline's on GitLab, when it has one"),
  number: z.int().describe("The number its forge shows: a GitHub run's number, or a GitLab pipeline's id"),
  url: z.string(),
  ref: z.string(),
  sha: z.string().optional(),
  trigger: z.string().optional(),
  state: z.string(),
  stages: z.array(z.object({ name: z.string(), state: z.string(), done: z.int().optional(), total: z.int().optional() })),
  gates: z.array(Gate),
  tally: JobTally.optional(),
  broken: z.array(z.object({
    id: z.string(),
    name: z.string(),
    stage: z.string().describe('Empty on GitHub'),
    isProduction: z.boolean(),
    scheduled: z.string().nullable().describe('The proposal that retries it once the run ends'),
  })).describe('Its failed jobs that block it, so each can be retried from a list'),
  failed: z.string().optional(),
  at: z.number().optional(),
  settledAt: z.number().describe('When one that ended did: what Keep finished counts from').optional(),
  updated: z.string().describe('When its forge last changed it, as the forge writes it').optional(),
  isAged: z.boolean().describe('Ended without failing longer ago than Settings › Monitors › Keep finished: a list leaves it out').optional(),
  pr: z.string().optional(),
  prRef: z.string().optional(),
  from: z.array(z.enum(['mine', 'review', 'started', 'watched', 'branches'])).describe("Why it's listed, out of what Settings › Monitors › Pipelines › Show has on: your PR's, a PR's you review, started by you, a PR's a monitor watches, or a branch or tag's"),
}).meta({ id: 'Pipeline' })
export type Pipeline = z.output<typeof Pipeline>

export const PipelineJob = z.object({
  id: z.string(),
  name: z.string(),
  stage: z.string().describe('Empty on GitHub, which has no stages'),
  state: z.enum(['running', 'success', 'failed', 'canceled', 'skipped', 'manual', 'pending', 'waiting']),
  isOptional: z.boolean().describe("Its failure doesn't fail the pipeline"),
  env: z.string(),
  startedAt: z.number(),
  seconds: z.int().describe('How long it ran, 0 until it ended'),
  url: z.string(),
  gateKey: z.string().describe('The gate that runs it, when it waits for a person'),
  isProduction: z.boolean(),
  steps: z.array(z.object({ name: z.string(), state: z.string() })).describe("A GitHub job's steps"),
  can: z.enum(['run', 'retry', 'later', 'again', 'cancel']).nullable().describe('What you can do with it: later is a retry that waits for its GitHub run to end'),
  scheduled: z.string().nullable().describe('The proposal of a retry that waits for the run to end'),
}).meta({ id: 'PipelineJob' })
export type PipelineJob = z.output<typeof PipelineJob>

const PipelineJobs = z.object({
  key: z.string(),
  isLive: z.boolean().describe('Something in it still runs or waits to'),
  canCancel: z.boolean(),
  canRetryAll: z.boolean().describe('More than one blocking job failed, each can be retried, and none is for production'),
  jobs: z.array(PipelineJob),
}).meta({ id: 'PipelineJobs' })

export const JobLog = z.object({
  lines: z.array(z.object({ text: z.string(), isBad: z.boolean().describe('It reads as an error').optional() })),
  isCut: z.boolean().describe('Only its last 2000 lines are here'),
}).meta({ id: 'JobLog' })
export type JobLog = z.output<typeof JobLog>

export const PipelineList = z.object({
  hosts: z.array(ForgeHost),
  isRefreshing: z.boolean(),
  dismissed: z.array(z.string()).describe('The keys of the pipelines dismissed, which the list leaves out'),
  waiting: z.int().describe('Gates waiting for you in the pipelines a list shows: not skipped, not aged out'),
  pipelines: z.array(Pipeline),
}).meta({ id: 'PipelineList' })
export type PipelineList = z.output<typeof PipelineList>

export const MONITOR_API = {
  'PUT /v1/agents/{agentId}/close-when-merged': {
    id: 'setAgentCloseWhenMerged', scope: 'act', tag: 'Agents',
    params: { agentId: "The agent's Claude Code session id" },
    summary: 'Pick whether an agent closes by itself once its PRs have merged',
    description: "Kept for this agent across restarts, over what the automations say. On: it closes once it is idle, every PR it wrote or reviewed has merged, and nothing it proposed waits in Approvals. Off: no PR's end closes it.",
    body: z.object({ isOn: z.boolean() }),
    replies: { 204: { says: 'Picked' } },
    refuses: [404, 409],
  },
  'GET /v1/monitors': {
    id: 'listMonitors', scope: 'read', tag: 'Monitors',
    dependsOn: ['monitors', 'approvals'],
    summary: "Every monitor agents run, as Monitors' Running view",
    replies: { 200: { says: 'The monitors', schema: z.object({ monitors: z.array(RunningMonitor) }) } },
  },
  'POST /v1/monitors': {
    id: 'startMonitors', scope: 'spawn', tag: 'Monitors',
    summary: 'Babysit PRs from the list, or watch one pipeline',
    description: 'Give `prUrls` with the options for PRs, or `target` for a pipeline by its link or host/project@ref.',
    body: PrMonitorRequest.partial({ prUrls: true }).extend({ target: filled.optional().describe("A pipeline's link, or host/project@ref. Not with prUrls") }),
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404, 409],
    failsWith: 409,
  },
  'POST /v1/monitors/{monitorKey}/stop': {
    id: 'stopMonitor', scope: 'act', tag: 'Monitors',
    params: { monitorKey: '<session id>:<task id>, URL-encoded' },
    summary: 'Stop one monitor; its agent stays, unless the monitor is its whole session, as in Antigravity',
    replies: { 200: RESULT },
    refuses: [404],
  },
  'GET /v1/watched/handoffs': {
    id: 'listHandoffs', scope: 'local', tag: 'Watchers',
    dependsOn: [],
    summary: 'What was handed over about a PR, for the watcher that tells its agent',
    query: z.object({ url: filled }),
    replies: {
      200: { says: 'The handoffs, oldest first', schema: z.object({ handoffs: z.array(z.object({ at: z.number(), session: z.string(), isOpening: z.boolean(), text: z.string() })) }) },
    },
  },
  'GET /v1/prs': {
    id: 'listPrs', scope: 'read', tag: 'Forge',
    dependsOn: ['prs', 'approvals', 'settings'],
    summary: 'Your PRs, and those you review or are assigned to, on every host',
    description: "As dominusd last read them. It reads each forge's again on its own, every Settings › GitHub or GitLab interval (monitors.githubPoll, monitors.gitlabPoll), and a PR's forge as soon as approving its opening ends. Those reads are of the PRs alone; the pipelines are read with a refresh, or when a PR's newest pipeline needs you and isn't listed yet.",
    replies: { 200: { says: 'The PRs', schema: PrList } },
  },
  'POST /v1/prs/refresh': {
    id: 'refreshPrs', scope: 'act', tag: 'Forge',
    summary: 'Fetch PRs and pipelines from every host again',
    replies: { 200: RESULT, 202: ACCEPTED },
  },
  'GET /v1/pipelines': {
    id: 'listPipelines', scope: 'read', tag: 'Forge',
    dependsOn: ['pipelines', 'approvals', 'settings'],
    summary: 'The pipelines Settings lists, with their manual gates',
    description: "Your PRs', those you review and those you started by default. When Settings lists a kind that was never read, this starts a read and answers with what it has.",
    replies: { 200: { says: 'The pipelines', schema: PipelineList } },
  },
  'GET /v1/pipelines/{pipelineKey}/jobs': {
    id: 'listPipelineJobs', scope: 'read', tag: 'Forge',
    dependsOn: ['pipelines', 'approvals'],
    summary: "One pipeline's jobs, read from its forge now, and what each can do",
    replies: { 200: { says: 'The jobs, in the order they run', schema: PipelineJobs } },
    refuses: [404, 502],
  },
  'GET /v1/pipelines/{pipelineKey}/jobs/{jobId}/log': {
    id: 'getJobLog', scope: 'read', tag: 'Forge',
    dependsOn: [],
    summary: "The end of a job's log, as plain lines",
    description: 'GitHub has no log for a job until it ends, so the lines are empty while it runs.',
    replies: { 200: { says: 'The log', schema: JobLog } },
    refuses: [404, 502],
  },
  'POST /v1/pipelines/{pipelineKey}/actions': {
    id: 'actOnPipeline', scope: 'approve', tag: 'Forge',
    summary: 'Retry, cancel or run a pipeline, one of its jobs or a waiting gate',
    description: 'retry and cancel take a `jobId` for one job, or none for the whole pipeline. run takes the `gateKey` of a manual job or a waiting deployment. GitHub retries a job only once its run has ended, so until then the retry waits in Approvals › Waiting as scheduled.',
    body: z.discriminatedUnion('action', [
      z.strictObject({ action: z.enum(['retry', 'cancel']), jobId: z.string().min(1).optional(), prUrl: ofPr }),
      z.strictObject({ action: z.literal('run'), gateKey: z.string().min(1), prUrl: ofPr }),
    ]),
    isExact: true,
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404, 409, 502],
    failsWith: 409,
  },
  'PUT /v1/pipelines/{pipelineKey}/marks': {
    id: 'markPipeline', scope: 'act', tag: 'Forge',
    summary: 'Leave a pipeline out of the list while its host still lists it, or put it back',
    body: z.object({ isDismissed: z.boolean() }),
    replies: { 204: { says: 'Marked' } },
    refuses: [404],
  },
} as const satisfies Api
