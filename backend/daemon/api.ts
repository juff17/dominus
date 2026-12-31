import * as z from 'zod'
import { type Api, filled, flag } from '../server/endpoint.ts'
import { Agent, UntrustedRepo } from '../services/agents/api.ts'
import { PrFamily } from '../services/monitors/api.ts'
import { ProposalSummary } from '../services/approvals/api.ts'
import { Note } from '../services/workspace/api.ts'

const Health = z.object({
  version: z.string().describe('The API number, a whole number. It goes up only when an app from before the change would break'),
  build: z.string().describe("The Dominus release dominusd runs (VERSION at the install's root, such as 2.1.0); the desktop app compares it with its own"),
  code: z.string().describe('The commit it started from, in a git checkout. Empty for an installed release'),
  pid: z.int(),
  agentdAt: z.number().describe('When the agent watch last wrote its state; 0 for never'),
  streams: z.int().describe('Event streams open now'),
  mcpPort: z.int().nullable().describe("The localhost port the MCP server listens on; null while it can't be opened"),
  refused: z.string().describe('Why it can’t open the saved data, so it answers everything else with a 503. Empty when all is well'),
}).meta({ id: 'Health' })

export const Snapshot = z.object({
  at: z.number(),
  agents: z.array(Agent),
  families: z.array(PrFamily).describe('The PRs the listed agents wrote, review or watch, one entry per PR, with every agent on it'),
  counts: z.object({ needs: z.int(), working: z.int(), done: z.int(), idle: z.int(), watching: z.int(), monitors: z.int(), proposals: z.int(), notes: z.int() }),
  proposals: z.array(ProposalSummary),
  handed: z.array(ProposalSummary).describe('Approved and handed back to their sessions, which do them now; not counted'),
  scheduled: z.array(ProposalSummary).describe('Approved, waiting for Dominus to run them once what they wait on is done; not counted').optional(),
  notes: z.array(Note),
  untrusted: z.array(UntrustedRepo).describe("Repos Claude Code doesn't trust yet, with the agents of any kind that wait to start there. Empty for a caller-bound token"),
  stale: z.string().describe("Why the agents may be out of date; empty when they aren't"),
  run: z.string().describe('Which run of dominusd counts: seq starts over with each').optional(),
  seq: z.int().describe('The number of the last change in it').optional(),
  reads: z.array(z.string()).describe('In an event only: the reads that are out of date since the event before').optional(),
  revs: z.record(z.string(), z.string()).describe('For an app from before 0.6: a version of each read, by its path. Goes with the old addresses').optional(),
}).meta({ id: 'Snapshot' })
export type Snapshot = z.output<typeof Snapshot>

const items = <T extends z.ZodType>(item: T) =>
  z
    .union([
      z.object({ all: z.array(item) }),
      z.object({
        set: z.array(item).optional().describe('Added, or in place of the one with the same id'),
        gone: z.array(z.string()).optional().describe('The ids of those removed'),
        order: z.array(z.string()).optional().describe('Every id in order. Left out when the added ones go last and the rest stay in place'),
        n: z.int().describe('How many there are now'),
      }),
    ])
    .optional()
const { agents, families, proposals, handed, scheduled: _scheduled, notes, untrusted, run: _run, seq: _seq, reads: _reads, revs: _revs, ...rest } = Snapshot.shape

const StateChanges = z.object({
  run: z.string(),
  seq: z.int(),
  lists: z.object({ agents: items(agents.element), families: items(families.element), proposals: items(proposals.element), handed: items(handed.element), scheduled: items(handed.element), notes: items(notes.element), untrusted: items(untrusted.element) }),
  rest: z.object(rest).partial().describe('The other fields that changed'),
  reads: z.array(z.string()).describe('The reads now out of date'),
}).meta({ id: 'StateChanges' })

export const OWN_API = {
  'GET /v1/health': {
    id: 'getHealth', scope: 'public', tag: 'State',
    summary: 'Whether dominusd is up, which API version it serves, and which release it runs',
    replies: { 200: { says: 'Up', schema: Health } },
    dependsOn: [],
  },
  'POST /v1/stop': {
    id: 'stop', scope: 'admin', tag: 'State',
    summary: 'Finish what is under way, then stop',
    description: "For the app or the `dominus` command, before it starts another version. From now on dominusd refuses every change with a `503`, and still answers reads. It ends once the changes, the jobs and the approvals it began are done, at most 3 minutes later. The next one can start when nothing answers here any more.",
    body: z.strictObject({ by: z.enum(['app', 'command']).describe('Who asks, for the log') }),
    isExact: true,
    replies: { 202: { says: 'It stops once all is done', schema: z.object({ pid: z.int() }) } },
  },
  'POST /v1/mcp/sessions': {
    id: 'createMcpSession', scope: 'read', tag: 'State',
    summary: "A token for one Claude Code session's calls to the MCP server",
    description: "The plugin's header script (`backend/bin/dominus-mcp-headers`) calls this each time Claude Code connects. The token works only on the MCP server's port, only as the process `Dominus-Caller` names, and only until that process or dominusd ends. The process need not be a session dominusd watches yet: that is checked on each tool call.",
    replies: { 201: { says: 'The token', schema: z.object({ token: z.string(), port: z.int() }) } },
    refuses: [503],
  },
  'GET /v1/snapshot': {
    id: 'getSnapshot', scope: 'read', tag: 'State',
    summary: 'The agents, proposals, notes and counts every screen starts from',
    description: "One read on purpose: the Board, the sidebar counts and Approvals all draw from the same tick. Proposal detail is read from `GET /v1/proposals/{proposalId}`.\n\nA caller-bound token gets every agent and count, but only its own agent's proposals, hand-backs and notes.",
    replies: { 200: { says: 'The snapshot', schema: Snapshot } },
    dependsOn: [],
  },
  'GET /v1/tokens': {
    id: 'listTokens', scope: 'admin', tag: 'State',
    summary: 'The tokens minted for other clients, never their secrets',
    dependsOn: [],
    replies: {
      200: { says: "Each minted token's name and scopes", schema: z.object({ tokens: z.array(z.object({ name: z.string(), scopes: z.array(z.enum(['read', 'act'])), createdAt: z.number() })) }) },
    },
  },
  'POST /v1/tokens': {
    id: 'createToken', scope: 'admin', tag: 'State',
    summary: 'A token for another client, with read and act at most',
    description: "It holds no scope its caller lacks, and never spawn, approve, admin, local or terminal. It's kept, by its hash, until it's revoked, across restarts of dominusd; minting the same name again replaces it.",
    body: z.object({ name: filled.max(80).describe('What the token is for, for the log, and the name it is revoked by'), scopes: z.array(z.enum(['read', 'act'])).min(1) }),
    replies: { 201: { says: 'The token, shown this once', schema: z.object({ token: z.string(), scopes: z.array(z.enum(['read', 'act'])) }) } },
  },
  'DELETE /v1/tokens/{tokenName}': {
    id: 'revokeToken', scope: 'admin', tag: 'State',
    summary: 'Revoke a minted token; its next call is a 401',
    replies: { 204: { says: 'Revoked' } },
    refuses: [404],
  },
  'GET /v1/events': {
    id: 'streamEvents', scope: 'read', tag: 'State',
    summary: 'Server-sent events: what changed in the snapshot, the reads that are out of date, and action results',
    description: "A `text/event-stream`. With `changes=true` the first event is a `snapshot` with a `run` and a `seq`. Each later `changes` event has the next `seq`, and holds only the agents, families, proposals and notes that changed, and in `reads` the paths of the reads that are now out of date, where a part in braces stands for any value. After a missing `seq`, another `run`, or a list whose size isn't `n`, read `GET /v1/snapshot`: it has the `seq` it holds, so changes up to that are skipped and later ones applied. With `api.sendChanges` false in settings.json, every event is a whole `snapshot` with its `seq` and `reads`.\n\nWithout `changes=true` every event is a whole snapshot, as for an app from before 0.6.\n\nAn `actionResult` follows when an action that answered 202 ends. An open stream keeps dominusd up. A caller-bound token is refused (`403 forbidden`): the stream's snapshots are everyone's. It reads its own with `GET /v1/snapshot`.",
    query: z.object({ changes: flag(false).describe('Send only what changed, after the first event') }),
    replies: { 200: { says: 'The stream', types: ['text/event-stream'], events: { snapshot: Snapshot, changes: StateChanges } } },
    dependsOn: [],
  },
  'GET /v1/agents': {
    id: 'listAgents', scope: 'read', tag: 'Agents',
    summary: 'Every agent dominusd knows, live or stopped',
    dependsOn: [],
    replies: { 200: { says: 'The agents', schema: z.object({ agents: z.array(Agent) }) } },
  },
} as const satisfies Api
