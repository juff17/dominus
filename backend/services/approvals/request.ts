import * as z from 'zod'
import { isRecord } from '../../core/json.ts'
import { t } from '../../core/text.ts'

const HUB_ONLY: ReadonlySet<string> = new Set(['worktree', 'follow'])

export const PrLink = z.string().describe('A GitHub or GitLab PR link').meta({ format: 'uri',example: 'https://gitlab.example.com/acme/api/-/merge_requests/412' }).meta({ id: 'PrLink' })

const sha = z.string().meta({ pattern: '^[0-9a-f]{7,64}$' })
const jobId = z.union([z.string(), z.number()])
const Check = z.object({ name: z.string(), isOk: z.boolean().optional() })

const PipelineLink = z.string().describe('A GitLab pipeline or GitHub Actions run link, for a pipeline outside a PR').meta({ format: 'uri',example: 'https://gitlab.example.com/acme/api/-/pipelines/90211' }).meta({ id: 'PipelineLink' })

const PostedImages = z.array(z.string()).describe('Absolute paths of screenshots and MP4 or WebM videos, shown beside the comment in Approvals. Approving uploads them to the forge and shows them in the comment, where the body places each or at its end. GitHub takes them up to 10 MB and only from someone with write access to the repo. Without it, or on GitHub Enterprise Server, they are only shown to you, and a body that places one is refused. dominusd copies each into its images store, so the agent may delete its own').meta({ id: 'PostedImages' })

const PostedFiles = z.array(z.string()).describe('Absolute paths of other files, such as a log, for a GitLab comment. Approving uploads them and links them in the comment. Refused on GitHub, whose API takes only pictures and videos. A proposal with one always asks. dominusd copies each into its images store').meta({ id: 'PostedFiles' })

const ReplyProposal = z.strictObject({
  kind: z.literal('reply'),
  prUrl: PrLink,
  threadId: z.string().min(1).describe("The comment id from the watcher's [comment] event").meta({ pattern: '^(rc|ic|rv|note):[0-9]+$', example: 'rc:1849302211' }),
  body: z.string().min(1),
  commit: sha.nullable().describe('The commit the reply points to, if any').optional(),
  briefing: z.string().nullable().describe('Why this needs your call, shown above the reply').optional(),
  images: PostedImages.optional(),
  files: PostedFiles.optional(),
}).meta({ id: 'ReplyProposal' })

const PushProposal = z.strictObject({
  kind: z.literal('push'),
  prUrl: PrLink,
  worktree: z.string().describe('Absolute path of the git worktree whose branch is pushed'),
  body: z.string().min(1).describe("The PR's whole new description, in Markdown, set just before the push, also when a rule approves the push. Nothing is pushed when someone edited the description since the proposal. With no commits to push, it alone is updated. Left out, the description stays").optional(),
  checks: z.array(Check).describe('Local checks the agent ran, shown in the push review').optional(),
  commitNotes: z.array(z.object({ sha: sha.min(1), note: z.string() })).describe('A line per commit, shown next to it in the push review').optional(),
  reason: z.enum(['ci', 'review', 'work', '']).default('work').describe('Why it pushes, shown in its title: Fix CI, Address review, or Push, and which rule in Automations it comes under. A rebase is told from git, as Rebase (or Rebase + ... with new commits)'),
  comments: z.array(z.string().min(1).meta({ pattern: '^(rc|ic|rv|note):[0-9]+$' })).max(50).describe('With reason review: the comments these commits address. Their authors are read from the PR, and the strictest of their rules counts. Left out, it goes by every comment rule, and asks when one of them fixes nothing').optional(),
  handoff: z.string().meta({ maxLength: 1200 }).describe("What differs from the session's earlier handoff, and why. Once pushed, the PR's monitor is told it. Never posted").optional(),
  images: z.array(z.string()).meta({ maxItems: 20 }).describe("Absolute paths of screenshots, and MP4 or WebM videos, that show what changed, shown beside the diff. Approving posts them in one comment on the PR, unless you leave them out or GitHub takes none from you. A push an automatic rule or an agent approves posts none. dominusd keeps its own copies. Refused without them, or `noShots`, when the diff touches a file that the base commit's package.json lists under `dominus.shots`").optional(),
  noShots: z.string().min(1).meta({ maxLength: 300 }).describe('Why there are no screenshots: shown to you in their place').optional(),
}).meta({ id: 'PushProposal' })

const OpenProposal = z.strictObject({
  kind: z.literal('open'),
  worktree: z.string().describe('Absolute path of the git worktree whose branch is pushed'),
  title: z.string().min(1).meta({ maxLength: 255 }).describe('The PR title, one line'),
  body: z.string().min(1).describe('The PR description, in Markdown. You may edit it before approving. Refused when it lacks one of the headings Why, What changed, Blast radius and Verification, unless the base commit or the GitLab project has a PR template'),
  images: z.array(z.string()).meta({ maxItems: 20 }).describe("Absolute paths of screenshots, and MP4 or WebM videos, that show what changed, shown beside the diff. Approving uploads them into the description, where `body` places them by file name or at its end, unless you leave them out or GitHub takes none from you. dominusd keeps its own copies. Refused without them, or `noShots`, when the diff touches a file that the base commit's package.json lists under `dominus.shots`").optional(),
  noShots: z.string().min(1).meta({ maxLength: 300 }).describe('Why there are no screenshots: shown to you in their place').optional(),
  handoff: z.string().meta({ maxLength: 4000 }).describe('What the agent that watches the PR should know about the work. Once the PR is open, its monitor starts with it. Never posted. The MCP tool requires it').optional(),
  remote: z.string().default('origin').describe('The remote to push to and open it on'),
  forge: z.enum(['github', 'gitlab']).describe("Only when the remote's host name doesn't say which it is").optional(),
  checks: z.array(Check).describe('Local checks the agent ran, shown in the review').optional(),
}).describe("Push a worktree's branch and open a PR (GitHub or GitLab) for it against the repo's default branch. Refused when the branch already has an open one: propose a push to that instead.").meta({ id: 'OpenProposal' })

const JobProposal = z.strictObject({
  kind: z.enum(['retry', 'manual', 'deploy']),
  prUrl: PrLink.optional(),
  pipelineUrl: PipelineLink.optional(),
  job: z.object({
    id: jobId.describe('The job id, or run:<run id> for a GitHub deployment').meta({ example: '7731902' }),
    name: z.string(),
    stage: z.string().nullable().optional(),
  }),
  reason: z.string().nullable().describe("A retry's reason, shown with it").optional(),
}).describe("A job on a PR (prUrl) or on a pipeline outside one (pipelineUrl): exactly one of the two. On a pipeline, a manual job always asks, and a retry runs without asking while Automations' rule for a flaky job in a watched pipeline is automatic (a second retry of the same job, or one that deploys, asks).").meta({ id: 'JobProposal' })

const MoveProposal = z.strictObject({ kind: z.literal('move'), prUrl: PrLink, onto: sha.describe('The commit to rebase onto') }).meta({ id: 'MoveProposal' })

const beside = {
  context: z.string().nullable().describe('For you only, never posted: why the agent makes the comment, its path:line references and URLs shown as links under it').optional(),
  images: PostedImages.optional(),
  files: PostedFiles.optional(),
}

const CommentProposal = z.strictObject({
  kind: z.literal('comment'),
  prUrl: PrLink,
  path: z.string().describe("The file's path in the PR's diff"),
  line: z.int().min(1),
  side: z.enum(['new', 'old']).default('new'),
  body: z.string().min(1),
  ...beside,
}).meta({ id: 'CommentProposal' })

const GeneralProposal = z.strictObject({
  kind: z.literal('general'),
  prUrl: PrLink,
  body: z.string().min(1),
  ...beside,
}).describe("A review comment on the PR as a whole, for a finding no one line holds, a failed test or a test run's proof. Posted on the PR's conversation (GitHub) or as a PR note (GitLab). Always asks.").meta({ id: 'GeneralProposal' })

export const PostedCommentId = z.string().regex(/^(rc|note):[0-9]+$/, { error: i => `Not a comment id from list_posted_comments: ${String(i.input)}` }).describe("The comment's id, as GET /v1/posted-comments gives it").meta({ example: 'rc:1849302211' }).meta({ id: 'PostedCommentId' })

const DeleteCommentProposal = z.strictObject({
  kind: z.literal('delete'),
  prUrl: PrLink,
  commentId: PostedCommentId,
  context: z.string().min(1).describe('For you only, never posted: why the comment is wrong'),
}).describe('Delete a line comment Dominus posted on a PR. Always asks. Refused, now and again when it is approved, once it has a reply or a reaction or its thread is resolved.').meta({ id: 'DeleteCommentProposal' })

const ResolveCommentProposal = z.strictObject({
  kind: z.literal('resolve'),
  prUrl: PrLink,
  commentId: PostedCommentId,
  body: z.string().min(1).describe('The reply. You may edit it before approving'),
  context: z.string().min(1).describe('For you only, never posted: why the comment no longer applies'),
}).describe('Reply to a line comment Dominus posted on a PR and resolve its thread. Always asks. Refused, now and again when it is approved, once someone else replied or the thread is resolved.').meta({ id: 'ResolveCommentProposal' })

const JiraProposal = z.strictObject({
  kind: z.literal('jira'),
  ticket: z.string().meta({ pattern: '^[A-Z][A-Z0-9]+-[0-9]+$', example: 'ENG-412' }),
  body: z.string().min(1),
  images: z.array(z.string()).describe('Absolute paths of screenshots and MP4 or WebM videos, in order. dominusd copies each into its images store, so the agent may delete its own').optional(),
}).meta({ id: 'JiraProposal' })

const NoticeProposal = z.strictObject({
  kind: z.literal('notice'),
  prUrl: PrLink.optional(),
  pipelineUrl: PipelineLink.optional(),
  category: z.enum(['released', 'setting']),
  job: z.object({ name: z.string(), id: jobId.optional(), url: z.string().meta({ format: 'uri' }).optional(), stage: z.string().optional() }),
  cause: z.string().min(1).meta({ maxLength: 2000 }).describe('The log line that shows the cause'),
  fix: z.string().min(1).meta({ maxLength: 2000 }).describe('What to change and where'),
}).describe('A failed job the agent can neither fix nor retry, for you to read and dismiss: its fix is a code change in merged or released code (released), or not code at all (setting). Nothing runs; it always asks. On a PR (prUrl) or a pipeline (pipelineUrl), exactly one.').meta({ id: 'NoticeProposal' })

export const ProposalRequest = z.discriminatedUnion('kind', [
  ReplyProposal,
  PushProposal,
  OpenProposal,
  JobProposal,
  MoveProposal,
  CommentProposal,
  GeneralProposal,
  DeleteCommentProposal,
  ResolveCommentProposal,
  JiraProposal,
  NoticeProposal,
], { error: ({ input }) => (isRecord(input) && HUB_ONLY.has(String(input.kind)) ? t('desktop.api.hubOnlyKind', { kind: String(input.kind) }) : undefined) }).meta({ id: 'ProposalRequest' })
