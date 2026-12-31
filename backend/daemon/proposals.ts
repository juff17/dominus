import { type Proposal, ProposalStatus, readApprovals, readProposalFile, readProposals, runningNow } from '../agents/proposals.ts'
import { file } from '../core/contract.ts'
import { filesVersion } from '../core/versions.ts'
import { t } from '../core/text.ts'
import { alwaysPlaces, canAlways, openProposals } from '../services/proposals.ts'
import { changeOf, gitAsync } from '../services/diff.ts'
import { errorMessage, logger } from '../core/log.ts'
import { proposalLists, summary } from '../services/snapshot.ts'
import { agentsIn } from '../services/close-cleanup.ts'
import { openEngine, openHistory } from '../services/proposals/kinds.ts'
import { postedComments } from '../services/proposals/retract.ts'
import { By, type Engine, runExec } from '../services/proposals/engine.ts'
import { openFrom, openReview } from '../services/proposals/open.ts'
import { commentLink } from '../services/proposals/review.ts'
import { fileOf, shotOf } from '../services/proposals/pictures.ts'
import { ProposeError, type Who } from '../services/proposals/types.ts'
import type { Agent } from '../agents/classify.ts'
import { VIEWED } from '../core/paths.ts'
import { sessionOf } from '../agents/owner.ts'
import { headSigs, markAllViewed, viewedOf } from '../services/viewed.ts'
import { ownsProposal } from '../server/caller.ts'
import { isFlagsOn, reviewFlag, uncheckedOf, withReview } from './flags.ts'
import { headReader, worktreeLines } from '../services/flags.ts'
import { reviewFiles } from '../services/changes.ts'
import { sigOf } from '../services/viewed.ts'
import { type Context, actionBody as body } from '../server/context.ts'
import { Problem, bool, conflict, flag, invalid, none, notFound, objectBody, ok, pathsOf, route, str, strings } from '../server/http.ts'
import { RouteScope } from '../server/auth.ts'
import { type Part, resource } from '../server/module.ts'
import type { Job } from '../core/jobs.ts'
import { openedPr, settledHandoff } from '../services/proposals/told.ts'
import type { ApprovalHistory } from '../services/approval-history.ts'
import type { PrsOf } from '../clients/forge/agent-prs.ts'
import { keepHistory } from './approval-history.ts'

const MOST_PASTED = 20

function fullProposal(p: Proposal, ctx: Context, prsOf: PrsOf) {
  return {
    ...summary(p, ctx.agents(), prsOf),
    pr: p.pr ?? null,
    body: p.body ?? null,
    bodyWas: p.body_was ?? null,
    briefing: p.briefing ?? null,
    thread: p.thread ?? null,
    comment: p.comment ? { ...(p.comment as object), url: commentLink(p) } : null,
    context: p.context ?? null,
    alwaysPlaces: alwaysPlaces(p),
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
    notice: p.kind === 'notice' ? { category: p.category ?? '', cause: p.cause ?? '', fix: p.fix ?? '' } : null,
    onto: p.onto ?? null,
    images: p.images ?? [],
    files: p.files ?? [],
    isShownOnly: p.is_shown_only === true,
    isSkippingImages: p.skip_images === true,
    noShots: p.no_shots ?? null,
  }
}

const proposalRecord = (p: Proposal & { running?: unknown }) => ({ ...p, isRunning: runningNow(p.running) })

const readOne = (id: string): Proposal | null => readProposalFile(id, file('approvals'))

function waiting(id: string, orScheduled = false): Proposal {
  const p = readApprovals().find(x => x.id === id) ?? (orScheduled ? readProposals().find(x => x.id === id && x.status === 'scheduled') : undefined)
  if (p) return p
  const settled = readOne(id)
  if (settled) throw conflict('already-settled', t('desktop.api.alreadySettled', { status: settled.status }))
  throw notFound(t('tray.act.approvalGone'))
}


const log = logger('dominusd')
const SCHEDULE_TICK_MS = 30_000
const MOST_IMAGES = 20

const HUB_ONLY: ReadonlySet<string> = new Set(['worktree', 'follow'])

const isLive = (p: Proposal): boolean => p.kind === 'open' && (p.status === ProposalStatus.Pending || p.status === ProposalStatus.Failed)
const git = { exec: runExec }

async function pushDiff(p: Proposal, from: string, to: string, path = '', full = false) {
  const cwd = String(p.worktree ?? '')
  if (!cwd || !from || !to) throw new Problem(422, 'no-diff', t('desktop.api.noDiff'))
  try {
    return await changeOf(gitAsync, cwd, from, to, path, full)
  } catch (err) {
    throw new Problem(422, 'git-failed', errorMessage(err))
  }
}

const markerOf = (p: Proposal, ctx: Context): string => sessionOf(p, ctx.agents())?.id ?? p.claude_session ?? ''

const reading = new Map<string, Promise<string>>()
function baseNow(p: Proposal): Promise<string> {
  const key = `${p.id}\0${p.head ?? ''}`
  const was = reading.get(key)
  if (was) return was
  const now = openFrom(git, p).finally(() => reading.delete(key))
  reading.set(key, now)
  return now
}

async function wholeDiff(p: Proposal, path = '', full = false) {
  let from = (p.kind === 'open' ? p.from : p.lease) ?? ''
  if (isLive(p))
    from = await baseNow(p).catch((err: unknown) => {
      log.warn('base not read again, so the diff is against the one it was proposed on', { id: p.id, err: errorMessage(err) })
      return from
    })
  return pushDiff(p, from, p.head ?? '', path, full)
}

const asProblem = (err: unknown): unknown => (err instanceof ProposeError ? new Problem(err.status, err.type, err.message, '', err.field ? [{ field: err.field, message: err.message }] : []) : err)

const whoOf = (a: Agent): Who => ({ session: a.id, pane: a.pane?.pane ?? '', tmux: '' })

const needCaller = (req: { caller: Agent | null }): Agent => {
  if (!req.caller) throw new Problem(403, 'unknown-caller', 'Only an agent proposes', 'Only the MCP server’s token names an agent')
  return req.caller
}

async function pushReview<F extends { path: string }>(p: Proposal, id: string, files: F[], same: ReadonlyMap<string, string>) {
  if (!isFlagsOn() || !id) return { review: null, files }
  const worktree = String(p.worktree ?? '')
  let root = ''
  let own: Set<string> | null = null
  try {
    const r = await reviewFiles(gitAsync, worktree)
    root = r.root
    if (p.kind === 'push') own = new Set(r.paths)
  } catch (err) {
    log.warn('review flags unread', { id: p.id, err: errorMessage(err) })
    return { review: null, files }
  }
  const head = headReader(gitAsync, root, p.head ?? '')
  const here = worktreeLines(root)
  return withReview(
    id,
    files,
    path => (same.has(path) ? sigOf(root, path) : head.sig(path)),
    path => (same.has(path) ? here(path) : head.lines(path)),
    f => own !== null && !own.has(f.path),
  )
}

const JOB_FIELDS = ['prUrl', 'pipelineUrl', 'job', 'reason']
const FIELDS: Record<string, ReadonlySet<string>> = Object.fromEntries(
  Object.entries({
    reply: ['prUrl', 'threadId', 'body', 'commit', 'briefing', 'images', 'files'],
    push: ['prUrl', 'worktree', 'body', 'checks', 'commitNotes', 'reason', 'comments', 'handoff', 'images', 'noShots'],
    open: ['worktree', 'title', 'body', 'images', 'noShots', 'handoff', 'remote', 'forge', 'checks'],
    retry: JOB_FIELDS,
    manual: JOB_FIELDS,
    deploy: JOB_FIELDS,
    move: ['prUrl', 'onto'],
    comment: ['prUrl', 'path', 'line', 'side', 'body', 'context', 'images', 'files'],
    general: ['prUrl', 'body', 'context', 'images', 'files'],
    delete: ['prUrl', 'commentId', 'context'],
    resolve: ['prUrl', 'commentId', 'body', 'context'],
    jira: ['ticket', 'body', 'images'],
    notice: ['prUrl', 'pipelineUrl', 'category', 'job', 'cause', 'fix'],
  }).map(([kind, fields]) => [kind, new Set(['kind', ...fields])]),
)

export type Approvals = { engine: Engine; history: ApprovalHistory }

export function openApprovals(ctx: Context, prsOf: PrsOf): Approvals {
  const history = openHistory()
  const engine = openEngine({ postedOn: history.postedOn, treeUsers: path => (ctx.state()?.isListed ? agentsIn(path, ctx.agents()) : null) })
  engine.onSettled(p => {
    ctx.tell('approval settled', { id: p.id, kind: p.kind, handoff: settledHandoff(p) })
    const opened = openedPr(p)
    if (opened) ctx.tell('pr opened', opened)
  })
  keepHistory(ctx, history, engine, prsOf)
  return { engine, history }
}

export function proposalRoutes(ctx: Context, { engine: eng, history }: Approvals, prsOf: PrsOf): Part {
  const svc = openProposals(eng)
  const own = (req: { caller: Agent | null; params: Record<string, string> }) => {
    const a = needCaller(req)
    const p = readProposalFile(req.params.proposalId, file('approvals'))
    if (!p || !ownsProposal(a, p, ctx.agents())) throw notFound(t('tray.act.approvalGone'))
    return p
  }
  const isProposalFile = (name: string) => name.endsWith('.json')
  const resources = [
    resource('/v1/proposals', () => filesVersion(file('approvals'), isProposalFile)),
  ]
  const jobs: Job[] = [
    {
      name: 'run scheduled approvals',
      everyMs: SCHEDULE_TICK_MS,
      run: async () => {
        if (await eng.tick()) ctx.publish()
      },
    },
  ]
  const routes = [
    route('GET', '/v1/proposals', RouteScope.Read, req => {
      const { proposals, handed, scheduled } = proposalLists(readProposals(), ctx.agents(), prsOf)
      const mine = (list: typeof proposals) => (req.caller ? list.filter(p => p.agentId === req.caller?.id) : list)
      return ok({ proposals: mine(proposals), handed: mine(handed), scheduled: mine(scheduled) })
    }),

    route('GET', '/v1/proposal-records', RouteScope.Read, () => ok({ proposals: readProposals().map(proposalRecord) })),

    route('GET', '/v1/posted-comments', RouteScope.Read, async req => {
      try {
        return ok({ comments: await postedComments({ exec: runExec }, req.query.get('prUrl') ?? '', history.postedOn) })
      } catch (err) {
        throw asProblem(err)
      }
    }),

    route('GET', '/v1/proposals/{proposalId}', RouteScope.Read, async req => {
      const p = readProposals().find(x => x.id === req.params.proposalId) ?? readOne(req.params.proposalId)
      if (!p || (req.caller && !ownsProposal(req.caller, p, ctx.agents()))) throw notFound(t('tray.act.approvalGone'))
      const full = fullProposal(p, ctx, prsOf)
      if (!isLive(p) || !full.push) return ok(full)
      try {
        const { commits } = await openReview(git, p)
        return ok({ ...full, push: { ...full.push, commits } })
      } catch (err) {
        ctx.log.warn('open review unread', { id: p.id, err: errorMessage(err) })
        return ok(full)
      }
    }),

    route('GET', '/v1/proposals/{proposalId}/diff', RouteScope.Read, async req => {
      const p = readProposals().find(x => x.id === req.params.proposalId)
      if (!p) throw notFound(t('tray.act.approvalGone'))
      if (p.kind !== 'push' && p.kind !== 'open') throw new Problem(422, 'no-diff', t('desktop.api.noDiff'))
      const sha = req.query.get('commit')
      if (sha !== null && !/^[0-9a-f]{4,64}$/i.test(sha)) throw invalid('commit', t('desktop.api.notCommit'))
      const path = req.query.get('path') ?? ''
      const full = flag(req.query, 'full')
      if (sha) return ok(await pushDiff(p, `${sha}^`, sha, path, full))
      const d = await wholeDiff(p, path, full)
      if (path) return ok(d)
      const id = markerOf(p, ctx)
      const marks = id ? viewedOf(VIEWED, id) : {}
      const sigs = await headSigs(gitAsync, String(p.worktree ?? ''), p.head ?? '', d.files).catch((err: unknown) => {
        ctx.log.warn('viewed marks unread', { id: p.id, err: errorMessage(err) })
        return new Map<string, string>()
      })
      const files = d.files.map(f => ({ ...f, viewed: sigs.has(f.path) && marks[f.path] === sigs.get(f.path) }))
      return ok({ ...d, ...(await pushReview(p, id, files, sigs)) })
    }),

    route('GET', '/v1/proposals/{proposalId}/images/{n}', RouteScope.Read, req => {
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

    route('GET', '/v1/proposals/{proposalId}/files/{n}', RouteScope.Read, req => {
      const p = readProposals().find(x => x.id === req.params.proposalId) ?? readOne(req.params.proposalId)
      if (!p) throw notFound(t('tray.act.approvalGone'))
      const kept = fileOf(p, /^\d{1,4}$/.test(req.params.n) ? Number(req.params.n) : -1)
      if (!kept) {
        ctx.log.warn('file refused', { id: p.id, n: req.params.n })
        throw notFound(t('desktop.api.fileGone'))
      }
      return ok(kept)
    }),

    route('PUT', '/v1/proposals/{proposalId}/viewed', RouteScope.Act, async req => {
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

    route('PUT', '/v1/proposals/{proposalId}/flags/reviewed', RouteScope.Act, req => {
      const p = readProposals().find(x => x.id === req.params.proposalId)
      const id = p && markerOf(p, ctx)
      if (!id) throw notFound(t('tray.act.approvalGone'))
      return reviewFlag(ctx, req, id, { proposal: p.id })
    }),

    route('POST', '/v1/proposals/{proposalId}/approve', RouteScope.Approve, async req => {
      const p = waiting(req.params.proposalId)
      const o = objectBody(await req.body())
      const reply = str(o, 'body', { empty: true })
      const always = bool(o, 'always') ?? false
      if (always && !canAlways(p)) throw new Problem(422, 'invalid', t('desktop.api.noAlways'), '', [{ field: 'always', message: t('desktop.api.noAlways') }])
      const drop = strings(o, 'drop')
      const images = strings(o, 'images', MOST_PASTED)
      const dropImages = strings(o, 'dropImages', MOST_PASTED)
      const skipImages = bool(o, 'skipImages')
      if (images && images.length > MOST_IMAGES) throw invalid('images', `images has at most ${MOST_IMAGES} pictures`)
      return ctx.act(req, 'approve proposal', { id: p.id, kind: p.kind }, () =>
        svc.approve(p, { always, ...(reply !== undefined ? { body: reply } : {}), ...(images?.length ? { images } : {}), ...(dropImages?.length ? { dropImages } : {}), ...(drop?.length ? { drop } : {}), ...(skipImages !== undefined ? { skipImages } : {}) }).then(body),
      )
    }),

    route('POST', '/v1/proposals', RouteScope.Propose, async req => {
      const a = needCaller(req)
      const o = objectBody(await req.body())
      if (HUB_ONLY.has(String(o.kind))) throw invalid('kind', t('desktop.api.hubOnlyKind', { kind: String(o.kind) }))
      if ((o.kind === 'open' || o.kind === 'push') && isFlagsOn() && typeof o.worktree === 'string' && o.worktree) {
        const left = await uncheckedOf(gitAsync, a.id, o.worktree).catch((err: unknown) => {
          if (err instanceof Problem) return []
          throw err
        })
        if (left.length) throw conflict('flags-needed', t('desktop.api.flagsNeeded', { paths: left.slice(0, 10).join(', ') + (left.length > 10 ? ` and ${left.length - 10} more` : '') }))
      }
      const known = Object.hasOwn(FIELDS, String(o.kind)) ? FIELDS[String(o.kind)] : null
      for (const k of Object.keys(o)) if (known && !known.has(k)) throw invalid(k, `${k} is not a field of this kind of proposal`)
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

    route('POST', '/v1/proposals/{proposalId}/withdraw', RouteScope.Propose, req => {
      const p = own(req)
      try {
        eng.withdraw(p.id)
      } catch (err) {
        throw asProblem(err)
      }
      ctx.publish()
      return none()
    }),

    route('POST', '/v1/proposals/{proposalId}/self-approve', RouteScope.Propose, async req => {
      const p = own(req)
      if (p.status !== ProposalStatus.Pending && p.status !== ProposalStatus.Failed) throw conflict('already-settled', t('desktop.api.alreadySettled', { status: p.status }))
      if (!eng.mayAgentApprove(p as never)) throw new Problem(403, 'policy', t('automations.notes.noAgent'), `Only you can approve a ${p.kind} unless you set it to agent`)
      return ctx.act(req, 'self-approve proposal', { id: p.id, kind: p.kind, agent: req.caller?.id }, () => eng.approve(p.id, { by: By.Agent }).then(r => ({ isOk: r.ok, message: r.message })))
    }),

    route('POST', '/v1/proposals/{proposalId}/reject', RouteScope.Approve, async req => {
      const p = waiting(req.params.proposalId, true)
      if (p.status !== ProposalStatus.Pending && p.status !== ProposalStatus.Scheduled) throw conflict('already-settled', t('desktop.api.alreadySettled', { status: p.status }))
      return ok(body(await svc.reject(p)))
    }),

    route('DELETE', '/v1/proposals/{proposalId}', RouteScope.Approve, async req => {
      const p = readProposals().find(x => x.id === req.params.proposalId) ?? waiting(req.params.proposalId)
      const r = await svc.dismiss(p)
      if (!r.isOk) throw conflict('running', r.message)
      return none()
    }),
  ]
  return { routes, resources, jobs }
}
