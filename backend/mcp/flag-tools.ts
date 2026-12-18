import { type Tool, apiTool, obj, prop, some } from './tool-kit.ts'

const OPS = {
  flagReview: { id: 'flagReview', method: 'PUT', path: '/v1/flags' },
}

export const FLAG_TOOLS: readonly Tool[] = [
  apiTool(
    'flag_review',
    "Mark the places in your diff that need the user's judgement, and set boilerplate apart, so the user's Changes tab and Approvals point them out. Call it only when your instructions say review flags are on. Send the whole set each time: each call replaces the last, and an empty set says you checked and nothing needs the user. Line numbers are the file's lines as they are now in the worktree. Call it again after any later change to the code, before propose_open or propose_push, which are refused until the diff is checked. Flags are for the user only: never repeat them in the PR, a comment or a commit. Its answer lists anything it ignored, such as a file outside your diff or a line past the file's end.",
    obj(
      {
        worktree: prop('Absolute path of the git worktree the diff is in (default: your folder)'),
        flags: {
          type: 'array',
          maxItems: 200,
          description: 'The places that need the user, each a line range, or a whole file with start and end left out',
          items: obj(
            {
              path: prop("The file's path from the repo's top folder, as git lists it"),
              start: { type: 'integer', minimum: 1, description: 'First line, in the file as it is now' },
              end: { type: 'integer', minimum: 1, description: 'Last line (default start), at most 400 lines on' },
              kind: { type: 'string', enum: ['auth', 'data', 'contract', 'concurrency', 'errors', 'rule', 'unsure', 'conflict', 'other'], description: 'auth: permissions or tenant isolation; data: data loss or a migration; contract: a public API or contract; concurrency; errors: error handling; rule: a business rule; unsure: a choice you were unsure of; conflict: a conflict you resolved in a rebase; other' },
              why: prop('One short sentence: what the user should check'),
            },
            ['path', 'kind', 'why'],
          ),
        },
        apart: {
          type: 'array',
          maxItems: 200,
          description: 'Boilerplate to set apart, a line range or a whole file: generated files, lockfiles, snapshots, renames, import and formatting changes, repetitive wiring',
          items: obj(
            {
              path: prop("The file's path from the repo's top folder"),
              start: { type: 'integer', minimum: 1, description: 'First line, left out for the whole file' },
              end: { type: 'integer', minimum: 1, description: 'Last line (default start)' },
              why: prop('A few words: Lockfile, Imports only, Generated'),
            },
            ['path', 'why'],
          ),
        },
      },
      [],
    ),
    OPS.flagReview,
    a => ({ body: some(a, ['worktree', 'flags', 'apart']) }),
  ),
]
