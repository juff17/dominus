import * as z from 'zod'
import { prNamed } from '../../server/shared.ts'
import { EffortChoice, Mode, ModelChoice } from '../../settings/catalog.ts'
import { ACCEPTED, type Api, RESULT, filled, image, whole } from '../../server/endpoint.ts'

const AgentState = z.enum(['needs', 'working', 'done', 'idle']).describe("needs: waiting on you (a permission prompt, a question, input, or a monitor's alert). working: busy. done: finished a turn you haven't read, or, with Settings' hub.doneUntil on `reviewed`, whose changed files aren't all marked Viewed. idle: read and reviewed, or stopped.").meta({ id: 'AgentState' })

const MonitorEvent = z.object({ line: z.string(), tag: z.string(), at: z.number() })
const MonitorEnd = z.object({ reason: z.string(), at: z.number() })
export const Monitor = z.object({
  key: z.string(),
  task: z.string().optional(),
  description: z.string(),
  kind: z.string(),
  command: z.string().optional(),
  state: z.enum(['watching', 'action', 'stale', 'ended']),
  busy: z.boolean().optional(),
  event: MonitorEvent.nullable().optional(),
  startedAt: z.number(),
  ended: MonitorEnd.nullable().optional(),
  history: z.array(z.object({
    task: z.string(),
    startedAt: z.number(),
    ended: MonitorEnd.nullable(),
    events: z.array(MonitorEvent),
  })).describe('Every run of this monitor under its name, oldest first, the shown one included; holds up to the last hub.maxEvents events across them').optional(),
}).meta({ id: 'Monitor' })
export type Monitor = z.output<typeof Monitor>

export const AgentPr = z.object({
  ...prNamed,
  ref: z.string().describe('#123 on GitHub, !45 on GitLab'),
  state: z.enum(['open', 'merged', 'closed', 'unknown']).describe("Only in a past agent's links").optional(),
}).meta({ id: 'AgentPr' })
export type AgentPr = z.output<typeof AgentPr>

export const PastMonitor = z.object({ description: z.string(), kind: z.string(), url: z.string().describe('Empty, since a monitor on a PR is listed as that PR'), startedAt: z.number() }).meta({ id: 'PastMonitor' })
export type PastMonitor = z.output<typeof PastMonitor>

export const Agent = z.object({
  id: z.string(),
  formerIds: z.array(z.string()).describe('The session ids it had before, one for each /clear, oldest first. What was saved under one of them is still its own; left out when there are none').optional(),
  pid: z.int().optional(),
  kind: z.string().describe('interactive, or bg for a background job'),
  title: z.string(),
  repo: z.string(),
  worktree: z.string().optional(),
  cwd: z.string(),
  branch: z.string().optional(),
  state: AgentState,
  need: z.enum(['question', 'permission', 'input']).nullable(),
  via: z.string().optional(),
  cmd: z.string().describe('What it is doing or asks, as one line: Bash(npm test)'),
  since: z.number(),
  stateSince: z.number(),
  startedAt: z.number().describe('When its process started; left out when it isn’t known').optional(),
  prompt: z.string(),
  ctx: z.number().optional(),
  model: z.string().optional(),
  jobId: z.string().nullable(),
  pane: z.object({ pane: z.string(), session: z.string(), win: z.int(), window: z.string(), tab: z.int(), pid: z.int(), looked: z.boolean() }).nullable().describe('Its tab on the tmux server `-L ghostty`'),
  monitor: z.boolean().describe('A monitor of its own is running now').optional(),
  watcher: z.boolean().describe("Started to watch something (pr-babysit, log-watcher), whatever it's doing now").optional(),
  role: z.enum(['worker', 'reviewer', 'writer', 'todo', 'new', 'monitor', 'logs']).describe('What it was started to do: recorded at launch, else implied by its starting skill. Left out when it has none, as for a session started in a terminal without a Dominus skill').optional(),
  coder: z.enum(['antigravity']).describe("The coding agent it runs, when that isn't Claude Code; left out for Claude Code").optional(),
  monitors: z.array(Monitor),
  isWatcher: z.boolean().describe('Started to watch something, so it sits with the monitors'),
  stopped: z.boolean().describe('Only its record is left, so it can be started again; left out otherwise').optional(),
  isStopped: z.boolean(),
  draftWriter: z.boolean().describe('Started to write a ticket draft').optional(),
  lastWatch: z.object({ kind: z.string(), command: z.string(), event: MonitorEvent.nullable(), endedAt: z.number(), reason: z.string().describe('How it ended, such as stopped or completed; left out while unknown').optional() }).describe("A watcher's last watch, once none runs; left out otherwise").optional(),
  isStarting: z.boolean().describe('Its process runs but has opened no session yet; left out otherwise').optional(),
  isFree: z.boolean().describe('Working only through its subagents: its own turn is over, so it can take a message now; left out otherwise').optional(),
  failed: z.boolean().describe('Its background job died mid-turn, so closing it removes it; left out otherwise').optional(),
  lane: z.enum(['needs', 'working', 'done', 'idle']).nullable().describe('The board lane it shows in, as every client draws it. A watcher shows only in needs, and in none while it needs nothing.'),
  where: z.string().describe('Where it runs, in words (core/text.json hub.where): a tab, w2 · tab 3, Background, terminal, stopped'),
  cut: z.boolean().describe('Its last turn was cut short by a lost connection or a restart, and nothing has carried it on yet; left out otherwise').optional(),
  toReview: z.int().min(1).describe('In Done with this many changed files not yet marked Viewed; left out otherwise').optional(),
  last: z.object({ who: z.enum(['you', 'agent']), text: z.string() }).describe('The newest message, yours or its own, on one line and cut to 280 characters; left out before the first. GET /v1/agents/{agentId}/last-message has it whole').optional(),
  recap: z.string().describe("Claude Code's recap of the session, on one line and cut to 280 characters; left out when none came after the newest message").optional(),
  prs: z.array(AgentPr).describe("The open PRs on its branch: those in the PRs screen's last read whose repo is one of its checkout's remotes and whose head branch is its current branch, and those it opened through Approvals, in any repo, lowest number first"),
  tickets: z.array(z.string()).describe("Its tickets' keys: the one it was started on, then those it opened PRs for through Approvals, then those it was linked to before it was reopened, once each"),
  pastMonitors: z.array(PastMonitor).describe('Monitors it ran that have ended and watched something other than a PR, newest first, at most 5. Kept when the agent is stopped and reopened'),
  closesWhenMerged: z.boolean().nullable().describe("Whether it closes by itself once every PR it wrote or reviewed has merged: what the user picked for it, else what the automations say for its repo's forge. Null for one Dominus can't close, or a watcher, which ends with what it watches"),
}).meta({ id: 'Agent' })
export type Agent = z.output<typeof Agent>

export const Brings = z.array(z.object({ what: z.string().describe('2 hooks'), file: z.string().describe('.claude/settings.json') })).describe("What a repo's own settings would run or allow, with the file each comes from").meta({ id: 'Brings' })
export type Brings = z.output<typeof Brings>

export const UntrustedRepo = z.object({
  id: z.string(),
  folder: z.string(),
  brings: Brings,
  starts: z.array(z.object({ title: z.string(), isAuto: z.boolean().describe('Whether a rule or Dominus started it rather than you'), at: z.number() })).describe('The agents that wait, oldest first'),
}).meta({ id: 'UntrustedRepo' })
export type UntrustedRepo = z.output<typeof UntrustedRepo>

export const NewAgent = z.object({
  isBlank: z.literal(false).optional(),
  folder: filled.describe('Where it starts; ~/ is your home'),
  prompt: filled,
  name: z.string().optional(),
  model: z.enum(ModelChoice).optional(),
  permissionMode: z.enum(Mode).optional(),
  effort: z.enum(EffortChoice).optional(),
  coder: z.enum(['claude', 'antigravity']).optional(),
  inWorktree: z.boolean().optional(),
  skill: z.string().describe('The installed skill it loads first, as Settings names it. Left out, the one in Settings; empty, none').optional(),
  trustFolder: z.boolean().describe("Trust the folder's repo for Claude Code first, then also start the agents that wait for it").optional(),
  images: z.array(image).optional(),
}).meta({ id: 'NewAgent' })

export const TranscriptPage = z.object({ turns: z.array(z.object({ role: z.enum(['user', 'assistant', 'tool']), at: z.number(), text: z.string() })), nextCursor: z.string().nullable() }).meta({ id: 'TranscriptPage' })

const tag = 'Agents'

export const AGENT_API = {
  'POST /v1/agents': {
    id: 'startAgent', scope: 'spawn', tag,
    summary: 'Start a background agent on a task, as New agent does',
    description: "Left-out options take New agent's defaults from Settings. `isBlank` alone starts a session with no task, as New session does: in Settings › General › Default folder, or the home folder when that's empty, on its current branch.",
    body: z.discriminatedUnion('isBlank', [z.object({ isBlank: z.literal(true) }), NewAgent]),
    replies: { 200: RESULT, 202: ACCEPTED },
  },
  'POST /v1/agents/restart-stopped': {
    id: 'restartStoppedAgents', scope: 'spawn', tag,
    summary: 'Restart every stopped background agent',
    body: z.strictObject({ agentIds: z.array(z.string()).describe('Only these, of those still stopped; the ones a question named').optional() }),
    isExact: true,
    replies: { 200: RESULT, 202: ACCEPTED },
  },
  'POST /v1/agents/{agentId}/go': {
    id: 'goToAgent', scope: 'local', tag,
    params: { agentId: "The agent's Claude Code session id" },
    summary: 'Show the agent in the terminal Settings chose',
    description: "It opens a new window of the chosen terminal running the command `GET /v1/agents/{agentId}/terminal` gives, from the terminal's path with an argument list and never through a shell. A terminal that can't start comes back as a failed result saying why.",
    replies: { 200: RESULT },
    refuses: [404],
  },
  'POST /v1/agents/{agentId}/close': {
    id: 'closeAgent', scope: 'act', tag,
    params: { agentId: "The agent's Claude Code session id" },
    summary: "Close an agent's tab or end its background job, as the desktop app's Stop does",
    description: 'Stops it even while it works or needs you, as the user asked for it. Automatic cleanups leave a busy agent alone.',
    isExact: true,
    body: z.strictObject({
      place: z.string().max(80).describe(`The tab in the caller's words ("tab 2"), for the answer's message`).optional(),
      how: z.enum(['tab+job', 'tab', 'job']).describe("What the caller's question said would close. When the agent would now close another way (its tab was parked on a job), 409 changed").optional(),
    }),
    replies: { 200: RESULT },
    refuses: [404, 409],
  },
  'POST /v1/untrusted/{repoId}/trust': {
    id: 'trustRepo', scope: 'spawn', tag,
    summary: 'Trust a repo for Claude Code and start every agent that waits for it',
    description: "Only a repo in the snapshot's untrusted list can be trusted this way. It writes Claude Code's own record of trusted folders.",
    replies: { 200: RESULT, 202: ACCEPTED },
  },
  'DELETE /v1/untrusted/{repoId}': {
    id: 'dismissUntrusted', scope: 'spawn', tag,
    summary: 'Drop the agents that wait for a repo to be trusted',
    description: "The repo stays untrusted. An automatic start of the same agent doesn't ask again until dominusd restarts; one you start does.",
    replies: { 204: { says: 'Dropped' } },
    refuses: [404],
  },
  'POST /v1/agents/{agentId}/restart': {
    id: 'restartAgent', scope: 'spawn', tag,
    params: { agentId: "The agent's Claude Code session id" },
    summary: 'Restart a stopped background agent',
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404, 409],
  },
  'GET /v1/agents/{agentId}/terminal': {
    id: 'getAgentTerminal', scope: 'local', tag,
    dependsOn: [],
    params: { agentId: "The agent's Claude Code session id" },
    summary: "The command a terminal runs to show the agent's live session, or a shell of its own",
    query: z.object({ kind: z.enum(['session', 'shell']).default('session') }),
    description: "`claude attach <job>` for a background agent; for one in a tab, a tmux session grouped with the tab's, so the workspace's own view doesn't move. The desktop runs it in a pty.\n\n`shell` is the agent's own terminal on the tab server, made in its folder if it isn't there, and kept when the view lets go. Closing the agent ends it.",
    replies: { 200: { says: 'The command', schema: z.object({ argv: z.array(z.string()).min(1), cwd: z.string() }) } },
    refuses: [404, 409],
  },
  'GET /v1/agents/{agentId}/transcript': {
    id: 'getAgentTranscript', scope: 'read', tag,
    dependsOn: [],
    params: { agentId: "The agent's Claude Code session id" },
    summary: "An agent's conversation, also a past one's, newest turn first, a page at a time",
    query: z.object({ cursor: z.string().optional().describe('The nextCursor of the page before'), limit: whole(50, 200) }),
    replies: { 200: { says: 'One page', schema: TranscriptPage } },
    refuses: [404],
  },
  'GET /v1/agents/{agentId}/last-message': {
    id: 'getAgentLastMessage', scope: 'read', tag,
    dependsOn: [],
    params: { agentId: "The agent's Claude Code session id" },
    summary: "The newest message, yours or the agent's own, whole and as it was written",
    replies: {
      200: { says: 'The message, or null before the first', schema: z.object({ message: z.object({ who: z.enum(['you', 'agent']), text: z.string() }).nullable() }) },
    },
    refuses: [404],
  },
  'GET /v1/folders': {
    id: 'listFolders', scope: 'read', tag,
    dependsOn: ['recent folders'],
    summary: 'Folders New agent offers, most recent first',
    query: z.object({ q: z.string().optional().describe('Only those whose path holds this, case ignored'), limit: whole(12, 200) }),
    replies: {
      200: { says: 'The folders', schema: z.object({ folders: z.array(z.object({ path: z.string(), isGitRepo: z.boolean(), branch: z.string().nullable().optional() })) }) },
    },
  },
  'GET /v1/folders/check': {
    id: 'checkFolder', scope: 'read', tag,
    dependsOn: [],
    summary: 'Whether a folder New agent was given exists and sits in a git repo',
    query: z.object({ path: z.string().describe('The folder, ~ allowed') }),
    replies: {
      200: { says: 'The folder', schema: z.object({
        path: z.string(),
        exists: z.boolean(),
        isGitRepo: z.boolean().describe('Whether it or a folder above it holds .git'),
        untrusted: z.object({ folder: z.string().describe('The folder to trust: the main repo for a worktree or a subfolder'), brings: Brings }).nullable().describe('Set when Claude Code would refuse to start here until you trust it'),
      }) },
    },
  },
  'GET /v1/folders/inside': {
    id: 'listFoldersInside', scope: 'read', tag,
    dependsOn: [],
    summary: 'The folders directly inside one, by name, for the fields that pick a folder or a file',
    query: z.object({
      path: z.string().describe('The folder, absolute or starting with ~'),
      files: z.enum(['any', 'exec']).optional().describe('Also list the files inside: every file, or only those Dominus can run'),
    }),
    replies: {
      200: { says: 'The folders inside', schema: z.object({
        path: z.string(),
        exists: z.boolean(),
        isReadable: z.boolean(),
        folders: z.array(z.object({
          name: z.string().describe('Hidden folders are included'),
          isRepoRoot: z.boolean().describe('Whether it holds .git itself'),
          hasFolders: z.boolean().describe('Whether it holds a folder, hidden ones left out'),
        })),
        files: z.array(z.object({ name: z.string() })).describe('Only when files is asked for. Hidden files are included').optional(),
      }) },
    },
  },
} as const satisfies Api
