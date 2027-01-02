import * as z from 'zod'
import { jsonSchema, type Api, filled, flag } from '../../../server/endpoint.ts'

export const FileReview = z.object({
  isChecked: z.boolean().describe("The agent's last check saw the file as it is now; false when it is new or changed since, or there was no check. A push's file that came in from the base branch counts as seen"),
  flags: z.array(z.object({
    id: z.string(),
    start: z.int().nullable().describe('First line, in the new file; null: the whole file'),
    end: z.int().nullable(),
    kind: z.enum(['auth', 'data', 'contract', 'concurrency', 'errors', 'rule', 'unsure', 'conflict', 'check', 'other']),
    why: z.string(),
    isStale: z.boolean().describe('Its lines changed since it was flagged'),
    isReviewed: z.boolean().describe('The user marked it reviewed, and neither its lines nor its reason changed since'),
  })),
}).describe("One file's flags, with review on").meta({ id: 'FileReview' })
export type FileReview = z.output<typeof FileReview>

export const Review = z.object({ checkedAt: z.int().nullable().describe("When the agent last flagged its diff, ms since the epoch; null when it hasn't yet") }).nullable().describe("The proposing agent's review flags (`PUT /v1/flags`): null with Settings' approvals.flags off, or for one commit's diff. On a push's or the Changes tab's whole file list only").meta({ id: 'Review' })
export type Review = z.output<typeof Review>

export const Diff = z.object({
  from: z.string(),
  to: z.string(),
  files: z.array(z.object({
    path: z.string(),
    old: z.string().optional(),
    status: z.string().describe("git's letter: A, M, D, R…"),
    add: z.int().optional(),
    del: z.int().optional(),
    binary: z.boolean().optional(),
    untracked: z.boolean().describe('New and not yet added').optional(),
    viewed: z.boolean().describe("Marked Viewed as the file is at the push's head: on a push's whole file list only").optional(),
    review: FileReview.optional(),
  })),
  diff: z.string().describe('Unified diff text'),
  isCut: z.boolean().describe('The text stopped at 1 MB'),
  review: Review.optional(),
}).meta({ id: 'Diff' })
export type Diff = z.output<typeof Diff>

export const Changes = z.object({
  review: Review,
  root: z.string().describe("The repo's top folder; paths are under it"),
  branch: z.string().nullable().describe("HEAD's branch, null when detached"),
  main: z.string().nullable().describe('What the branch base compares with (main, master, origin/main), null when there is none or the branch is it'),
  base: z.string().describe('The base the files are against'),
  files: z.array(z.object({
    rev: z.string().describe("Changes when the file's diff does, so a diff read under the same rev still holds"),
    path: z.string(),
    old: z.string().describe('The path before a rename').optional(),
    status: z.string().describe("git's letter: A, M, D, R…"),
    untracked: z.boolean().describe('New and not yet added').optional(),
    add: z.int().optional(),
    del: z.int().optional(),
    binary: z.boolean().optional(),
    viewed: z.boolean().describe("Marked Viewed as the file is now; one that changed since is not. Left out for one commit's files, which can't be marked").optional(),
    review: FileReview.optional(),
  })),
  counts: z.object({ work: z.int(), branch: z.int().nullable() }).describe('How many files each working-tree base lists, for the picker'),
  commits: z.array(z.object({ sha: z.string(), subject: z.string(), at: z.int().describe('Commit time, ms since the epoch') })).describe("The branch's commits since main, newest first, at most 30; with no branch base, HEAD's last 30"),
}).meta({ id: 'Changes' })
export type Changes = z.output<typeof Changes>

const viewed = z.object({ paths: z.array(filled).min(1).describe('The files, as the list names them'), isOn: z.boolean().default(true).describe('false takes the marks off') })
const reviewed = z.object({ flagId: filled.describe('The flag, as the file list names it'), isOn: z.boolean().default(true).describe('false takes the mark off') })
export const oneMark = <S extends z.ZodRawShape>(marks: S) =>
  z
    .strictObject(marks)
    .refine(m => Object.keys(m).length === 1, { error: `Give one of ${Object.keys(marks).join(', ')}` })
    .meta({ minProperties: 1, maxProperties: 1 })
export const FileMarks = { viewed: viewed.optional(), reviewed: reviewed.optional() }

const FlagEntry = z.object({
  path: z.string().describe("The file's path from the repo's top folder, as git lists it"),
  start: z.int().min(1).optional().describe('First line, in the file as it is now'),
  end: z.int().min(1).optional().describe('Last line (default start), at most 400 lines on'),
  kind: z.enum(['auth', 'data', 'contract', 'concurrency', 'errors', 'rule', 'unsure', 'conflict', 'other']),
  why: z.string().describe('One short sentence: what the user should check'),
})

export const DIFF_API = {
  'GET /v1/agents/{agentId}/changes': {
    id: 'getAgentChanges', scope: 'read', tag: 'Agents',
    dependsOn: ['marks/{agentId}', 'flags/{agentId}'],
    params: { agentId: "The agent's Claude Code session id" },
    summary: 'The files the agent changed in its folder, against a base',
    description: "What git says changed in the agent's repo, as VS Code's source control and a PR's diff show it. `work` is the uncommitted changes (the working tree against HEAD). `branch` is everything since the branch left main or master, committed or not. A commit's id is that one commit. New files git doesn't ignore count in both working-tree bases. The desktop's Changes tab reads it. A folder that isn't in a git repo answers 422 `not-a-repo`, which is a normal state for an agent there and not a failed read; any other 422 is a failure.",
    query: z.object({
      base: z.string().optional().describe("work, branch, or a commit's id. Left out, branch when the agent's branch left a main, else work"),
      space: flag(false).describe('Ignore changes in whitespace, as git diff -w'),
    }),
    replies: { 200: { says: 'The files', schema: Changes } },
    refuses: [404],
  },
  'PUT /v1/agents/{agentId}/marks': {
    id: 'markAgent', scope: 'act', tag: 'Agents',
    params: { agentId: "The agent's Claude Code session id" },
    summary: "Mark an agent's reply as read, its changed files as viewed, or one of its flags as reviewed",
    description: "One kind of mark at a time. Seen moves a finished agent from Done to Idle. With Settings' hub.doneUntil on `reviewed` (the default), it stays in Done until every file of its default base is viewed too. A viewed file counts as not viewed again once it changes. A reviewed flag stays so while its lines and its reason stay the same.",
    body: oneMark({ isSeen: z.literal(true).optional().describe('You read its reply'), viewed: viewed.extend({
      base: z.string().optional().describe("The base the list was read against: work or branch. A commit's id is refused, as its files have no mark"),
      space: z.boolean().default(false).describe('Whether the list was read with space'),
      revs: z.record(z.string(), z.string()).optional().describe("Each file's `rev` as it was shown. One that changed since is refused (`409 changed-since`), and then none is marked. A file left out is marked as it is now"),
    }).optional(), reviewed: reviewed.optional() }),
    replies: { 204: { says: 'Marked: all of the files, or none' } },
    refuses: [404, 409],
  },
  'GET /v1/agents/{agentId}/changes/diff': {
    id: 'getAgentChangeDiff', scope: 'read', tag: 'Agents',
    dependsOn: [],
    params: { agentId: "The agent's Claude Code session id" },
    summary: "One changed file's diff, against the same base",
    description: "Only a file the base lists: a path it doesn't (gone since, or never changed) answers an empty diff. A new file's diff is written as git would, every line added; a link's is its target. With the file's `rev` from the newest list against the same base, the diffs come from one read of every file in that list, kept for the next ones, so pass it when you show several.",
    query: z.object({
      base: z.string().optional().describe("work, branch, or a commit's id. Left out, branch when the agent's branch left a main, else work"),
      space: flag(false).describe('Ignore changes in whitespace, as git diff -w'),
      path: z.string().describe('The file, as the list names it'),
      full: flag(false).describe('The whole file as context, for its unchanged lines'),
      rev: z.string().optional().describe("The file's rev in the list, for the file as that list saw it. One that isn't the newest, or left out, reads the file as it is now"),
    }),
    replies: {
      200: { says: 'The diff', schema: z.object({
        path: z.string(),
        diff: z.string().describe('Unified diff text'),
        isCut: z.boolean().describe('The text stopped at 1 MB'),
        rev: z.string().nullable().describe('The rev asked with, when the diff is the one the list saw; null when the file was read as it is now'),
      }) },
    },
    refuses: [404],
  },
  'PUT /v1/flags': {
    id: 'flagReview', scope: 'propose', tag: 'Proposals',
    summary: 'Flag the places in your diff that need the user',
    description: "Replaces the calling agent's last set. Every path must be one the diff of `worktree` (the agent's folder when left out) against its base branch lists, and every line range must fit the file as it is now, at most 400 lines: an entry that doesn't is ignored and named in `ignored`, and the rest are kept. Each file's content is recorded with the set, so a file that changes later counts as not checked, and a flag whose lines changed is shown out of date. With Settings' approvals.flags off it's refused (`409 flags-off`).\n\ndominusd adds its own flags, of kind `check`, where the diff weakens what guards the code: a test or an assertion removed and not moved, a test newly skipped, a timeout or a baseline raised, or an edit to a lint rule or CI file. The agent can't send that kind or leave these out, and `added` names them.",
    body: z.object({
      worktree: z.string().describe('The worktree the diff is in').optional(),
      flags: z.unknown().meta({ type: 'array', items: jsonSchema(FlagEntry), description: 'The whole set. An entry that doesn’t fit is left out and named in `ignored`' }).optional(),
    }),
    replies: {
      200: { says: 'Kept', schema: z.object({
        files: z.int().describe('How many files the diff lists, all now checked'),
        flags: z.int().describe("How many of the agent's own flags were kept"),
        ignored: z.array(z.string()).describe('Each entry left out and why'),
        added: z.array(z.string()).describe('Each flag dominusd added: the file, its line when it has one, and why'),
      }) },
    },
    refuses: [409],
  },
} as const satisfies Api
