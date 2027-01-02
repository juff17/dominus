import { type Proposal, ProposalStatus, isFinal, readApprovals, readProposalFile, readProposals, runningNow, settledIn } from '../../agents/proposals.ts'
import { file } from '../../core/contract.ts'
import { stateFolder } from '../../core/state-file.ts'
import { t } from '../../core/text.ts'
import { canAlways, openProposals } from './decisions.ts'
import { gitAsync } from './diffs/diff.ts'
import { errorMessage } from '../../core/log.ts'
import { postedComments } from './retract.ts'
import { runExec } from './engine.ts'
import { openReview } from './open.ts'
import { fileOf, shotOf } from './pictures.ts'
import { By, ProposeError, type Who } from './types.ts'
import type { Agent } from '../../agents/classify.ts'
import { VIEWED } from '../../core/paths.ts'
import { headSigs, markAllViewed, viewedOf } from './diffs/viewed.ts'
import { ownsProposal } from '../../server/caller.ts'
import { idsOf } from '../../agents/owner.ts'
import { reviewFlag } from './diffs/flag-routes.ts'
import { type Context, actionBody as body } from '../../server/context.ts'
import { Problem, conflict, invalid, none, notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { APPROVAL_API } from './api.ts'
import { type Part, resource } from '../../server/module.ts'
import type { Job } from '../../core/jobs.ts'
import type { PrsOf } from '../../clients/forge/agent-prs.ts'
import { fullProposal } from './view.ts'
import { git, isLive, markerOf, pushDiff, pushReview, wholeDiff } from './proposal-diff.ts'
import { isFlagsOn, uncheckedOf } from './diffs/flag-review.ts'
import type { Approvals } from './open-engine.ts'
import { proposalLists } from './summary.ts'
import { watched } from './watched.ts'

const JSON_END = '.json'
const serve = serving(APPROVAL_API)
const placeOf = (n: string): number => (/^\d{1,4}$/.test(n) ? Number(n) : -1)

const readOne = (id: string): Proposal | null => readProposalFile(id, file('approvals')) ?? readSettled(id)

function readSettled(id: string): Proposal | null {
  const p = readProposalFile(id, settledIn(file('approvals')))
  return p?.status === ProposalStatus.Failed && !isFinal(p) ? null : p
}

function waiting(id: string, orScheduled = false): Proposal {
  const p = readApprovals().find(x => x.id === id) ?? (orScheduled ? readProposals().find(x => x.id === id && x.status === 'scheduled') : undefined)
  if (p) return p
  const settled = readOne(id)
  if (settled) throw conflict('already-settled', t('desktop.api.alreadySettled', { status: settled.status }))
  throw notFound(t('tray.act.approvalGone'))
}

const SCHEDULE_TICK_MS = 30_000

const asProblem = (err: unknown): unknown => (err instanceof ProposeError ? new Problem(err.status, err.type, err.message, '', err.field ? [{ field: err.field, message: err.message }] : []) : err)

const whoOf = (a: Agent): Who => ({ session: a.id, ids: idsOf(a), pane: a.pane?.pane ?? '', tmux: '' })

export function proposalRoutes(ctx: Context, { engine: eng, history }: Approvals, prsOf: PrsOf): Part {
  const svc = openProposals(eng)
  const own = (a: Agent, id: string) => {
    const p = readProposalFile(id, file('approvals'))
    if (!p || !ownsProposal(a, p, ctx.agents())) throw notFound(t('tray.act.approvalGone'))
    return p
  }
  const isProposalFile = (name: string) => name.endsWith(JSON_END)
  const anyOf = (id: string): Proposal => {
    const p = readProposals().find(x => x.id === id) ?? readOne(id)
    if (!p) throw notFound(t('tray.act.approvalGone'))
    return p
  }
  const pushOf = (id: string): Proposal => {
    const p = readProposals().find(x => x.id === id)
    if (!p) throw notFound(t('tray.act.approvalGone'))
    if (p.kind !== 'push' && p.kind !== 'open') throw new Problem(422, 'no-diff', t('desktop.api.noDiff'))
    return p
  }
  const resources = [
    resource('approvals', () => new Map([...stateFolder(file('approvals')).versions()].filter(([name]) => isProposalFile(name)).map(([name, version]) => [name.slice(0, -JSON_END.length), version]))),
  ]
  const jobs: Job[] = [
    {
      name: 'run scheduled approvals',
      everyMs: SCHEDULE_TICK_MS,
      run: () => {
        eng
          .tick()
          .then(ran => {
            if (ran) ctx.publish()
          })
          .catch((err: unknown) => ctx.log.error('scheduled approvals failed', { err }))
      },
    },
  ]
  const view = async (p: Proposal, paths: readonly string[], isOn: boolean) => {
    const pushed = (await wholeDiff(p)).files
    const files = paths.map(path => {
      const f = pushed.find(x => x.path === path)
      if (!f) throw new Problem(422, 'not-changed', t('desktop.api.notInPush', { path }))
      return f
    })
    const marker = markerOf(p, ctx)
    const { id } = marker
    if (!id) throw notFound(t('tray.act.approvalGone'))
    let sigs = new Map<string, string | null>(paths.map(path => [path, null]))
    if (isOn) {
      sigs = await headSigs(gitAsync, String(p.worktree ?? ''), p.head ?? '', files).catch((err: unknown) => {
        throw new Problem(422, 'git-failed', errorMessage(err))
      })
      const moved = paths.find(path => !sigs.has(path))
      if (moved !== undefined) throw conflict('changed-since', t('desktop.api.changedSince', { path: moved }))
    }
    markAllViewed(VIEWED, marker, sigs)
    ctx.changed('marks', id)
    ctx.log.info('file viewed', { id, proposal: p.id, paths, viewed: isOn })
  }
  const routes = [
    serve('GET /v1/proposals', ({ caller, answer }) => {
      const { proposals, handed, scheduled } = proposalLists(readProposals(), ctx.agents(), prsOf)
      const mine = (list: typeof proposals) => (caller ? list.filter(p => p.agentId === caller.id) : list)
      return answer(200, { proposals: mine(proposals), handed: mine(handed), scheduled: mine(scheduled) })
    }),

    serve('GET /v1/posted-comments', async ({ query: { prUrl }, answer }) => {
      try {
        return answer(200, { comments: await postedComments({ exec: runExec }, prUrl, history.postedOn) })
      } catch (err) {
        throw asProblem(err)
      }
    }),

    serve('GET /v1/proposals/{proposalId}', async ({ params, caller, answer }) => {
      const p = anyOf(params.proposalId)
      if (caller && !ownsProposal(caller, p, ctx.agents())) throw notFound(t('tray.act.approvalGone'))
      if (caller && p.status === ProposalStatus.Handed) watched().heard(p.id)
      const full = fullProposal(p, ctx, prsOf)
      if (!isLive(p) || !full.push) return answer(200, full)
      try {
        const { commits } = await openReview(git, p)
        return answer(200, { ...full, push: { ...full.push, commits } })
      } catch (err) {
        ctx.log.warn('open review unread', { id: p.id, err: errorMessage(err) })
        return answer(200, full)
      }
    }),

    serve('GET /v1/proposals/{proposalId}/diff', async ({ params, query: { commit: sha, path = '', full }, answer }) => {
      const p = pushOf(params.proposalId)
      if (sha !== undefined && !/^[0-9a-f]{4,64}$/i.test(sha)) throw invalid('commit', t('desktop.api.notCommit'))
      if (sha) return answer(200, await pushDiff(p, `${sha}^`, sha, path, full))
      const d = await wholeDiff(p, path, full)
      if (path) return answer(200, d)
      const marker = markerOf(p, ctx)
      const marks = marker.id ? viewedOf(VIEWED, marker) : {}
      const sigs = await headSigs(gitAsync, String(p.worktree ?? ''), p.head ?? '', d.files).catch((err: unknown) => {
        ctx.log.warn('viewed marks unread', { id: p.id, err: errorMessage(err) })
        return new Map<string, string>()
      })
      const files = d.files.map(f => ({ ...f, viewed: sigs.has(f.path) && marks[f.path] === sigs.get(f.path) }))
      return answer(200, { ...d, ...(await pushReview(p, marker, files, sigs)) })
    }),

    serve('GET /v1/proposals/{proposalId}/images/{n}', ({ params: { proposalId, n } }) => {
      const p = anyOf(proposalId)
      const shot = shotOf(p, placeOf(n))
      if (!shot) {
        ctx.log.warn('screenshot refused', { id: p.id, n })
        throw notFound(t('desktop.api.shotGone'))
      }
      return { status: 200, bytes: shot.bytes, type: shot.type }
    }),

    serve('GET /v1/proposals/{proposalId}/files/{n}', ({ params: { proposalId, n }, answer }) => {
      const p = anyOf(proposalId)
      const kept = fileOf(p, placeOf(n))
      if (!kept) {
        ctx.log.warn('file refused', { id: p.id, n })
        throw notFound(t('desktop.api.fileGone'))
      }
      return answer(200, kept)
    }),

    serve('PUT /v1/proposals/{proposalId}/marks', async ({ params: { proposalId }, body: { viewed, reviewed } }) => {
      if (viewed) await view(pushOf(proposalId), [...new Set(viewed.paths)], viewed.isOn)
      if (reviewed) {
        const p = readProposals().find(x => x.id === proposalId)
        const marker = p && markerOf(p, ctx)
        if (!p || !marker?.id) throw notFound(t('tray.act.approvalGone'))
        reviewFlag(ctx, marker, reviewed, { proposal: p.id })
      }
      return none()
    }),

    serve('POST /v1/proposals/{proposalId}/approve', ({ params, body: { body: reply, always, drop, images, dropImages, skipImages }, isWaiting }) => {
      const p: Proposal & { running?: unknown } = waiting(params.proposalId)
      if (runningNow(p.running)) throw conflict('running', t('desktop.api.alreadySending'))
      if (always && !canAlways(p)) throw new Problem(422, 'invalid', t('desktop.api.noAlways'), '', [{ field: 'always', message: t('desktop.api.noAlways') }])
      return ctx.act({ isWaiting }, 'approve proposal', { id: p.id, kind: p.kind }, () =>
        svc.approve(p, { always, ...(reply !== undefined ? { body: reply } : {}), ...(images?.length ? { images } : {}), ...(dropImages?.length ? { dropImages } : {}), ...(drop?.length ? { drop } : {}), ...(skipImages !== undefined ? { skipImages } : {}) }).then(body),
      )
    }),

    serve('POST /v1/proposals', async ({ caller: a, body: o, answer }) => {
      if ((o.kind === 'open' || o.kind === 'push') && isFlagsOn() && o.worktree) {
        const left = await uncheckedOf(gitAsync, a, o.worktree).catch((err: unknown) => {
          if (err instanceof Problem) return []
          throw err
        })
        if (left.length) throw conflict('flags-needed', t('desktop.api.flagsNeeded', { paths: left.slice(0, 10).join(', ') + (left.length > 10 ? ` and ${left.length - 10} more` : '') }))
      }
      let made: Awaited<ReturnType<typeof eng.propose>>
      try {
        made = await eng.propose(o, whoOf(a))
      } catch (err) {
        throw asProblem(err)
      }
      if (made.started) void made.started.then(() => ctx.publish())
      ctx.publish()
      const { p, policy, replaced } = made
      return answer(201, { id: p.id, kind: p.kind, status: 'pending', policy, title: p.title, replaced }, { location: `/v1/proposals/${encodeURIComponent(p.id)}` })
    }),

    serve('POST /v1/proposals/{proposalId}/withdraw', ({ caller, params }) => {
      const p = own(caller, params.proposalId)
      try {
        eng.withdraw(p.id)
      } catch (err) {
        throw asProblem(err)
      }
      ctx.publish()
      return none()
    }),

    serve('POST /v1/proposals/{proposalId}/self-approve', ({ caller, params, isWaiting }) => {
      const p = own(caller, params.proposalId)
      if (p.status !== ProposalStatus.Pending && p.status !== ProposalStatus.Failed) throw conflict('already-settled', t('desktop.api.alreadySettled', { status: p.status }))
      if (!eng.mayAgentApprove(p as never)) throw new Problem(403, 'policy', t('automations.notes.noAgent'), `Only you can approve a ${p.kind} unless you set it to agent`)
      return ctx.act({ isWaiting }, 'self-approve proposal', { id: p.id, kind: p.kind, agent: caller.id }, () => eng.approve(p.id, { by: By.Agent }).then(r => ({ isOk: r.ok, message: r.message })))
    }),

    serve('POST /v1/proposals/{proposalId}/reject', async ({ params, answer }) => {
      const p = waiting(params.proposalId, true)
      if (p.status !== ProposalStatus.Pending && p.status !== ProposalStatus.Scheduled) throw conflict('already-settled', t('desktop.api.alreadySettled', { status: p.status }))
      return answer(200, body(await svc.reject(p)))
    }),

    serve('DELETE /v1/proposals/{proposalId}', async ({ params: { proposalId } }) => {
      const p = readProposals().find(x => x.id === proposalId) ?? waiting(proposalId)
      const r = await svc.dismiss(p)
      if (!r.isOk) throw conflict('running', r.message)
      return none()
    }),
  ]
  return { routes, resources, jobs }
}
