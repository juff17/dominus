import * as z from 'zod'
import { ACCEPTED, type Api, RESULT, whole } from '../../server/endpoint.ts'
import { AgentPr, PastMonitor } from './api.ts'

export const PastAgent = z.object({
  id: z.string().describe('The Claude Code session id'),
  jobId: z.string(),
  title: z.string(),
  repo: z.string(),
  worktree: z.string().describe("The worktree folder's name, or empty"),
  branch: z.string().describe('The git branch its transcript last named, or empty'),
  ticket: z.string().describe('The ticket key it was started on, or empty'),
  cwd: z.string(),
  prompt: z.string(),
  startedAt: z.number(),
  endedAt: z.number().describe('When its transcript last changed'),
  how: z.enum(['finished', 'closed', 'failed']),
  kind: z.enum(['agent', 'monitor', 'drafter']).describe('monitor for a PR, pipeline or log watcher, drafter for a ticket draft writer, agent for the rest'),
  role: z.enum(['worker', 'reviewer', 'writer', 'todo', 'new', 'monitor', 'logs']).nullable().describe('What it was started to do, kept after its job is gone, or null when it had none'),
  coder: z.enum(['antigravity']).describe("The coding agent it ran, when that isn't Claude Code; left out for Claude Code").optional(),
  hasFolder: z.boolean().describe('Whether its folder still exists'),
}).meta({ id: 'PastAgent' })
export type PastAgent = z.output<typeof PastAgent>

const tag = 'History'

export const HISTORY_API = {
  'GET /v1/history': {
    id: 'listHistory', scope: 'read', tag,
    dependsOn: ['history'],
    summary: 'Past background agents, newest end first',
    description: 'Every background agent Dominus has listed that finished, was closed or failed and is off the board, while its transcript still exists. Kept across restarts. Entries removed from History are left out.',
    query: z.object({
      q: z.string().optional().describe('Only those whose title, repo, worktree, branch or ticket holds this, case ignored'),
      limit: whole(200, 5000),
      ids: z.string().optional().describe('Only these agents, their ids split by commas, 50 at most. Monitors and drafters are always included'),
      helpers: z.enum(['1']).optional().describe('1 includes monitors and ticket drafters, which are left out by default'),
    }),
    replies: {
      200: { says: 'The past agents', schema: z.object({
        agents: z.array(PastAgent),
        total: z.int().describe('How many match, before the limit'),
        helpers: z.int().describe('How many monitors and ticket drafters match, whether or not they are included'),
      }) },
    },
  },
  'DELETE /v1/history/{agentId}': {
    id: 'removeFromHistory', scope: 'act', tag,
    params: { agentId: "The agent's Claude Code session id" },
    summary: 'Hide a past agent from History; its transcript stays on disk',
    replies: { 204: { says: 'Removed' } },
    refuses: [404, 409],
  },
  'GET /v1/history/{agentId}/links': {
    id: 'getHistoryLinks', scope: 'read', tag,
    dependsOn: ['past links'],
    params: { agentId: "The agent's Claude Code session id" },
    summary: 'The PRs, tickets and monitors a past agent was linked to',
    description: 'PRs: the open ones on its branch, the ones it opened or pushed to through Approvals, and the ones kept with the ticket it worked on, so a merged PR stays listed. Tickets: the one it was started on, then the others it was linked to. Monitors: the ones it ran that watched something other than a PR. Dominus saves all three while the agent runs, and reopening it brings them back.',
    replies: {
      200: { says: 'Its links', schema: z.object({
        prs: z.array(AgentPr),
        monitors: z.array(PastMonitor),
        tickets: z.array(z.object({ key: z.string(), url: z.string().nullable().describe("The ticket's page, null when .env names no site") })),
      }) },
    },
    refuses: [404, 409],
  },
  'POST /v1/history/{agentId}/reopen': {
    id: 'reopenAgent', scope: 'spawn', tag,
    params: { agentId: "The agent's Claude Code session id" },
    summary: "Resume a past agent's session in the background",
    description: "Runs `claude --bg --resume <session>` with the settings a new task gets, so the conversation carries on and the agent shows on the board. `same` uses its own folder and is refused (409 folder-gone) when that folder is gone. `new` makes a worktree first: where the old one was, on its old branch (or from origin's default branch when that is gone too), or beside it on a new branch from its tip when the old one still exists. It is refused (409 no-worktree) for an agent that didn't run in a worktree.",
    body: z.object({ where: z.enum(['same', 'new']).default('same') }),
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404, 409],
  },
} as const satisfies Api
