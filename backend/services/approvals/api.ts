import * as z from 'zod'
import { ACCEPTED, type Api, RESULT, flag, whole } from '../../server/endpoint.ts'
import { PostedCommentId, ProposalRequest, PrLink } from './request.ts'
import { Diff, FileMarks, oneMark } from './diffs/api.ts'

const PostedComment = z.object({
  id: PostedCommentId,
  path: z.string(),
  line: z.int().nullable(),
  body: z.string(),
  url: z.string(),
  isResolved: z.boolean(),
  reactions: z.int(),
  replies: z.array(z.object({ author: z.string(), body: z.string(), isMine: z.boolean().describe('Written by the account Dominus posts as') })),
  canDelete: z.boolean().describe('No reply, no reaction, and the thread is open'),
  canResolve: z.boolean().describe('Nobody else replied, and the thread is open'),
}).meta({ id: 'PostedComment' })

const ProposalKind = z.string().describe('approval.py may write a kind not listed here.').meta({ examples: ['push','open','reply','comment','general','delete','resolve','jira','manual','deploy','retry','move','notice','follow'] }).meta({ id: 'ProposalKind' })

const ProposalCreated = z.object({
  id: z.string().meta({ example: '1764851200000-reply-a3f9c1' }),
  kind: ProposalKind,
  status: z.enum(['pending']).describe('Always pending when created. Its outcome is read with GET /v1/proposals/{proposalId}'),
  policy: z.enum(['ask', 'agent', 'auto']).describe('What its rule in Automations said. `agent` means the calling agent may self-approve it. `auto` means dominusd has already started approving it'),
  title: z.string(),
  replaced: z.string().nullable().describe('The id of the older proposal this one replaced').optional(),
}).meta({ id: 'ProposalCreated' })

export const Work = z.object({
  repo: z.string(),
  forge: z.string(),
  mr: z.object({ ref: z.string(), title: z.string(), url: z.string() }).nullable(),
  ticket: z.string(),
  branch: z.string(),
  base: z.string(),
  worktree: z.string(),
  agent: z.string().describe('The title of the session that proposed it'),
}).describe("What a proposal is part of. A field is '' when it isn't known or doesn't apply").meta({ id: 'Work' })
export type Work = z.output<typeof Work>

export const ProposalSummary = z.object({
  id: z.string(),
  kind: ProposalKind,
  status: z.enum(['pending', 'failed', 'done', 'rejected', 'handed', 'scheduled']),
  at: z.number(),
  title: z.string().describe('The headline in one line: "subject · action: detail"'),
  headline: z.object({ subject: z.string(), action: z.string(), detail: z.string(), ref: z.string() }).nullable().describe("The title in parts. subject is the ticket key in the branch's name, else the branch, else the PR; action says what it does (a push's says why: Rebase, Fix CI, Address review, Push); ref is the PR's (#3, !128), '' for a Jira ticket. Null on a proposal made before headlines."),
  about: z.object({ ref: z.string(), title: z.string() }).describe("What it is about, shown as its heading with the action under it. ref is the PR's (#3, !128) or the ticket's key, '' when it has neither, such as a new PR, a pipeline on a branch or a worktree. title is the PR's or the ticket's, else the branch it pushes, and '' when the forge or Jira couldn't be read and there is no branch."),
  preview: z.string().describe("The start of the text it would post on one line, else why it asks, cut to 200 characters. '' for neither"),
  agentId: z.string().nullable(),
  isRunning: z.boolean(),
  isEditable: z.boolean().describe('Its text may be changed before approving'),
  isOnApprovals: z.boolean().describe('Waits in Approvals, and is counted in `counts.proposals`; false for a kind only Monitors shows'),
  canAlways: z.boolean().describe('Approve always is offered'),
  result: z.object({ isOk: z.boolean(), message: z.string(), at: z.number() }).nullable(),
  isUntold: z.literal(true).describe("Handed back, but its session is gone, stopped or couldn't be reached, so it doesn't know; left out otherwise").optional(),
  work: Work,
}).meta({ id: 'ProposalSummary' })
export type ProposalSummary = z.output<typeof ProposalSummary>

export const SettledApproval = z.object({
  id: z.string().describe("The proposal's id. Two entries share it when it failed and was tried again"),
  kind: ProposalKind,
  outcome: z.enum(['done', 'rejected', 'failed', 'handed']),
  by: z.enum(['user', 'auto', 'agent']).describe('Who settled it: you, a setting, or the agent itself where a setting allows that'),
  proposedAt: z.number(),
  settledAt: z.number(),
  title: z.string(),
  message: z.string().describe('What came of it, or why it failed'),
  url: z.string().describe("The PR, comment or thread it's about, '' for none"),
  body: z.string().describe('The text it posted or wanted to post'),
  postedBody: z.string().describe('A line comment as the forge got it, when adding its pictures or files changed the text').optional(),
  isEdited: z.boolean().describe('You changed the text before approving it'),
  thread: z.object({ author: z.string(), where: z.string(), body: z.string() }).nullable(),
  commits: z.array(z.object({ sha: z.string(), subject: z.string(), added: z.int(), removed: z.int(), isDropped: z.boolean().describe('You left it out when you approved the push') })),
  agentId: z.string().nullable().describe('The session that proposed it'),
  work: Work.describe('The work it belongs to, with the names as they were when it settled'),
}).meta({ id: 'SettledApproval' })
export type SettledApproval = z.output<typeof SettledApproval>

const PushedCommit = z.object({ sha: z.string(), subject: z.string().optional(), note: z.string().optional(), added: z.int().optional(), removed: z.int().optional() })
export const Proposal = ProposalSummary.extend({
  pr: z.looseObject({ url: z.string().optional(), host: z.string().optional(), project: z.string().optional(), forge: z.string().optional(), repo: z.string().optional(), ref: z.string().optional(), title: z.string().optional(), number: z.union([z.string(), z.number()]).optional(), isPipeline: z.boolean().optional() }).nullable(),
  body: z.string().nullable(),
  bodyWas: z.string().nullable().describe("The PR's description when a push that replaces it with `body` was proposed"),
  briefing: z.string().nullable(),
  thread: z.looseObject({ url: z.string().optional(), where: z.string().optional(), id: z.union([z.string(), z.number()]).optional(), author: z.string().optional(), body: z.string().optional() }).nullable(),
  comment: z.object({
      path: z.string(),
      line: z.int(),
      side: z.string().describe('RIGHT for the new file, LEFT for the old one').optional(),
      sha: z.string().describe('The commit it is pinned to').optional(),
      refs: z.record(z.string(), z.string()).describe("GitLab only: the diff's base, start and head commits").optional(),
      old_path: z.string().describe('GitLab only').optional(),
      new_path: z.string().describe('GitLab only').optional(),
      lines: z.array(z.int()).describe("GitLab only: the line's numbers in the old and new file, when the change kept it").optional(),
      url: z.string().nullable().describe("The comment's line in the PR's diff on the web (its file, for a GitLab line the change added or removed)").optional(),
      around: z.array(z.object({
        old: z.int().nullable(),
        new: z.int().nullable(),
        kind: z.enum(['add', 'del', '']),
        text: z.string(),
        at: z.boolean().describe("The comment's own line").optional(),
      })).describe('The diff lines around the comment, up to three either side within its hunk, as read when it was proposed; absent when they could not be read').optional(),
    }).nullable().describe("A review comment's place in the diff, as it was proposed"),
  context: z.string().nullable().describe("A comment's reason, for you only: never posted"),
  alwaysPlaces: z.array(z.string()).describe('The rules Approve always sets to automatic, as Automations › GitHub › Fix review comments (alice); empty when it has no always'),
  push: z.object({
      local: z.string(),
      branch: z.string(),
      remote: z.string().describe("The remote it pushes to (a fork's, for a fork PR); empty when the proposal names none"),
      command: z.string().describe('The git push approval.py runs, word for word; empty when the proposal names none'),
      worktree: z.string(),
      lease: z.string(),
      head: z.string(),
      commits: z.array(PushedCommit),
      removes: z.array(PushedCommit).describe('Commits on the remote branch that the push takes off it'),
      checks: z.array(z.object({ ok: z.boolean(), name: z.string() })),
    }).nullable(),
  open: z.object({ title: z.string(), base: z.string(), from: z.string() }).nullable().describe("An open's PR, whose push is in `push`. Its diff starts at `from`, where the branch left `base`"),
  job: z.looseObject({ id: z.union([z.string(), z.number()]).optional(), name: z.string().optional(), stage: z.string().optional(), reason: z.string().optional(), url: z.string().optional() }).nullable(),
  notice: z.object({ category: z.string().describe('released, setting, or empty'), cause: z.string(), fix: z.string() }).nullable().describe("A notice's, which is only dismissed"),
  onto: z.string().nullable(),
  images: z.array(z.string()).describe("The proposal's screenshots and videos, as the paths of dominusd's copies. Approving a Jira comment attaches them in this order, and a PR comment, a reply, a push or a new PR uploads them unless `isShownOnly` or `isSkippingImages`. Each is served by `GET /v1/proposals/{proposalId}/images/{n}`"),
  files: z.array(z.string()).describe("The other files approving a GitLab comment or reply uploads, as the paths of dominusd's copies. Each is served by `GET /v1/proposals/{proposalId}/files/{n}`"),
  isShownOnly: z.boolean().describe('GitHub takes no pictures from you on this repo, so the comment, push or PR goes out without its `images`'),
  isSkippingImages: z.boolean().describe('You left the screenshots out when you last approved this push or new PR'),
  noShots: z.string().nullable().describe('Why a push or a new PR that touches the UI has no screenshots'),
}).meta({ id: 'Proposal' })
export type Proposal = z.output<typeof Proposal>

const tag = 'Proposals'

export const APPROVAL_API = {
  'GET /v1/proposals': {
    id: 'listProposals', scope: 'read', tag,
    dependsOn: ['approvals'],
    summary: 'Proposals waiting for you, those that failed, and those handed back',
    description: "A caller-bound token gets only its own agent's proposals and hand-backs.",
    replies: {
      200: { says: 'The proposals, newest first', schema: z.object({
        proposals: z.array(ProposalSummary),
        handed: z.array(ProposalSummary).describe('Approved and handed back to their sessions, which do them now (status handed). They wait on the session, not on you, and can only be dismissed.'),
        scheduled: z.array(ProposalSummary).describe('Approved, and Dominus runs them by itself once what they wait on is done (status scheduled), such as a GitHub retry whose run is still going. Reject one to cancel it.').optional(),
      }) },
    },
  },
  'POST /v1/proposals': {
    id: 'createProposal', scope: 'propose', tag,
    summary: 'Propose an action that goes out under your name',
    description: "dominusd checks the kind's fields, gathers what the action will run (for a push: the commits, the lease and the remote head, from `worktree`), and writes the proposal file. With Settings' approvals.flags on, an `open` or a `push` is refused (`409 flags-needed`) until the agent's last `PUT /v1/flags` covers every file of `worktree`'s diff as it is now. It replaces an older proposal by the same agent about the same thing (same PR or ticket, same kind, same comment or job), unless that one is being approved right now (`409 running`).\n\nWhat happens next follows the rule in Automations it comes under (`policy` in the response), the strictest when there are several:\n- `ask`: it waits in the desktop app's Approvals.\n- `agent`: it waits as with `ask`, and the proposing agent may also approve it itself with `POST /v1/proposals/{proposalId}/self-approve`.\n- `auto`: dominusd approves it at once, as if you had.\n- `off`: no rule is on for it, so it's refused (`422 kind-off`).\n\n`deploy`, and a `manual` job whose name or stage says deploy, release or prod, always ask, whatever the rules say.",
    body: ProposalRequest,
    replies: { 201: { says: "Proposed. `Location` is the proposal's `GET /v1/proposals/{proposalId}`", location: 'Where to read it', schema: ProposalCreated } },
    refuses: [409],
  },
  'GET /v1/approval-history': {
    id: 'listApprovalHistory', scope: 'read', tag,
    dependsOn: ['approval history'],
    summary: 'What was approved, rejected, failed or handed back, newest first',
    description: "One entry each time a proposal settles, so one that failed and was tried again has two. Kept for good, with the names of its PR, ticket, branch and agent as they were then. A proposal its agent withdrew or replaced, and a notice, leave no entry. A caller-bound token gets only its own agent's.",
    query: z.object({
      q: z.string().optional().describe('Only those whose title, result, text, commits, repo, PR, ticket, branch or agent holds this, case ignored, or whose id is this'),
      limit: whole(500, 5000),
      whole: flag(false).describe('Past the limit, also give the older ones for the same PR, branch, ticket or agent as one within it, so no piece of work is cut'),
      before: z.string().regex(/^.+:[0-9.-]+$/, 'must be an entry, as id:settledAt').optional().describe('The next page: only those older than this entry, given as its `id`, a colon and its `settledAt`. `total` still counts them all'),
    }),
    replies: {
      200: { says: 'The settled approvals', schema: z.object({ approvals: z.array(SettledApproval), total: z.int().describe('How many match, before the limit') }) },
    },
  },
  'GET /v1/posted-comments': {
    id: 'listPostedComments', scope: 'read', tag,
    dependsOn: [],
    summary: 'The line comments Dominus posted on a PR, as they are on the forge now',
    description: "Those the approval history holds, whichever session proposed them. A comment is matched by its author and text: one edited on the forge since is the user's now, and left out.",
    query: z.object({ prUrl: PrLink }),
    replies: { 200: { says: 'The comments', schema: z.object({ comments: z.array(PostedComment) }) } },
  },
  'GET /v1/proposals/{proposalId}': {
    id: 'getProposal', scope: 'read', tag,
    dependsOn: ['approvals/{proposalId}'],
    summary: 'A proposal whole, settled ones too',
    description: "A caller-bound token gets 404 for another agent's proposal, as if it didn't exist. An open that's still waiting lists its commits past the base as the worktree's `<remote>/<base>` is now, not as it was when it was proposed: once the base has commits the branch was built on, they leave the list (and the diff), as they leave the PR.",
    replies: { 200: { says: 'The proposal', schema: Proposal } },
    refuses: [404],
  },
  'DELETE /v1/proposals/{proposalId}': {
    id: 'dismissProposal', scope: 'approve', tag,
    summary: 'Dismiss a proposal, pending, failed or handed back, without telling its agent',
    replies: { 204: { says: 'Dismissed' } },
    refuses: [404, 409],
  },
  'GET /v1/proposals/{proposalId}/diff': {
    id: 'getProposalDiff', scope: 'read', tag,
    dependsOn: ['approvals/{proposalId}', 'flags', 'marks'],
    summary: 'What a push or an open would push, whole or one commit',
    description: "The whole push's file list, with neither commit nor path, says of each file whether it's marked Viewed in the proposing agent's Changes marks as it is at the push's head (`PUT /v1/proposals/{proposalId}/marks`).",
    query: z.object({
      commit: z.string().optional().describe("One commit's sha; left out, the whole push"),
      path: z.string().optional().describe("One file's diff (its old path too, for a rename); left out, every file's. The file list is always whole"),
      full: flag(false).describe('With path, the whole file as context: what its code is colored from'),
    }),
    replies: { 200: { says: 'The diff', schema: Diff } },
    refuses: [404],
  },
  'PUT /v1/proposals/{proposalId}/marks': {
    id: 'markProposal', scope: 'act', tag: 'Proposals',
    summary: "Mark a push's files as viewed, or one of its flags as reviewed",
    description: "One kind of mark at a time. They are the proposing agent's own marks (`PUT /v1/agents/{agentId}/marks`), so they show in its Changes tab too. Only files the push changes can be viewed, and only while the worktree still holds them as the push's head does (409 once one has changed since).",
    body: oneMark(FileMarks),
    replies: { 204: { says: 'Marked: all of the files, or none' } },
    refuses: [404, 409],
  },
  'GET /v1/proposals/{proposalId}/images/{n}': {
    id: 'getProposalImage', scope: 'read', tag,
    dependsOn: [],
    params: { n: "Its place in the proposal's images, from 0" },
    summary: "One of a proposal's screenshots or videos",
    description: "The `n`-th of the proposal's `images`, counted from 0 in the order they are attached: the copy dominusd keeps under `images/proposals/` of its state folder, which is what approving a Jira or PR comment uploads. A path in the proposal outside that folder, or a file that isn't a PNG, JPEG, GIF or WebP picture or an MP4 or WebM video, is a 404, as is a proposal that has settled (its copies go with it).",
    replies: { 200: { says: 'The screenshot or video', types: ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'video/webm'] } },
    refuses: [404],
  },
  'GET /v1/proposals/{proposalId}/files/{n}': {
    id: 'getProposalFile', scope: 'read', tag,
    dependsOn: [],
    params: { n: "Its place in the proposal's files, from 0" },
    summary: "One of a proposal's attached files, to read before approving",
    description: "The `n`-th of the proposal's `files`, counted from 0: the copy dominusd keeps, which is what approving uploads. A path outside its images store is a 404, as is a proposal that has settled.",
    replies: {
      200: { says: 'The file', schema: z.object({
        name: z.string(),
        bytes: z.int(),
        text: z.string().nullable().describe('Its first 200,000 bytes, or null when it isn’t text'),
        isCut: z.boolean().describe('Whether the file has more text than this'),
      }) },
    },
    refuses: [404],
  },
  'POST /v1/proposals/{proposalId}/withdraw': {
    id: 'withdrawProposal', scope: 'propose', tag,
    summary: "Withdraw your own proposal, or take a hand-back once it's done",
    description: 'Removes a pending, failed or handed proposal the calling agent made. Nothing is sent. A hand-back is withdrawn once the session has done what it was handed (the reviewer posted its Jira comment).',
    replies: { 204: { says: 'Withdrawn' } },
    refuses: [404, 409],
  },
  'POST /v1/proposals/{proposalId}/self-approve': {
    id: 'selfApproveProposal', scope: 'propose', tag,
    summary: 'Approve your own proposal, where you allow it for its kind',
    description: 'Only with a caller-bound token, only for a proposal the calling agent made, and only while its rule in Automations says `agent` (read at call time). Runs exactly what the file holds through the same path as `approveProposal` (lock, running marker, 180 s deadline, lease), with no edits, no trimming and no "always". The file records `approved_by: agent`. `deploy`, and a `manual` job named or staged for deploy, release or prod, are always refused.',
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404, 409],
  },
  'POST /v1/proposals/{proposalId}/approve': {
    id: 'approveProposal', scope: 'approve', tag,
    summary: 'Approve a proposal, edited or trimmed, and maybe always',
    description: "`body` replaces an editable proposal's text (a reply, a comment). `images` adds pictures you pasted into a PR comment, reply or general comment, as the paths `POST /v1/images?for=comment` gave, each named in `body` by its file name. `dropImages` takes out ones an earlier try that failed had added. `skipImages` leaves a push's or a new PR's screenshots out of what is posted. `drop` leaves those commits out of a push. `always` approves this kind from now on, as the Approve always button does.\n\ndominusd runs the kind's action itself (`backend/services/approvals/`). A proposal a Python skill's approval.py wrote (it names a `script`) is still settled by that script, until stage 7 of the Dominus MCP spec.",
    isExact: true,
    body: z.strictObject({
      body: z.string().optional(),
      images: z.array(z.string()).max(20).optional(),
      dropImages: z.array(z.string()).max(20).optional(),
      drop: z.array(z.string()).optional(),
      skipImages: z.boolean().optional(),
      always: z.boolean().default(false),
    }),
    replies: { 200: RESULT, 202: ACCEPTED },
    refuses: [404, 409],
  },
  'POST /v1/proposals/{proposalId}/reject': {
    id: 'rejectProposal', scope: 'approve', tag,
    summary: 'Turn a proposal down, or cancel a scheduled one before it runs; its agent hears of it',
    replies: { 200: RESULT },
    refuses: [404, 409],
  },
} as const satisfies Api
