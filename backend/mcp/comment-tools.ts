import { op, proposed } from './ops.ts'
import { type Args, PR_URL, type Tool, type ToolContext, type ToolResult, apiTool, enc, obj, prop, reply } from './tool-kit.ts'

const OPS = {
  listPostedComments: op('GET /v1/posted-comments', 'listPostedComments'),
  createProposal: op('POST /v1/proposals', 'createProposal'),
}

const COMMENT_ID = prop("The comment's id, as list_posted_comments gives it", { pattern: '^(rc|note):[0-9]+$' })
const CONTEXT = prop('For the user only, never posted: what makes the comment wrong or out of date, in a few short lines. Name the code that shows it as path:line and sources as URLs: each becomes a link the user can click')
const ASKS = " It always waits for the user in the desktop app's Approvals. Refused once someone else replied or the thread is resolved, and checked again when it is approved. Hear the outcome with wait_for_proposal."

async function retract(a: Args, cx: ToolContext): Promise<ToolResult> {
  const isDelete = a.action === 'delete'
  const hasReply = a.body !== undefined && a.body !== null
  if (isDelete && hasReply) return { text: 'body goes with resolve only: a deleted comment gets no reply', isError: true }
  if (!isDelete && !hasReply) return { text: 'body is required with resolve', isError: true }
  const body = isDelete ? proposed('delete', a, ['prUrl', 'commentId', 'context']) : proposed('resolve', a, ['prUrl', 'commentId', 'body', 'context'])
  return reply(await cx.api.call(OPS.createProposal.method, OPS.createProposal.path, body), OPS.createProposal)
}

export const COMMENT_TOOLS: readonly Tool[] = [
  apiTool(
    'list_posted_comments',
    "The line comments Dominus posted on a PR in the last 90 days, from this session or another, as they are on GitHub or GitLab now: the text, the replies, the reactions, whether the thread is resolved, and whether you can propose deleting it (canDelete) or replying and resolving it (canResolve). Read it before a second review, or when code you commented on changed, to find comments that are wrong or no longer apply. A comment whose text was edited on the forge isn't listed.",
    obj({ prUrl: PR_URL }, ['prUrl']),
    OPS.listPostedComments,
    a => ({ path: `/v1/posted-comments?prUrl=${enc(String(a.prUrl))}` }),
  ),
  {
    name: 'propose_retract_comment',
    description: `Propose taking back a comment Dominus posted on a PR. delete removes it, only when it was completely wrong and nobody has answered or reacted to it. resolve posts your reply in the thread, then resolves it: for one that was right once, or that someone may have acted on, and no longer applies. For a comment still waiting in Approvals, use withdraw_proposal.${ASKS}`,
    inputSchema: obj(
      {
        action: { type: 'string', enum: ['delete', 'resolve'], description: 'delete: remove it; resolve: reply, then resolve the thread' },
        prUrl: PR_URL,
        commentId: COMMENT_ID,
        body: prop('With resolve, and only then: the reply, as it will be posted: one or two sentences saying why the comment no longer applies'),
        context: CONTEXT,
      },
      ['action', 'prUrl', 'commentId', 'context'],
    ),
    isReadOnly: false,
    op: OPS.createProposal,
    run: retract,
  },
]
