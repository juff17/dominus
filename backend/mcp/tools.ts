import { setTimeout as sleep } from 'node:timers/promises'
import type { ApiReply } from '../core/api.ts'
import { type Api, Unreachable } from './client.ts'
import { DRAFT_TOOLS } from './draft-tools.ts'
import { type Args, type Op, POLL_MS, type Schema, type Tool, type ToolContext, type ToolResult, WAIT_MOST_S, apiTool, enc, obj, pretty, problemText, prop, reply, some } from './tool-kit.ts'
import type { Note } from '../services/notes.ts'
import { LinkError, MarkerError, changeMarkers, fullLink, shortLink, timeRange } from './logs.ts'


const PR_URL = prop('The GitHub or GitLab PR link', { format: 'uri' })
const PIPELINE_URL = prop('The GitLab pipeline or GitHub Actions run link, for a pipeline outside a PR (give it instead of prUrl)', { format: 'uri' })
const SHA = { pattern: '^[0-9a-f]{7,64}$' }
const ID = prop('Its id, as the tool that listed it gave it', { pattern: '^[A-Za-z0-9_.-]+$' })

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function argsProblem(schema: Record<string, unknown>, args: Args): string | null {
  const props = (schema.properties ?? {}) as Record<string, { type?: string; enum?: unknown[] }>
  for (const k of (schema.required ?? []) as string[]) if (args[k] === undefined || args[k] === null) return `${k} is required`
  for (const [k, v] of Object.entries(args)) {
    const p = props[k]
    if (!p) return `${k} is not one of this tool's arguments`
    if (v === undefined || v === null) continue
    const ok =
      p.type === 'string' ? typeof v === 'string' : p.type === 'integer' ? Number.isInteger(v) : p.type === 'boolean' ? typeof v === 'boolean' : p.type === 'array' ? Array.isArray(v) : p.type === 'object' ? isObj(v) : true
    if (!ok) return `${k} must be ${p.type === 'integer' ? 'an integer' : `a${p.type === 'array' || p.type === 'object' ? 'n' : ''} ${p.type}`}`
    if (p.enum && !p.enum.includes(v)) return `${k} must be one of ${p.enum.join(', ')}`
  }
  return null
}





const OPS = {
  getSnapshot: { id: 'getSnapshot', method: 'GET', path: '/v1/snapshot' },
  listAgents: { id: 'listAgents', method: 'GET', path: '/v1/agents' },
  listMonitors: { id: 'listMonitors', method: 'GET', path: '/v1/monitors' },
  listPrs: { id: 'listPrs', method: 'GET', path: '/v1/prs' },
  refreshPrs: { id: 'refreshPrs', method: 'POST', path: '/v1/prs/refresh' },
  listPipelines: { id: 'listPipelines', method: 'GET', path: '/v1/pipelines' },
  getTickets: { id: 'getTickets', method: 'GET', path: '/v1/tickets' },
  listTodos: { id: 'listTodos', method: 'GET', path: '/v1/todos' },
  addTodo: { id: 'addTodo', method: 'POST', path: '/v1/todos' },
  changeTodo: { id: 'changeTodo', method: 'PATCH', path: '/v1/todos/{todoId}' },
  getSettings: { id: 'getSettings', method: 'GET', path: '/v1/settings' },
  getAutomations: { id: 'getAutomations', method: 'GET', path: '/v1/automations' },
  listProposals: { id: 'listProposals', method: 'GET', path: '/v1/proposals' },
  getProposal: { id: 'getProposal', method: 'GET', path: '/v1/proposals/{proposalId}' },
  createProposal: { id: 'createProposal', method: 'POST', path: '/v1/proposals' },
  withdrawProposal: { id: 'withdrawProposal', method: 'POST', path: '/v1/proposals/{proposalId}/withdraw' },
  selfApproveProposal: { id: 'selfApproveProposal', method: 'POST', path: '/v1/proposals/{proposalId}/self-approve' },
  createNote: { id: 'createNote', method: 'POST', path: '/v1/notes' },
  flagReview: { id: 'flagReview', method: 'PUT', path: '/v1/flags' },
  dismissNote: { id: 'dismissNote', method: 'DELETE', path: '/v1/notes/{noteId}' },
} as const satisfies Record<string, Op>


const PROPOSED = ' It waits for the user in the desktop app\'s Approvals (or runs at once if they set the kind to auto). Hear the outcome with wait_for_proposal or the watcher.'

const jobTool = (kind: 'retry' | 'manual' | 'deploy', description: string): Tool =>
  apiTool(
    `propose_${kind}`,
    `${description}${PROPOSED}`,
    obj(
      {
        prUrl: PR_URL,
        pipelineUrl: PIPELINE_URL,
        jobId: prop('The job id, or run:<run id> for a GitHub deployment'),
        jobName: prop("The job's name"),
        jobStage: prop("The job's stage, if the forge has stages"),
        ...(kind === 'retry' ? { reason: prop('Why it should run again, shown with it') } : {}),
      },
      ['jobId', 'jobName'],
    ),
    OPS.createProposal,
    a => ({ body: { kind, ...some(a, ['prUrl', 'pipelineUrl']), job: { id: a.jobId, name: a.jobName, stage: a.jobStage ?? null }, ...some(a, ['reason']) } }),
  )


async function waitFor(args: Args, cx: ToolContext): Promise<ToolResult> {
  const id = String(args.id)
  const most = Math.min(WAIT_MOST_S, Math.max(1, Number(args.timeoutSeconds ?? WAIT_MOST_S))) * 1000
  const end = cx.now() + most
  const path = `/v1/proposals/${enc(id)}`
  for (;;) {
    const r = await cx.api.call('GET', path)
    if (r.status === 404) return { text: `Proposal ${id} is gone: withdrawn, dismissed by the user, or replaced by a newer one.`, isError: true }
    if (r.status !== 200) return reply(r, OPS.getProposal)
    const p = r.body as { status?: string; isRunning?: boolean }
    if (p.status !== 'pending' && !p.isRunning) return { text: pretty(r.body) }
    if (cx.now() + POLL_MS > end) return { text: `Still ${p.isRunning ? 'being approved' : 'waiting for the user'} after ${Math.round(most / 1000)} s:\n${pretty(r.body)}` }
    await cx.sleep(POLL_MS)
  }
}

async function listNotes(_args: Args, cx: ToolContext): Promise<ToolResult> {
  const r = await cx.api.call(OPS.getSnapshot.method, OPS.getSnapshot.path)
  if (r.status !== 200) return reply(r, OPS.getSnapshot)
  const { notes } = r.body as { notes: Note[] }
  return { text: pretty({ notes: notes.map(n => ({ id: n.file, ...some(n, ['title', 'message', 'detail', 'url', 'at']) })) }) }
}

const ID_RE = new RegExp(String(ID.pattern))

type EachId = { what: string; op: Op; path: (id: string) => string; body?: unknown; did: string; didNot: string; listedBy: string }

async function eachId(args: Args, cx: ToolContext, e: EachId): Promise<ToolResult> {
  const ids = [...new Set((args.ids as unknown[]).map(String))]
  if (!ids.length) return { text: `ids must name at least one ${e.what}`, isError: true }
  const lines: string[] = []
  let ok = 0
  for (const [i, id] of ids.entries()) {
    if (!ID_RE.test(id)) {
      lines.push(`${id}: ${e.didNot}: not a ${e.what} id; use the id ${e.listedBy} gives`)
      continue
    }
    let r: ApiReply
    try {
      r = await cx.api.call(e.op.method, e.path(enc(id)), e.body)
    } catch (err) {
      if (!(err instanceof Unreachable)) throw err
      for (const rest of ids.slice(i)) lines.push(`${rest}: ${e.didNot}: ${err.message}`)
      break
    }
    if (r.status >= 200 && r.status < 300) {
      ok++
      lines.push(`${id}: ${e.did}`)
    } else lines.push(`${id}: ${e.didNot}: ${problemText(r, e.op).replaceAll('\n', '; ')}`)
  }
  return { text: lines.join('\n'), ...(ok ? {} : { isError: true }) }
}

const COMMENT = obj(
  {
    prUrl: PR_URL,
    path: prop("The file's path in the PR's diff"),
    line: { type: 'integer', minimum: 1, description: 'The line' },
    side: { type: 'string', enum: ['new', 'old'], description: 'Which side of the diff (default new)' },
    body: prop('The comment, as it will be posted'),
    context: prop(
      "For the user only, never posted: why you make this comment, in a few short lines, shown under it in Approvals. Name the code it rests on as path:line or path:start-end, paths from the repo's root at the PR's head, and sources as URLs: each becomes a link the user can click.",
    ),
  },
  ['prUrl', 'path', 'line', 'body'],
)

const headOf = (i: number, c: unknown): string => {
  const where = isObj(c) && typeof c.path === 'string' ? ` ${c.path}${Number.isInteger(c.line) ? `:${c.line}` : ''}` : ''
  return `${i + 1}.${where}:`
}

async function proposeComments(args: Args, cx: ToolContext): Promise<ToolResult> {
  const comments = args.comments as unknown[]
  if (!comments.length) return { text: 'comments must hold at least one comment', isError: true }
  const lines: string[] = []
  let proposed = 0
  for (const [i, c] of comments.entries()) {
    const head = headOf(i, c)
    const bad = isObj(c) ? argsProblem(COMMENT, c) : 'a comment is an object'
    if (bad) {
      lines.push(`${head} not proposed: ${bad}`)
      continue
    }
    let r: ApiReply
    try {
      r = await cx.api.call(OPS.createProposal.method, OPS.createProposal.path, { kind: 'comment', ...some(c as Args, ['prUrl', 'path', 'line', 'side', 'body', 'context']) })
    } catch (err) {
      if (!(err instanceof Unreachable)) throw err
      for (const [n, rest] of comments.entries()) if (n >= i) lines.push(`${headOf(n, rest)} not proposed: ${err.message}`)
      break
    }
    if (r.status >= 200 && r.status < 300) {
      const p = r.body as { id?: string; policy?: string; replaced?: string | null }
      proposed++
      lines.push(`${head} proposed ${p.id}, policy ${p.policy}${p.replaced ? `, replacing ${p.replaced}` : ''}`)
    } else lines.push(`${head} not proposed: ${problemText(r, OPS.createProposal).replaceAll('\n', '; ')}`)
  }
  return { text: lines.join('\n'), ...(proposed ? {} : { isError: true }) }
}

const IDS = (description: string): Schema => ({ type: 'array', items: ID, minItems: 1, description })

const TODO = obj(
  {
    title: prop('The todo', { minLength: 1 }),
    category: prop('One of the categories list_todos names'),
    type: prop('One of the types list_todos names'),
    note: prop('More detail'),
    folder: prop('The folder it belongs to (default: the default folder in Settings)'),
  },
  ['title'],
)

async function addTodos(args: Args, cx: ToolContext): Promise<ToolResult> {
  const todos = args.todos as unknown[]
  if (!todos.length) return { text: 'todos must hold at least one todo', isError: true }
  const lines: string[] = []
  let added = 0
  for (const [i, t] of todos.entries()) {
    const head = `${i + 1}:`
    const bad = isObj(t) ? argsProblem(TODO, t) : 'a todo is an object'
    if (bad) {
      lines.push(`${head} not added: ${bad}`)
      continue
    }
    let r: ApiReply
    try {
      r = await cx.api.call(OPS.addTodo.method, OPS.addTodo.path, some(t as Args, ['title', 'category', 'type', 'note', 'folder']))
    } catch (err) {
      if (!(err instanceof Unreachable)) throw err
      for (let n = i + 1; n <= todos.length; n++) lines.push(`${n}: not added: ${err.message}`)
      break
    }
    if (r.status >= 200 && r.status < 300) {
      const todo = r.body as { id?: string; repo?: string }
      added++
      lines.push(`${head} added ${todo.id} in ${todo.repo}`)
    } else lines.push(`${head} not added: ${problemText(r, OPS.addTodo).replaceAll('\n', '; ')}`)
  }
  return { text: lines.join('\n'), ...(added ? {} : { isError: true }) }
}

export const TOOLS: readonly Tool[] = [
  apiTool('list_agents', 'Every agent Dominus watches: its name, state, lane, folder and branch.', obj({}), OPS.listAgents),
  apiTool('list_monitors', 'The monitors running (PR babysitters, pipeline and log watchers), and their latest events.', obj({}), OPS.listMonitors),
  apiTool('list_prs', "The user's open PRs across their forges, with their pipelines.", obj({}), OPS.listPrs),
  apiTool('list_pipelines', 'The pipelines Dominus follows, their stages and gates.', obj({}), OPS.listPipelines),
  apiTool('list_tickets', "The tickets on the user's board.", obj({}), OPS.getTickets),
  ...DRAFT_TOOLS,
  apiTool('list_todos', "The user's todo list, across every repo.", obj({ includeDone: { type: 'boolean', description: 'Also the finished ones (default true)' } }), OPS.listTodos, a => ({
    path: a.includeDone === false ? '/v1/todos?done=false' : '/v1/todos',
  })),
  apiTool('get_settings', "Dominus's settings. Only the user can change them.", obj({}), OPS.getSettings),
  apiTool('get_automations', "The user's rules in Automations: what Dominus does on its own when something happens, and what agents may send out without asking. Only the user can change them.", obj({}), OPS.getAutomations),

  apiTool(
    'propose_reply',
    `Propose a reply to a PR review comment.${PROPOSED}`,
    obj(
      {
        prUrl: PR_URL,
        threadId: prop("The comment's id from the watcher's [comment] event", { pattern: '^(rc|ic|rv|note):[0-9]+$' }),
        body: prop('The reply, as it will be posted'),
        commit: prop('The commit the reply points to, if any', SHA),
        briefing: prop("Why this needs the user's call, shown above the reply"),
      },
      ['prUrl', 'threadId', 'body'],
    ),
    OPS.createProposal,
    a => ({ body: { kind: 'reply', ...some(a, ['prUrl', 'threadId', 'body', 'commit', 'briefing']) } }),
  ),
  apiTool(
    'propose_push',
    `Propose pushing a worktree's branch to its PR, with a lease, so nothing pushed since is overwritten.${PROPOSED}`,
    obj(
      {
        prUrl: PR_URL,
        worktree: prop('Absolute path of the git worktree whose branch is pushed'),
        checks: { type: 'array', description: 'Local checks you ran, shown in the push review', items: obj({ name: prop('The check'), isOk: { type: 'boolean' } }, ['name', 'isOk']) },
        commitNotes: { type: 'array', description: 'A line per commit, shown next to it', items: obj({ sha: prop('The commit', SHA), note: prop('The line') }, ['sha', 'note']) },
        reason: { type: 'string', enum: ['ci', 'review', 'work'], description: "Why it pushes, shown in its title: ci (fixes a failing pipeline), review (addresses review comments), work (anything else, the default). A rebase is told from git; don't name it" },
        comments: { type: 'array', maxItems: 50, description: "With reason review: the ids of the comments these commits address, from the watcher's [comment] events. Their authors' rules in Automations say whether it asks first; left out, every comment rule counts, the strictest first", items: prop('A comment id', { pattern: '^(rc|ic|rv|note):[0-9]+$' }) },
      },
      ['prUrl', 'worktree'],
    ),
    OPS.createProposal,
    a => ({ body: { kind: 'push', ...some(a, ['prUrl', 'worktree', 'checks', 'commitNotes', 'reason', 'comments']) } }),
  ),
  apiTool(
    'propose_open',
    `Propose pushing a worktree's branch and opening a PR (GitHub or GitLab) for it against the repo's default branch. Approving it pushes and opens it; never push or open it yourself. Once it's done, its result names the link. A branch that already has an open PR is refused: propose_push to that one instead. Refused too, until you fix it and propose again: uncommitted changes, no commits past the default branch, or a remote branch with commits the worktree lacks. The body says what changed and how it was tested, links the ticket when there is one, and follows the repo's PR template when it has one.${PROPOSED}`,
    obj(
      {
        worktree: prop('Absolute path of the git worktree whose branch is pushed'),
        title: prop('The PR title, one line'),
        body: prop('The PR description, in Markdown'),
        remote: prop('The remote to push to and open it on (default origin)'),
        forge: { type: 'string', enum: ['github', 'gitlab'], description: "Only when the remote's host name doesn't say which it is" },
        checks: { type: 'array', description: 'Local checks you ran, shown in the review', items: obj({ name: prop('The check'), isOk: { type: 'boolean' } }, ['name', 'isOk']) },
      },
      ['worktree', 'title', 'body'],
    ),
    OPS.createProposal,
    a => ({ body: { kind: 'open', ...some(a, ['worktree', 'title', 'body', 'remote', 'forge', 'checks']) } }),
  ),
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
  jobTool('retry', "Propose retrying a failed CI job. On a pipeline outside a PR it runs at once while Automations' rule for a flaky job in a watched pipeline is automatic, once per job: a second retry of the same job asks the user."),
  jobTool('manual', 'Propose running a manual CI job. On a pipeline outside a PR it always asks the user.'),
  jobTool('deploy', 'Propose approving a protected deployment. It always asks the user.'),
  apiTool(
    'propose_notice',
    `Tell the user, in Approvals, about a failed job you can neither fix nor retry: one whose fix is a code change in code already merged or being released (category released), or that isn't code at all, such as a project setting, a CI variable or secret, a permission or a quota (category setting). Nothing runs: the user reads it and dismisses it. A newer notice about the same job replaces yours.${PROPOSED}`,
    obj(
      {
        prUrl: PR_URL,
        pipelineUrl: PIPELINE_URL,
        category: { type: 'string', enum: ['released', 'setting'], description: 'released: a code change in merged or released code; setting: not code' },
        jobName: prop("The job's name"),
        jobId: prop('The job id'),
        jobUrl: prop("The job's link", { format: 'uri' }),
        jobStage: prop("The job's stage, if the forge has stages"),
        cause: prop('The one log line that shows the cause, quoted as the log has it, secrets masked'),
        fix: prop('The fix you suggest: what to change and where (the file, setting, variable or permission)'),
      },
      ['category', 'jobName', 'cause', 'fix'],
    ),
    OPS.createProposal,
    a => ({
      body: {
        kind: 'notice',
        ...some(a, ['prUrl', 'pipelineUrl', 'category', 'cause', 'fix']),
        job: { name: a.jobName, ...(a.jobId !== undefined ? { id: a.jobId } : {}), ...(a.jobUrl !== undefined ? { url: a.jobUrl } : {}), ...(a.jobStage !== undefined ? { stage: a.jobStage } : {}) },
      },
    }),
  ),
  apiTool(
    'propose_move',
    `Propose rebasing the PR branch onto a commit. Once approved it is handed back: you do the rebase, then withdraw_proposal.${PROPOSED}`,
    obj({ prUrl: PR_URL, onto: prop('The commit to rebase onto', SHA) }, ['prUrl', 'onto']),
    OPS.createProposal,
    a => ({ body: { kind: 'move', ...some(a, ['prUrl', 'onto']) } }),
  ),
  {
    name: 'propose_comment',
    description: `Propose inline review comments on a PR: every comment of a review in one call, each its own proposal the user approves, edits or rejects on its own. Says for each comment, in order, its proposal id and policy (agent: you may approve it yourself), or why it wasn't proposed; the rest are proposed either way.${PROPOSED}`,
    inputSchema: obj({ comments: { type: 'array', items: COMMENT, minItems: 1, description: 'The comments, each on one line of the diff' } }, ['comments']),
    isReadOnly: false,
    op: OPS.createProposal,
    run: proposeComments,
  },
  apiTool(
    'propose_general_comment',
    `Propose one comment on a PR as a whole, for a review finding that isn't about one line of the diff (a line's goes through propose_comment). The user approves, edits or rejects it.${PROPOSED}`,
    obj(
      {
        prUrl: PR_URL,
        body: prop('The comment, as it will be posted'),
        context: prop("For the user only, never posted: why you make this comment, in a few short lines, shown under it in Approvals. Name the code it rests on as path:line, and sources as URLs."),
      },
      ['prUrl', 'body'],
    ),
    OPS.createProposal,
    a => ({ body: { kind: 'general', ...some(a, ['prUrl', 'body', 'context']) } }),
  ),
  apiTool(
    'propose_jira',
    `Propose a comment with screenshots on a Jira ticket. Once approved, Dominus posts it itself: never post to the ticket yourself.${PROPOSED}`,
    obj(
      {
        ticket: prop('The ticket key', { pattern: '^[A-Z][A-Z0-9]+-[0-9]+$' }),
        body: prop('The comment'),
        images: { type: 'array', items: { type: 'string' }, description: 'Absolute paths of screenshots, in order, each under ~/.local/state/agent-hub/runs/ or it is refused. Dominus keeps its own copies' },
      },
      ['ticket', 'body'],
    ),
    OPS.createProposal,
    a => ({ body: { kind: 'jira', ...some(a, ['ticket', 'body', 'images']) } }),
  ),

  apiTool('list_my_proposals', 'Your own proposals: waiting, failed, and handed back to you.', obj({}), OPS.listProposals),
  apiTool('get_proposal', 'One of your proposals whole, settled ones too.', obj({ id: ID }, ['id']), OPS.getProposal, a => ({ path: `/v1/proposals/${enc(String(a.id))}` })),
  {
    name: 'wait_for_proposal',
    description: `Wait until one of your proposals is settled (done, rejected, failed or handed back to you) or gone, up to ${WAIT_MOST_S} s, and say how it went. Done: its message names the result, such as the PR's link. Rejected or gone: nothing was pushed, posted or opened, and local commits stay local. Failed: its message says why. Tell the user, and never do it some other way.`,
    inputSchema: obj({ id: ID, timeoutSeconds: { type: 'integer', minimum: 1, maximum: WAIT_MOST_S, description: `How long to wait at most (default ${WAIT_MOST_S})` } }, ['id']),
    isReadOnly: true,
    op: OPS.getProposal,
    run: waitFor,
  },
  {
    name: 'withdraw_proposal',
    description:
      'Withdraw your proposals, waiting or failed, so the user no longer sees them, as soon as they are out of date: the PR merged or closed, the job passed, the work changed or the user no longer wants it. Or take a hand-back once you have done it. Every id given, in one call. Nothing is sent. Says for each id whether it was withdrawn, and why not.',
    inputSchema: obj({ ids: IDS('The proposals to withdraw, as list_my_proposals or the propose tool gave their ids') }, ['ids']),
    isReadOnly: false,
    op: OPS.withdrawProposal,
    run: (args, cx) => eachId(args, cx, { what: 'proposal', op: OPS.withdrawProposal, path: id => `/v1/proposals/${id}/withdraw`, did: 'withdrawn', didNot: 'not withdrawn', listedBy: 'list_my_proposals' }),
  },
  apiTool(
    'approve_my_proposal',
    "Approve one of your own proposals, only where the user's rule for it in Automations says the agent decides. It runs exactly what you proposed and says how it went.",
    obj({ id: ID }, ['id']),
    OPS.selfApproveProposal,
    a => ({ path: `/v1/proposals/${enc(String(a.id))}/self-approve?wait=true` }),
  ),

  apiTool(
    'add_note',
    'Put a "needs you" note in the desktop app\'s Approvals for this session, when something needs the user. Going to it from there brings them here.',
    obj(
      {
        title: prop("What it's about, such as acme/api !412", { minLength: 1, maxLength: 120 }),
        message: prop('One line: what needs them', { minLength: 1, maxLength: 500 }),
        detail: prop('More about it, shown when they open the note', { maxLength: 500 }),
        url: prop('A link the note opens, such as the PR or pipeline', { format: 'uri', maxLength: 2000 }),
      },
      ['title', 'message'],
    ),
    OPS.createNote,
    a => ({ body: some(a, ['title', 'message', 'detail', 'url']) }),
  ),
  {
    name: 'list_my_notes',
    description: "The notes in the desktop app's Approvals for this session: the ones you added, and the ones a watcher or Dominus left for it.",
    inputSchema: obj({}),
    isReadOnly: true,
    op: OPS.getSnapshot,
    run: listNotes,
  },
  {
    name: 'dismiss_note',
    description:
      "Dismiss this session's notes, so the user no longer sees them, as soon as they are out of date: what they asked for is done, or no longer matters. Every id given, in one call. Says for each id whether it was dismissed, and why not.",
    inputSchema: obj({ ids: IDS('The notes to dismiss, as list_my_notes or add_note gave their ids') }, ['ids']),
    isReadOnly: false,
    op: OPS.dismissNote,
    run: (args, cx) => eachId(args, cx, { what: 'note', op: OPS.dismissNote, path: id => `/v1/notes/${id}`, did: 'dismissed', didNot: 'not dismissed', listedBy: 'list_my_notes' }),
  },

  {
    name: 'add_todo',
    description:
      "Add items to the user's todo list, only when they asked for them: every todo given, in one call. Says for each, in the order given, its new id and repo, or why it wasn't added.",
    inputSchema: obj({ todos: { type: 'array', items: TODO, minItems: 1, description: 'The todos to add' } }, ['todos']),
    isReadOnly: false,
    op: OPS.addTodo,
    run: addTodos,
  },
  apiTool(
    'edit_todo',
    'Change a todo the user asked you to change.',
    obj({ id: ID, title: prop('The todo'), category: prop('One of the categories list_todos names'), type: prop('One of the types list_todos names'), note: prop('More detail') }, ['id']),
    OPS.changeTodo,
    a => ({ path: `/v1/todos/${enc(String(a.id))}`, body: some(a, ['title', 'category', 'type', 'note']) }),
  ),
  {
    name: 'finish_todo',
    description: 'Mark todos done, when the user says they are: every id given, in one call. Says for each id whether it was marked done, and why not.',
    inputSchema: obj({ ids: IDS('The todos to mark done, as list_todos gave their ids') }, ['ids']),
    isReadOnly: false,
    op: OPS.changeTodo,
    run: (args, cx) => eachId(args, cx, { what: 'todo', op: OPS.changeTodo, path: id => `/v1/todos/${id}`, body: { isDone: true }, did: 'done', didNot: 'not done', listedBy: 'list_todos' }),
  },

  apiTool('refresh_prs', 'Read every PR and pipeline from the forges again now, and say how it went.', obj({}), OPS.refreshPrs, () => ({ path: '/v1/prs/refresh?wait=true' })),

  {
    name: 'log_change_markers',
    description:
      "The log messages a branch adds since its merge base (committed, uncommitted and in new files), each as the longest fixed text of the message and a regex for it: what to watch the service's logs for to see the change run.",
    inputSchema: obj({ folder: prop('Absolute path of the git work tree'), base: prop('The base branch (default: origin HEAD, else main or master)') }, ['folder']),
    isReadOnly: true,
    op: null,
    run: async args => {
      try {
        const found = await changeMarkers(String(args.folder), args.base === undefined ? undefined : String(args.base))
        return { text: found.length ? pretty(found) : 'The branch adds no log calls.' }
      } catch (err) {
        if (err instanceof MarkerError) return { text: err.message, isError: true }
        throw err
      }
    },
  },
  {
    name: 'kibana_discover_link',
    description: 'A Kibana Discover link pinned to absolute start and end times, so it shows the same logs whenever it is opened. With short, also a short link through the Kibana API, using the KIBANA_API_KEY this server was started with.',
    inputSchema: obj(
      {
        kibana: prop('The Kibana base URL, http:// or https://'),
        from: prop('Start, ISO 8601 (2026-10-08T14:02:00Z); no zone means UTC'),
        to: prop('End, ISO 8601'),
        esql: prop('An ES|QL query (or kql)'),
        kql: prop('A KQL query, with dataView (or esql)'),
        dataView: prop("The data view's saved object id, for kql"),
        space: prop('The Kibana space, if not the default'),
        columns: { type: 'array', items: { type: 'string' }, description: 'Columns to show, for kql' },
        short: { type: 'boolean', description: 'Also make a short link' },
      },
      ['kibana', 'from', 'to'],
    ),
    isReadOnly: true,
    op: null,
    run: async args => {
      const ask = {
        kibana: String(args.kibana),
        from: String(args.from),
        to: String(args.to),
        ...(args.esql !== undefined ? { esql: String(args.esql) } : {}),
        ...(args.kql !== undefined ? { kql: String(args.kql) } : {}),
        ...(args.dataView !== undefined ? { dataView: String(args.dataView) } : {}),
        ...(args.space !== undefined ? { space: String(args.space) } : {}),
        ...(Array.isArray(args.columns) ? { columns: args.columns.map(String) } : {}),
      }
      try {
        const range = timeRange(ask)
        const link = fullLink(ask, range)
        if (!args.short) return { text: link }
        const s = await shortLink(ask, range)
        return { text: 'link' in s ? `${link}\n${s.link}` : `${link}\n(${s.err})` }
      } catch (err) {
        if (err instanceof LinkError) return { text: err.message, isError: true }
        throw err
      }
    },
  },
]

export const toolNamed = (name: string): Tool | undefined => TOOLS.find(t => t.name === name)

export const defaultContext = (api: Api): ToolContext => ({ api, sleep, now: Date.now })
