import * as z from 'zod'
import { ACCEPTED, type Api, RESULT, filled, whole } from '../../server/endpoint.ts'
import { TranscriptPage } from '../../services/agents/api.ts'
import { ReviewedFlag, ViewedMark } from './marks.ts'
import { LogChoices } from '../../services/logs/api.ts'
import { PrMonitorRequest } from '../../services/monitors/api.ts'
import { JiraLogin } from '../../services/tickets/api.ts'
import { Diagram } from '../../services/workspace/diagrams/api.ts'

const onFlag = {
  body: z.object({ id: filled.describe('The flag, as the file list names it'), reviewed: z.boolean().default(true).describe('false takes the mark off') }),
  replies: { 200: { says: 'Marked', schema: ReviewedFlag } },
  refuses: [404, 409],
} as const
const onPipeline = { scope: 'approve', tag: 'Forge', replies: { 200: RESULT, 202: ACCEPTED }, useInstead: 'POST /v1/pipelines/{pipelineKey}/actions' } as const

export const OLD_API = {
  'POST /v1/sessions': {
    id: 'startSession', scope: 'spawn', tag: 'Agents',
    summary: 'Start a background Claude Code session with no task, as New session does',
    replies: { 200: RESULT, 202: ACCEPTED },
    useInstead: 'POST /v1/agents',
  },
  'POST /v1/agents/{agentId}/seen': {
    id: 'markAgentSeen', scope: 'act', tag: 'Agents',
    params: { agentId: "The agent's Claude Code session id" },
    summary: "Mark a finished agent's reply as read, which moves it from Done to Idle",
    replies: { 204: { says: 'Marked' } },
    refuses: [404],
    useInstead: 'PUT /v1/agents/{agentId}/marks',
  },
  'GET /v1/agents/{agentId}/shell': {
    id: 'getAgentShell', scope: 'local', tag: 'Agents',
    params: { agentId: "The agent's Claude Code session id" },
    summary: "The command a terminal runs to show the agent's own shell",
    replies: { 200: { says: 'The command', schema: z.object({ argv: z.array(z.string()).min(1), cwd: z.string() }) } },
    refuses: [404, 409],
    useInstead: 'GET /v1/agents/{agentId}/terminal',
  },
  'PUT /v1/agents/{agentId}/changes/viewed': {
    id: 'markAgentChangeViewed', scope: 'act', tag: 'Agents',
    params: { agentId: "The agent's Claude Code session id" },
    summary: 'Mark changed files Viewed, or not, as they are now',
    body: z.object({
      path: z.string().describe('The file, as the list names it. Give path or paths').optional(),
      paths: z.array(z.string()).min(1).describe('Several files, as the list names them').optional(),
      viewed: z.boolean().default(true).describe('false takes the mark off'),
      base: z.string().describe("The base the list was read against: work, branch or a commit's id").optional(),
    }),
    replies: { 200: { says: 'Marked, named as the request named them', schema: ViewedMark } },
    refuses: [404],
    useInstead: 'PUT /v1/agents/{agentId}/marks',
  },
  'PUT /v1/agents/{agentId}/flags/reviewed': {
    id: 'markAgentFlagReviewed', scope: 'act', tag: 'Agents',
    params: { agentId: "The agent's Claude Code session id" },
    summary: "Mark one of the agent's review flags reviewed, or not",
    ...onFlag,
    useInstead: 'PUT /v1/agents/{agentId}/marks',
  },
  'PUT /v1/proposals/{proposalId}/viewed': {
    id: 'markProposalFileViewed', scope: 'act', tag: 'Proposals',
    summary: "Mark a push's files Viewed, or not, as they are at the push's head",
    body: z.object({
      path: z.string().describe("The file, as the push's file list names it. Give path or paths").optional(),
      paths: z.array(z.string()).min(1).describe("Several files, as the push's file list names them").optional(),
      viewed: z.boolean().default(true).describe('false takes the mark off'),
    }),
    replies: { 200: { says: 'Marked, named as the request named them', schema: ViewedMark } },
    refuses: [404, 409],
    useInstead: 'PUT /v1/proposals/{proposalId}/marks',
  },
  'PUT /v1/proposals/{proposalId}/flags/reviewed': {
    id: 'markProposalFlagReviewed', scope: 'act', tag: 'Proposals',
    summary: "Mark one of a push's review flags reviewed, or not",
    ...onFlag,
    useInstead: 'PUT /v1/proposals/{proposalId}/marks',
  },
  'GET /v1/history/{agentId}/transcript': {
    id: 'getHistoryTranscript', scope: 'read', tag: 'History',
    params: { agentId: "The agent's Claude Code session id" },
    summary: "A past agent's conversation, newest turn first, a page at a time",
    query: z.object({ cursor: z.string().optional().describe('The nextCursor of the page before'), limit: whole(50, 200) }),
    replies: { 200: { says: 'One page', schema: TranscriptPage } },
    refuses: [404, 409],
    useInstead: 'GET /v1/agents/{agentId}/transcript',
  },
  'GET /v1/agents/{agentId}/diagrams': {
    id: 'listAgentDiagrams', scope: 'read', tag: 'Media',
    params: { agentId: "The agent's Claude Code session id" },
    summary: 'The diagrams the agent drew, also after its session closed',
    replies: { 200: { says: 'The diagrams', schema: z.object({ diagrams: z.array(Diagram) }) } },
    refuses: [404],
    useInstead: 'GET /v1/diagrams',
  },
  'POST /v1/monitors/pr': {
    id: 'startPrMonitors', scope: 'spawn', tag: 'Monitors',
    summary: 'Babysit one or more PRs from the list',
    body: PrMonitorRequest,
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404, 409],
    useInstead: 'POST /v1/monitors',
  },
  'POST /v1/monitors/pipeline': {
    id: 'watchPipeline', scope: 'spawn', tag: 'Monitors',
    summary: 'Watch a pipeline by its link, or host/project@ref',
    body: z.object({ target: filled }),
    replies: { 200: RESULT, 202: ACCEPTED },
    useInstead: 'POST /v1/monitors',
  },
  'POST /v1/pipelines/{pipelineKey}/jobs/{jobId}/retry': {
    id: 'retryJob',
    ...onPipeline,
    summary: 'Run a job again',
    refuses: [404, 502],
  },
  'POST /v1/pipelines/{pipelineKey}/jobs/{jobId}/cancel': {
    id: 'cancelJob',
    ...onPipeline,
    summary: 'Cancel a running GitLab job',
    refuses: [404, 502],
  },
  'POST /v1/pipelines/{pipelineKey}/retry': {
    id: 'retryPipeline',
    ...onPipeline,
    summary: 'Retry every failed job of a pipeline',
    refuses: [404, 502],
  },
  'POST /v1/pipelines/{pipelineKey}/cancel': {
    id: 'cancelPipeline',
    ...onPipeline,
    summary: 'Cancel a pipeline or a run',
    refuses: [404],
  },
  'POST /v1/pipelines/{pipelineKey}/gates/{gateKey}/run': {
    id: 'runGate',
    ...onPipeline,
    summary: 'Run a manual job, or approve a waiting deployment',
    refuses: [404],
  },
  'POST /v1/pipelines/{pipelineKey}/dismiss': {
    id: 'dismissPipeline', scope: 'act', tag: 'Forge',
    summary: 'Leave a pipeline out of the list while its host still lists it',
    replies: { 204: { says: 'Dismissed' } },
    refuses: [404],
    useInstead: 'PUT /v1/pipelines/{pipelineKey}/marks',
  },
  'DELETE /v1/pipelines/{pipelineKey}/dismiss': {
    id: 'undismissPipeline', scope: 'act', tag: 'Forge',
    summary: 'Put a dismissed pipeline back in the list',
    replies: { 204: { says: 'Back in the list' } },
    useInstead: 'PUT /v1/pipelines/{pipelineKey}/marks',
  },
  'POST /v1/jira/keyring': {
    id: 'moveJiraToken', scope: 'admin', tag: 'Tickets',
    summary: 'Move the Jira token from .env to the system keyring',
    replies: { 200: { says: 'The login after the move', schema: JiraLogin } },
    refuses: [409],
    useInstead: 'PUT /v1/jira',
  },
  'GET /v1/logs/places': {
    id: 'listLogPlaces', scope: 'read', tag: 'Logs',
    summary: 'What is inside one level of the path to a log',
    query: z.object({ path: z.string().optional() }),
    replies: { 200: { says: 'The level', schema: LogChoices } },
    refuses: [422],
    useInstead: 'GET /v1/logs/status',
  },
  'POST /v1/tickets/drafts/{draftId}/seen': {
    id: 'seeTicketDraft', scope: 'act', tag: 'Tickets',
    summary: 'You opened the draft, so it no longer counts on the Tickets badge',
    replies: { 204: { says: 'Seen' } },
    refuses: [404],
    useInstead: 'PUT /v1/tickets/drafts/{draftId}/marks',
  },
  'POST /v1/untrusted/{repoId}/dismiss': {
    id: 'dismissUntrustedRepo', scope: 'spawn', tag: 'Agents',
    summary: 'Drop the agents that wait for a repo to be trusted',
    replies: { 204: { says: 'Dropped' } },
    refuses: [404],
    useInstead: 'DELETE /v1/untrusted/{repoId}',
  },
} as const satisfies Api
