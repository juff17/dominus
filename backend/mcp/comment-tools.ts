import { op, proposed } from './ops.ts'
import { PR_URL, type Tool, apiTool, enc, obj, prop } from './tool-kit.ts'

const OPS = {
  listPostedComments: op('GET /v1/posted-comments', 'listPostedComments'),
  createProposal: op('POST /v1/proposals', 'createProposal'),
}

const COMMENT_ID = prop("The comment's id, as list_posted_comments gives it", { pattern: '^(rc|note):[0-9]+$' })
const CONTEXT = prop('For the user only, never posted: what makes the comment wrong or out of date, in a few short lines. Name the code that shows it as path:line and sources as URLs: each becomes a link the user can click')
const ASKS = " It always waits for the user in the desktop app's Approvals. Refused once someone else replied or the thread is resolved, and checked again when it is approved. Hear the outcome with wait_for_proposal."

export const COMMENT_TOOLS: readonly Tool[] = [
  apiTool(
    'list_posted_comments',
    "The line comments Dominus posted on a PR in the last 90 days, from this session or another, as they are on GitHub or GitLab now: the text, the replies, the reactions, whether the thread is resolved, and whether you can propose deleting it (canDelete) or replying and resolving it (canResolve). Read it before a second review, or when code you commented on changed, to find comments that are wrong or no longer apply. A comment whose text was edited on the forge isn't listed.",
    obj({ prUrl: PR_URL }, ['prUrl']),
    OPS.listPostedComments,
    a => ({ path: `/v1/posted-comments?prUrl=${enc(String(a.prUrl))}` }),
  ),
  apiTool(
    'propose_delete_comment',
    `Propose deleting a comment Dominus posted on a PR, only when it was completely wrong and nobody has answered or reacted to it. When it was right once, or someone may have acted on it, use propose_resolve_comment. For a comment still waiting in Approvals, use withdraw_proposal.${ASKS}`,
    obj({ prUrl: PR_URL, commentId: COMMENT_ID, context: CONTEXT }, ['prUrl', 'commentId', 'context']),
    OPS.createProposal,
    a => ({ body: proposed('delete', a, ['prUrl', 'commentId', 'context']) }),
  ),
  apiTool(
    'propose_resolve_comment',
    `Propose closing out a comment Dominus posted on a PR that no longer applies: it posts your reply in the thread, then resolves it.${ASKS}`,
    obj({ prUrl: PR_URL, commentId: COMMENT_ID, body: prop('The reply, as it will be posted: one or two sentences saying why the comment no longer applies'), context: CONTEXT }, ['prUrl', 'commentId', 'body', 'context']),
    OPS.createProposal,
    a => ({ body: proposed('resolve', a, ['prUrl', 'commentId', 'body', 'context']) }),
  ),
]
