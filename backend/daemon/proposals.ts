// Proposals: what agents ask you to approve. Approving, rejecting and
// dismissing are services/proposals.ts, as from Approvals and the tray: an
// edited reply goes through a body file, "approve always" saves its
// setting, and the approval.py that wrote the proposal settles it.

import { type Proposal, readApprovals, readProposalFile, readProposals, runningNow } from '../agents/proposals.ts'
import { file } from '../core/contract.ts'
import { filesVersion } from '../core/versions.ts'
import { t } from '../core/text.ts'
import { alwaysSetting, canAlways, proposalServices } from '../services/proposals.ts'
import { changeOf, gitAsync } from '../services/diff.ts'
import { errorMessage } from '../core/log.ts'
import { summary } from '../services/snapshot.ts'
import { sharedEngine } from '../services/proposals/kinds.ts'
import { runExec } from '../services/proposals/engine.ts'
import { openFrom, openReview } from '../services/proposals/open.ts'
import { commentLink } from '../services/proposals/review.ts'
import { shotOf } from '../services/proposals/jira.ts'
import { ProposeError, type Who } from '../services/proposals/types.ts'
import type { Agent } from '../agents/classify.ts'
import { VIEWED } from '../core/paths.ts'
import { sessionOf } from '../services/inbox/approvals.ts'
import { headSigs, markAllViewed, viewedOf } from '../services/viewed.ts'
import { ownsProposal } from './caller.ts'
import { type Context, actionBody as body } from './context.ts'
import { type Route, Problem, bool, conflict, invalid, none, notFound, objectBody, ok, pathsOf, route, str, strings } from './http.ts'

// A proposal as the API shows it whole: its summary, and the parts of the
// file the review needs.
export function fullProposal(p: Proposal, ctx: Context) {
  return {
    ...summary(p, ctx.agents()),
    pr: p.pr ?? null,
    body: p.body ?? null,
    briefing: p.briefing ?? null,
    thread: p.thread ?? null,
    // Where the comment's line is in the PR's diff on the web, as `url`.
    comment: p.comment ? { ...(p.comment as object), url: commentLink(p) } : null,
    context: p.context ?? null,
    alwaysSetting: alwaysSetting(p)?.[0] ?? null,
    // An open pushes too: its review is a push's, from where the branch
    // left its base.
    push:
      p.kind === 'push' || p.kind === 'open'
        ? {
            local: p.local ?? '',
            branch: p.branch ?? '',
            remote: p.remote ?? '',
            command: p.command ?? '',
            worktree: p.worktree ?? '',
            lease: p.lease ?? '',
            head: p.head ?? '',
            commits: p.commits ?? [],
            removes: p.removes ?? [],
            checks: p.checks ?? [],
          }
        : null,
    open: p.kind === 'open' ? { title: p.pr_title ?? '', base: p.base ?? '', from: p.from ?? '' } : null,
    job: p.job ?? null,
    // A notice's: nothing runs, the user reads it and dismisses it.
    notice: p.kind === 'notice' ? { category: p.category ?? '', cause: p.cause ?? '', fix: p.fix ?? '' } : null,
    onto: p.onto ?? null,
    images: p.images ?? [],
  }
}

// A proposal as its approval.py stored it, every field, and whether an
// approval of it runs now: the whole record rather than the summary.
export const proposalRecord = (p: Proposal & { running?: unknown }) => ({ ...p, isRunning: runningNow(p.running) })

// Every proposal file, whatever its status, for one that has just settled.
const readOne = (id: string): Proposal | null => readProposalFile(id, file('approvals'))

function waiting(id: string): Proposal {
  const p = readApprovals().find(x => x.id === id)
  if (p) return p
  const settled = readOne(id)
  if (settled) throw conflict('already-settled', t('desktop.api.alreadySettled', { status: settled.status }))
  throw notFound(t('tray.act.approvalGone'))
}


// An open still waiting is reviewed against its base as it is now: once the
// base has the commits the branch was built on, they leave the review.
// Settled, it's shown as it was.
const isLive = (p: Proposal): boolean => p.kind === 'open' && (p.status === 'pending' || p.status === 'failed')
const git = { exec: runExec }

// The diff of a push, all of it or one commit. git's complaint is a 422.
export async function pushDiff(p: Proposal, from: string, to: string, path = '', full = false) {
  const cwd = String(p.worktree ?? '')
  if (!cwd || !from || !to) throw new Problem(422, 'no-diff', t('desktop.api.noDiff'))
  try {
    return await changeOf(gitAsync, cwd, from, to, path, full)
  } catch (err) {
    throw new Problem(422, 'git-failed', errorMessage(err))
  }
}

// Whose Changes tab a push's Viewed marks are shared with: the agent that
// proposed it, by its session even once it has ended.
const markerOf = (p: Proposal, ctx: Context): string => sessionOf(p, ctx.agents())?.id ?? p.claude_session ?? ''

// The whole push's diff, from where it leaves to its head: an open's from
// where its branch leaves the base now (as stored, when that can't be read).
async function wholeDiff(p: Proposal, path = '', full = false) {
  let from = (p.kind === 'open' ? p.from : p.lease) ?? ''
  if (isLive(p)) from = await openFrom(git, p).catch(() => from)
  return pushDiff(p, from, p.head ?? '', path, full)
}

// A refusal from the engine as the API answers it.
const asProblem = (err: unknown): unknown => (err instanceof ProposeError ? new Problem(err.status, err.type, err.message, '', err.field ? [{ field: err.field, message: err.message }] : []) : err)

// Who proposes, from dominusd's own record of the caller.
const whoOf = (a: Agent): Who => ({ session: a.id, pane: a.pane?.pane ?? '', tmux: '' })

const needCaller = (req: { caller: Agent | null }): Agent => {
  if (!req.caller) throw new Problem(403, 'unknown-caller', 'Only an agent proposes', "Only the MCP server's token names an agent")
  return req.caller
}

export function proposalRoutes(ctx: Context): Route[] {
  const svc = proposalServices()
  const eng = sharedEngine()
  // The caller's own proposal, or 404 as if there were none.
  const own = (req: { caller: Agent | null; params: Record<string, string> }) => {
    const a = needCaller(req)
    const p = readProposalFile(req.params.proposalId, file('approvals'))
    if (!p || !ownsProposal(a, p, ctx.agents())) throw notFound(t('tray.act.approvalGone'))
    return p
  }
  const isProposalFile = (name: string) => name.endsWith('.json')
  // A proposal whole, as the approval scripts change it: settled, edited,
  // running, failed.
  ctx.resource('/v1/proposals', () => filesVersion(file('approvals'), isProposalFile))
  return [
    // A caller-bound token gets its own agent's alone.
    route('GET', '/v1/proposals', 'read', req => {
      const { proposals, handed } = ctx.snapshot({ revs: false })
      const mine = (list: typeof proposals) => (req.caller ? list.filter(p => p.agentId === req.caller?.id) : list)
      return ok({ proposals: mine(proposals), handed: mine(handed) })
    }),

    // Every field of each, for a client that reviews them whole.
    route('GET', '/v1/proposal-records', 'read', () => ok({ proposals: readProposals().map(proposalRecord) })),

    route('GET', '/v1/proposals/{proposalId}', 'read', async req => {
      const p = readProposals().find(x => x.id === req.params.proposalId) ?? readOne(req.params.proposalId)
      // Another agent's is, to a caller-bound token, as if it weren't there.
      if (!p || (req.caller && !ownsProposal(req.caller, p, ctx.agents()))) throw notFound(t('tray.act.approvalGone'))
      const full = fullProposal(p, ctx)
      if (!isLive(p) || !full.push) return ok(full)
      try {
        const { commits } = await openReview(git, p)
        return ok({ ...full, push: { ...full.push, commits } })
      } catch (err) {
        ctx.log.warn('open review unread', { id: p.id, err: errorMessage(err) })
        return ok(full)
      }
    }),

    route('GET', '/v1/proposals/{proposalId}/diff', 'read', async req => {
      const p = readProposals().find(x => x.id === req.params.proposalId)
      if (!p) throw notFound(t('tray.act.approvalGone'))
      if (p.kind !== 'push' && p.kind !== 'open') throw new Problem(422, 'no-diff', t('desktop.api.noDiff'))
      const sha = req.query.get('commit')
      // A commit's id, nothing git could read as an option or a range.
      if (sha !== null && !/^[0-9a-f]{4,64}$/i.test(sha)) throw invalid('commit', t('desktop.api.notCommit'))
      const path = req.query.get('path') ?? ''
      const full = req.query.get('full') === 'true'
      if (sha) return ok(await pushDiff(p, `${sha}^`, sha, path, full))
      const d = await wholeDiff(p, path, full)
      if (path) return ok(d)
      // Each file Viewed or not, as its agent's Changes tab has it. Unread,
      // nothing is viewed and the review goes on.
      const id = markerOf(p, ctx)
      const marks = id ? viewedOf(VIEWED, id) : {}
      const sigs = await headSigs(gitAsync, String(p.worktree ?? ''), p.head ?? '', d.files).catch((err: unknown) => {
        ctx.log.warn('viewed marks unread', { id: p.id, err: errorMessage(err) })
        return new Map<string, string>()
      })
      return ok({ ...d, files: d.files.map(f => ({ ...f, viewed: sigs.has(f.path) && marks[f.path] === sigs.get(f.path) })) })
    }),

    // One of a Jira comment's screenshots, as approving it attaches them:
    // dominusd's own copy, never a file elsewhere the proposal names.
    route('GET', '/v1/proposals/{proposalId}/images/{n}', 'read', req => {
      const p = readProposals().find(x => x.id === req.params.proposalId) ?? readOne(req.params.proposalId)
      if (!p) throw notFound(t('tray.act.approvalGone'))
      const n = /^\d{1,4}$/.test(req.params.n) ? Number(req.params.n) : -1
      const shot = shotOf(p, n)
      if (!shot) {
        ctx.log.warn('screenshot refused', { id: p.id, n: req.params.n })
        throw notFound(t('desktop.api.shotGone'))
      }
      return { status: 200, bytes: shot.bytes, type: shot.type }
    }),

    // Marked in the proposing agent's Changes marks, as the file is at the
    // push's head: so it shows Viewed in that agent's Changes tab too, and
    // once it changes it counts as not viewed. Only files the push changes.
    // Several at once are all marked or none.
    route('PUT', '/v1/proposals/{proposalId}/viewed', 'act', async req => {
      const p = readProposals().find(x => x.id === req.params.proposalId)
      if (!p) throw notFound(t('tray.act.approvalGone'))
      if (p.kind !== 'push' && p.kind !== 'open') throw new Problem(422, 'no-diff', t('desktop.api.noDiff'))
      const o = objectBody(await req.body())
      const { paths, isList } = pathsOf(o)
      const viewed = bool(o, 'viewed') ?? true
      const pushed = (await wholeDiff(p)).files
      const files = paths.map(path => {
        const f = pushed.find(x => x.path === path)
        if (!f) throw new Problem(422, 'not-changed', t('desktop.api.notInPush', { path }))
        return f
      })
      const id = markerOf(p, ctx)
      if (!id) throw notFound(t('tray.act.approvalGone'))
      let sigs = new Map<string, string | null>(paths.map(path => [path, null]))
      if (viewed) {
        sigs = await headSigs(gitAsync, String(p.worktree ?? ''), p.head ?? '', files).catch((err: unknown) => {
          throw new Problem(422, 'git-failed', errorMessage(err))
        })
        const moved = paths.find(path => !sigs.has(path))
        if (moved !== undefined) throw conflict('changed-since', t('desktop.api.changedSince', { path: moved }))
      }
      markAllViewed(VIEWED, id, sigs)
      ctx.log.info('file viewed', { id, proposal: p.id, ...(isList ? { paths } : { path: paths[0] }), viewed })
      return ok(isList ? { paths, viewed } : { path: paths[0], viewed })
    }),

    route('POST', '/v1/proposals/{proposalId}/approve', 'approve', async req => {
      const p = waiting(req.params.proposalId)
      const o = objectBody(await req.body())
      const reply = str(o, 'body', { empty: true })
      const always = bool(o, 'always') ?? false
      if (always && !canAlways(p)) throw new Problem(422, 'invalid', t('desktop.api.noAlways'), '', [{ field: 'always', message: t('desktop.api.noAlways') }])
      const drop = strings(o, 'drop')
      return ctx.act(req, 'approve proposal', { id: p.id, kind: p.kind }, () =>
        svc.approve(p, { always, ...(reply !== undefined ? { body: reply } : {}), ...(drop?.length ? { drop } : {}) }).then(body),
      )
    }),

    // An agent asks: dominusd gathers what it will run and applies the
    // policy. An auto one starts approving at once.
    route('POST', '/v1/proposals', 'propose', async req => {
      const a = needCaller(req)
      const o = objectBody(await req.body())
      let made: Awaited<ReturnType<typeof eng.propose>>
      try {
        made = await eng.propose(o, whoOf(a))
      } catch (err) {
        throw asProblem(err)
      }
      if (made.started) void made.started.then(() => ctx.publish())
      ctx.publish()
      const { p, policy, replaced } = made
      return { ...ok({ id: p.id, kind: p.kind, status: 'pending', policy, title: p.title, replaced }, 201), headers: { location: `/v1/proposals/${encodeURIComponent(p.id)}` } }
    }),

    route('POST', '/v1/proposals/{proposalId}/withdraw', 'propose', req => {
      const p = own(req)
      try {
        eng.withdraw(p.id)
      } catch (err) {
        throw asProblem(err)
      }
      ctx.publish()
      return none()
    }),

    // Only its own, only a kind dominusd runs, and only while Settings >
    // Approvals sets the kind to agent, read now. No edits, no trimming, no
    // "always": it runs what was proposed.
    route('POST', '/v1/proposals/{proposalId}/self-approve', 'propose', async req => {
      const p = own(req)
      if (p.status !== 'pending' && p.status !== 'failed') throw conflict('already-settled', t('desktop.api.alreadySettled', { status: p.status }))
      if (!eng.mayAgentApprove(p as never)) throw new Problem(403, 'policy', 'Settings > Approvals does not let an agent approve this', `Only you can approve a ${p.kind} unless you set it to agent`)
      return ctx.act(req, 'self-approve proposal', { id: p.id, kind: p.kind, agent: req.caller?.id }, () => eng.approve(p.id, { by: 'agent' }).then(r => ({ isOk: r.ok, message: r.message })))
    }),

    route('POST', '/v1/proposals/{proposalId}/reject', 'approve', async req => {
      const p = waiting(req.params.proposalId)
      if (p.status !== 'pending') throw conflict('already-settled', t('desktop.api.alreadySettled', { status: p.status }))
      return ok(body(await svc.reject(p)))
    }),

    // A hand-back can be dismissed too: its session then never hears of it.
    route('DELETE', '/v1/proposals/{proposalId}', 'approve', async req => {
      const p = readProposals().find(x => x.id === req.params.proposalId) ?? waiting(req.params.proposalId)
      const r = await svc.dismiss(p)
      if (!r.isOk) throw conflict('running', r.message)
      return none()
    }),
  ]
}
