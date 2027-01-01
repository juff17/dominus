import * as z from 'zod'
import { FollowUntil } from '../../settings/automations.ts'
import { type Api, filled } from '../../server/endpoint.ts'

const Pr = filled.describe('host/project#number, or host/project/pipelines/id for a pipeline')
const tag = 'Watchers'

export const WATCHED_API = {
  'GET /v1/watched/outcomes': {
    id: 'listOutcomes', scope: 'local', tag,
    dependsOn: [],
    summary: "What became of a session's proposals about one PR, for its watcher to tell",
    description: 'An outcome is listed until the watcher says it told it, so one that stops in between tells it when it starts again.',
    query: z.object({ pr: Pr, session: filled }),
    replies: {
      200: { says: 'The outcomes not told yet', schema: z.object({
        outcomes: z.array(z.object({
          id: z.string().describe("The proposal's id"),
          seen: z.string().describe('Names this outcome, to give back once it is told'),
          text: z.string(),
          ran: z.boolean().describe('Something went out, so the PR is worth reading again'),
          follows: z.boolean().optional().describe('The answer to whether the watch goes on after the merge'),
          isUnreadable: z.literal(true).optional().describe('The proposal lacks what its outcome needs. It stays until it is withdrawn'),
        })),
        isRetryScheduled: z.boolean().describe("Dominus retries a job of it once its run has ended, so that run isn't over yet"),
      }) },
    },
  },
  'POST /v1/watched/outcomes/told': {
    id: 'tellOutcome', scope: 'local', tag,
    summary: 'Say that an outcome was told',
    description: 'A settled proposal then goes. One that failed and can be tried again, or that waits for its time, stays.',
    isExact: true,
    body: z.strictObject({ id: filled, seen: filled }),
    replies: { 200: { says: 'Whether it was still that outcome', schema: z.object({ isTold: z.boolean() }) } },
  },
  'POST /v1/watched/withdraw': {
    id: 'withdrawWatched', scope: 'local', tag,
    summary: "Withdraw what no longer matters about a watcher's PR",
    description: 'One being approved right now stays.',
    isExact: true,
    body: z.discriminatedUnion('what', [
      z.strictObject({ what: z.literal('everything'), pr: Pr }),
      z.strictObject({ what: z.literal('follow'), pr: Pr }),
      z.strictObject({ what: z.literal('older'), pr: Pr, head: filled.describe("The PR's head now. Job approvals for another commit go") }),
      z.strictObject({ what: z.literal('question'), proposalId: filled }),
    ]),
    replies: { 200: { says: 'The proposals that went', schema: z.object({ gone: z.array(z.string()) }) } },
  },
  'POST /v1/watched/follow': {
    id: 'proposeFollow', scope: 'local', tag,
    summary: 'Ask the user whether a watch goes on after its PR merged',
    isExact: true,
    body: z.strictObject({
      prUrl: filled,
      branch: z.string(),
      base: filled,
      sha: filled,
      until: z.enum(FollowUntil),
      session: filled,
      pane: z.string(),
      tmux: z.string(),
    }),
    replies: { 201: { says: 'Asked', schema: z.object({ id: z.string() }) } },
    refuses: [409],
  },
} as const satisfies Api
